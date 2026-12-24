import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { selfhostMigrationsFolder } from "@/db/pglite";
import * as schema from "@/db/schema";
import { accounts, appRepos, deployments, githubRepos, monitors, resources } from "@/db/schema";
import { eq } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { fakeDb, payloadOf, whereOf } from "@/lib/data/fake-db";

const h = vi.hoisted(() => ({
  current: null as null | { db: () => unknown },
  token: vi.fn(),
  scanRepo: vi.fn(),
  rootFiles: vi.fn(),
  repoFile: vi.fn(),
  recordAction: vi.fn(),
  checkNow: vi.fn(),
  createMonitor: vi.fn(),
  checkUrl: vi.fn(),
  kick: vi.fn(),
}));
vi.mock("@/db/client", () => ({ db: () => (h.current as { db: () => unknown }).db() }));
vi.mock("@/lib/data/deps-db", () => ({ githubReadToken: h.token, scanRepo: h.scanRepo }));
vi.mock("@/lib/providers/github-deps", () => ({ rootFiles: h.rootFiles, repoFile: h.repoFile, LOCKFILE_MAX_BYTES: 5_000_000 }));
vi.mock("@/lib/data/audit-db", () => ({ recordAction: h.recordAction }));
vi.mock("@/lib/collector/http-check", () => ({ checkUrl: h.checkUrl }));
vi.mock("@/lib/extensions", () => ({ extensions: { pictures: { kick: h.kick } } }));
vi.mock("@/lib/data/monitors-db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/data/monitors-db")>()), checkMonitorNow: h.checkNow, createMonitor: h.createMonitor,
}));

import { appOptions } from "./monitors-db";
import { type AddByAddress, addAppByAddress, byAddressView, deleteAppByAddress, firstCheck, MANUAL_LABEL, manualAccountId, updateAppByAddress } from "./manual-apps-db";

const REPO = "00000000-0000-4000-8000-000000000001";
const APP = "00000000-0000-4000-8000-0000000000a1";
const ACTOR = "00000000-0000-4000-8000-000000000002";
const form = (over: Partial<AddByAddress> = {}): AddByAddress => ({
  name: "Kasir", url: "https://kasir.example.id", repoId: null, rootDir: null, host: "VPS (own server)", ws: null, ...over,
});

beforeEach(() => {
  h.current = null;
  for (const [k, fn] of Object.entries(h)) if (k !== "current") (fn as ReturnType<typeof vi.fn>).mockReset();
  h.token.mockResolvedValue({ token: "t", accountId: "acc-gh" });
  h.rootFiles.mockResolvedValue({ ok: true, data: [{ name: "composer.json", sha: "a".repeat(40), size: 10 }, { name: "composer.lock", sha: "b".repeat(40), size: 10 }] });
  h.repoFile.mockResolvedValue({ ok: true, data: '{"require":{"laravel/framework":"^11"}}' });
  h.recordAction.mockResolvedValue(undefined);
  h.kick.mockResolvedValue(undefined);
});

describe("manualAccountId", () => {
  it("returns the existing account without writing", async () => {
    const f = fakeDb([[{ id: "acc-m" }]]);
    h.current = f;
    expect(await manualAccountId()).toBe("acc-m");
    expect(f.writes).toHaveLength(0);
  });

  it("creates it once", async () => {
    const f = fakeDb([[], [{ id: "acc-new" }]]);
    h.current = f;
    expect(await manualAccountId()).toBe("acc-new");
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].kind).toBe("insert");
    expect(payloadOf(f.writes[0].calls)).toMatchObject({
      provider: "manual", label: MANUAL_LABEL, credentialCiphertext: "none", credentialIv: "none", credentialKind: "none",
    });
    // Two requests racing: the loser's insert does nothing and both read back the one row.
    expect(f.writes[0].calls.some((c) => c.method === "onConflictDoNothing")).toBe(true);
  });

  it("MANUAL_LABEL is the visible name", () => {
    expect(MANUAL_LABEL).toBe("Added by address");
  });
});

describe("addAppByAddress (1.9, Hosting › Add an app)", () => {
  it("adds an app under the built-in account with its / monitor and repo link", async () => {
    const f = fakeDb(
      [
        [{ id: REPO, fullName: "acme/kasir", defaultBranch: "main" }], // the repository picked
        [{ id: "acc-m" }], // the built-in account
        [], // apps added by address so far
        [{ n: 3 }], // active monitors
        [], // other apps of that repository
      ],
      [[{ id: APP }]],
    );
    h.current = f;
    const r = await addAppByAddress(form({ url: "https://Kasir.example.id/login", repoId: REPO, ws: "ws-1" }), ACTOR);
    expect(r).toEqual({ ok: true, appId: APP, detected: expect.objectContaining({ lang: "php", framework: "Laravel", health: "/up" }) });
    // The repository's root files, read on its default branch; composer.json read for the framework.
    expect(h.rootFiles).toHaveBeenCalledWith("t", "acme/kasir", "main", expect.anything(), null);
    expect(h.repoFile).toHaveBeenCalledWith("t", "acme/kasir", "composer.json", "main", expect.any(Number), expect.anything());
    expect(f.executes()).toBe(1); // the monitor lock
    expect(f.writes.map((w) => [w.kind, w.table])).toEqual([["insert", resources], ["insert", monitors], ["insert", appRepos]]);
    const res = payloadOf(f.writes[0].calls)!;
    expect(res).toMatchObject({ accountId: "acc-m", workspaceId: "ws-1", kind: "app", name: "Kasir", monitored: true });
    expect(res.externalId).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.meta).toEqual({ url: "https://kasir.example.id", host: "VPS (own server)", language: "php", framework: "Laravel", rootDir: null, addedBy: ACTOR });
    expect(payloadOf(f.writes[1].calls)).toMatchObject({ resourceId: APP, kind: "http", url: "https://kasir.example.id/", expectedStatus: 200, timeoutMs: 5000 });
    expect(payloadOf(f.writes[2].calls)).toEqual({ appId: APP, repoId: REPO, source: "manual", linkedBy: ACTOR });
    expect(h.recordAction).toHaveBeenCalledWith({ kind: "ok", message: "App added by address: Kasir", resourceId: APP, actorUserId: ACTOR });
  });

  it("without a repository: no repo link, no GitHub call, the default workspace", async () => {
    const f = fakeDb([[{ id: "acc-m" }], [], [{ n: 0 }]], [[{ id: APP }]]);
    h.current = f;
    const r = await addAppByAddress(form(), null);
    expect(r.ok && r.detected).toMatchObject({ lang: null, found: "No repository: monitors, pictures and heartbeats still work; no dependency checks or deploy history." });
    expect(h.rootFiles).not.toHaveBeenCalled();
    expect(f.writes.map((w) => w.table)).toEqual([resources, monitors]);
    expect(payloadOf(f.writes[0].calls)).not.toHaveProperty("workspaceId");
  });

  it("refuses an address already watched", async () => {
    const f = fakeDb([[{ id: "acc-m" }], [{ name: "Kasir lama", meta: { url: "https://kasir.example.id" } }]]);
    h.current = f;
    expect(await addAppByAddress(form({ url: "https://Kasir.example.id/x" }), ACTOR)).toEqual({ ok: false, error: "Already watched as Kasir lama." });
    expect(f.writes).toHaveLength(0);
    expect(h.recordAction).not.toHaveBeenCalled();
  });

  it("refuses when the monitor cap is reached", async () => {
    const f = fakeDb([[{ id: "acc-m" }], [], [{ n: 20 }]]);
    h.current = f;
    expect(await addAppByAddress(form(), ACTOR)).toEqual({ ok: false, error: "The console checks at most 20 monitors. Pause or delete one first." });
    expect(f.writes).toHaveLength(0);
  });

  it("refuses a repository scanned in another folder", async () => {
    const f = fakeDb([
      [{ id: REPO, fullName: "acme/shop", defaultBranch: "main" }],
      [{ id: "acc-m" }],
      [],
      [{ n: 1 }],
      [{ name: "Shop web", monitored: true, meta: { rootDirectory: "apps/web" } }],
    ]);
    h.current = f;
    expect(await addAppByAddress(form({ repoId: REPO, rootDir: "apps/api" }), ACTOR)).toEqual({ ok: false, error: "acme/shop is scanned in apps/web for Shop web." });
    expect(f.writes).toHaveLength(0);
  });

  it("the same folder shares that scan", async () => {
    const f = fakeDb([
      [{ id: REPO, fullName: "acme/shop", defaultBranch: "main" }],
      [{ id: "acc-m" }],
      [],
      [{ n: 1 }],
      [{ name: "Shop web", monitored: true, meta: { rootDir: "apps/web" } }],
    ], [[{ id: APP }]]);
    h.current = f;
    expect((await addAppByAddress(form({ repoId: REPO, rootDir: "./apps/web/" }), ACTOR)).ok).toBe(true);
    expect(h.rootFiles).toHaveBeenCalledWith("t", "acme/shop", "main", expect.anything(), "apps/web");
    expect((payloadOf(f.writes[0].calls)!.meta as Record<string, unknown>).rootDir).toBe("apps/web");
  });

  it("refuses an address that isn't https, and a repository Watchbell doesn't read", async () => {
    h.current = fakeDb([]);
    expect(await addAppByAddress(form({ url: "http://kasir.example.id" }), ACTOR)).toEqual({ ok: false, error: "Enter an https address." });
    h.current = fakeDb([[]]);
    expect(await addAppByAddress(form({ repoId: REPO }), ACTOR)).toEqual({ ok: false, error: "Pick a repository Watchbell reads (DevOps › Repositories)." });
  });

  it("an unreadable repository doesn't stop the add; the Found line says why", async () => {
    h.rootFiles.mockResolvedValue({ ok: false, kind: "missing", error: "GitHub answered 404." });
    h.current = fakeDb([[{ id: REPO, fullName: "acme/kasir", defaultBranch: null }], [{ id: "acc-m" }], [], [{ n: 0 }], []], [[{ id: APP }]]);
    const r = await addAppByAddress(form({ repoId: REPO }), ACTOR);
    expect(r).toMatchObject({ ok: true, detected: { lang: null, health: "/", found: "Couldn't read the repository: GitHub answered 404." } });
  });
});

describe("firstCheck (1.9, the five steps after Add and check now)", () => {
  const app = (meta: Record<string, unknown> = {}) => ({ id: APP, name: "Kasir", meta: { url: "https://kasir.example.id", host: "VPS (own server)", language: "php", framework: "Laravel", rootDir: null, ...meta } });

  it("checks /, asks for a picture, scans the linked repository, adds the health monitor that answers 200", async () => {
    h.current = fakeDb([[app()], [{ id: "m1" }], [{ id: REPO, fullName: "acme/kasir", defaultBranch: "main" }]]);
    h.checkNow.mockResolvedValue({ ok: true, message: "Answered 200 in 184 ms.", passed: true });
    h.scanRepo.mockResolvedValue({ status: "scanned", vulns: 2, packages: 87 });
    h.checkUrl.mockResolvedValue({ ok: true, statusCode: 200, latencyMs: 90, error: null });
    h.createMonitor.mockResolvedValue({ ok: true, message: "Monitoring kasir.example.id/up.", audit: { message: "Monitor added: kasir.example.id/up", resourceId: APP } });
    const r = await firstCheck(APP, ACTOR);
    expect(r.steps.map((s) => s.title)).toEqual(["Reach the address", "First status picture", "Read the repository", "Scan the dependencies", "Add the health monitor"]);
    expect(r.steps.every((s) => s.ok)).toBe(true);
    expect(r.steps[0].detail).toBe("GET https://kasir.example.id/ → Answered 200 in 184 ms.");
    expect(h.checkNow).toHaveBeenCalledWith("m1");
    expect(h.kick).toHaveBeenCalledWith("state", expect.objectContaining({ deadline: expect.any(Number) }));
    expect(r.steps[2].detail).toBe("acme/kasir → PHP · Laravel");
    expect(h.scanRepo).toHaveBeenCalledWith("t", expect.objectContaining({ id: REPO, fullName: "acme/kasir", defaultBranch: "main", rootDir: null }), expect.any(Number), { force: true });
    expect(r.steps[3].detail).toBe("87 packages, 2 known vulnerabilities");
    expect(h.checkUrl).toHaveBeenCalledWith("https://kasir.example.id/up", { expectedStatus: 200, timeoutMs: 5000 });
    expect(h.createMonitor).toHaveBeenCalledWith(APP, { url: "https://kasir.example.id/up", expectedStatus: 200, timeoutMs: 5000, bodyContains: null, jsonPath: null, jsonEquals: null });
    expect(r.steps[4].detail).toBe("/up answers 200: added as a second monitor");
    expect(h.recordAction).toHaveBeenCalledWith({ kind: "ok", message: "Monitor added: kasir.example.id/up", resourceId: APP, actorUserId: ACTOR });
  });

  it("adds no health monitor when it doesn't answer 200, and says what it got", async () => {
    h.current = fakeDb([[app()], [{ id: "m1" }], []]);
    h.checkNow.mockResolvedValue({ ok: true, message: "Failed: HTTP 502.", passed: false });
    h.checkUrl.mockResolvedValue({ ok: false, statusCode: 404, latencyMs: 80, error: "HTTP 404" });
    const r = await firstCheck(APP, ACTOR);
    expect(r.steps[0]).toEqual({ title: "Reach the address", ok: false, detail: "GET https://kasir.example.id/ → Failed: HTTP 502." });
    expect(r.steps[2]).toEqual({ title: "Read the repository", ok: true, detail: "No repository" });
    expect(r.steps[3]).toEqual({ title: "Scan the dependencies", ok: true, detail: "Skipped: no repository" });
    expect(h.scanRepo).not.toHaveBeenCalled();
    expect(r.steps[4]).toEqual({ title: "Add the health monitor", ok: false, detail: "/up answered 404: not added" });
    expect(h.createMonitor).not.toHaveBeenCalled();
  });

  it("a language without a usual health path adds nothing and checks nothing more", async () => {
    h.current = fakeDb([[app({ language: "node", framework: null })], [{ id: "m1" }], []]);
    h.checkNow.mockResolvedValue({ ok: true, message: "Answered 200 in 50 ms.", passed: true });
    const r = await firstCheck(APP, ACTOR);
    expect(r.steps[4]).toEqual({ title: "Add the health monitor", ok: true, detail: "No usual health path for this app; the / monitor covers it" });
    expect(h.checkUrl).not.toHaveBeenCalled();
  });

  it("a failed scan shows on its step, the others still run", async () => {
    h.current = fakeDb([[app()], [{ id: "m1" }], [{ id: REPO, fullName: "acme/kasir", defaultBranch: "main" }]]);
    h.checkNow.mockResolvedValue({ ok: true, message: "Answered 200 in 184 ms.", passed: true });
    h.scanRepo.mockRejectedValue(new Error("boom"));
    h.checkUrl.mockResolvedValue({ ok: true, statusCode: 200, latencyMs: 90, error: null });
    h.createMonitor.mockResolvedValue({ ok: true, message: "ok" });
    const r = await firstCheck(APP, ACTOR);
    expect(r.steps[3]).toEqual({ title: "Scan the dependencies", ok: false, detail: "The scan didn't finish. Scan now on the app page tries again." });
    expect(r.steps[4].ok).toBe(true);
  });

  it("an app that isn't added by address (or is gone) has no steps to run", async () => {
    const f = fakeDb([[]]);
    h.current = f;
    expect(await firstCheck(APP, ACTOR)).toEqual({ steps: [{ title: "Reach the address", ok: false, detail: "That app no longer exists." }] });
    // Only the built-in account's apps: a synced app's monitors are its sync's.
    const q = new PgDialect().sqlToQuery(whereOf(f.queries[0])!.getSQL() as never);
    expect(q.sql).toContain('"accounts"."provider" = $');
    expect(q.params).toContain("manual");
    expect(h.checkNow).not.toHaveBeenCalled();
  });
});

// Spec §7: Uptime › Add monitor lists every watched app, so one added by address is offered too (real SQL, PGlite).
describe("Uptime › Add monitor offers an app added by address", () => {
  it("appOptions lists it with its domain", async () => {
    const client = await PGlite.create();
    const pg = drizzle({ client, schema });
    await migrate(pg, { migrationsFolder: selfhostMigrationsFolder() });
    h.current = { db: () => pg };
    const r = await addAppByAddress(form(), null);
    expect(r.ok).toBe(true);
    expect(await appOptions()).toEqual([{ id: r.ok ? r.appId : "", name: "Kasir", domain: "kasir.example.id" }]);
    await client.close();
  }, 60_000);
});

// ---- Editing and removing an app added by address (spec §2 last bullet; real SQL, PGlite) ----

type Pg = ReturnType<typeof drizzle<typeof schema>>;

async function freshDb(): Promise<{ pg: Pg; close: () => Promise<void> }> {
  const client = await PGlite.create();
  const pg = drizzle({ client, schema });
  await migrate(pg, { migrationsFolder: selfhostMigrationsFolder() });
  h.current = { db: () => pg };
  return { pg, close: () => client.close() };
}

async function seedRepos(pg: Pg): Promise<{ r1: string; r2: string }> {
  const [gh] = await pg.insert(accounts).values({ provider: "github", label: "gh", credentialCiphertext: "x", credentialIv: "x", credentialKind: "token" }).returning({ id: accounts.id });
  const rows = await pg.insert(githubRepos).values([
    { accountId: gh.id, externalId: "1", owner: "acme", name: "kasir", fullName: "acme/kasir", defaultBranch: "main" },
    { accountId: gh.id, externalId: "2", owner: "acme", name: "toko", fullName: "acme/toko", defaultBranch: "main" },
  ]).returning({ id: githubRepos.id, fullName: githubRepos.fullName });
  return { r1: rows.find((r) => r.fullName === "acme/kasir")!.id, r2: rows.find((r) => r.fullName === "acme/toko")!.id };
}

async function vercelApp(pg: Pg): Promise<string> {
  const [acc] = await pg.insert(accounts).values({ provider: "vercel", label: "v", credentialCiphertext: "x", credentialIv: "x", credentialKind: "token" }).returning({ id: accounts.id });
  const [app] = await pg.insert(resources).values({ accountId: acc.id, kind: "app", externalId: "prj_1", name: "orbit-blog", monitored: true, meta: { teamId: "t" } }).returning({ id: resources.id });
  return app.id;
}

const edit = (o: Partial<Parameters<typeof updateAppByAddress>[1]> = {}) => ({
  name: "Kasir", url: "https://kasir.example.id", repoId: null, rootDir: null, host: "VPS (own server)", workflow: null, ...o,
});

describe("deleteAppByAddress (owner, with a confirm on the app page)", () => {
  it("deletes the app with its monitors, repository link and deploy runs, and audits it", async () => {
    const { pg, close } = await freshDb();
    const { r1 } = await seedRepos(pg);
    const added = await addAppByAddress(form({ repoId: r1 }), ACTOR);
    if (!added.ok) throw new Error(added.error);
    await pg.insert(deployments).values({ resourceId: added.appId, externalId: "gha:acme/kasir:1", state: "ready", source: "github-actions", createdAtProvider: new Date() });
    h.recordAction.mockClear();

    expect(await deleteAppByAddress(added.appId, ACTOR)).toEqual({ ok: true, name: "Kasir" });
    expect(await pg.select().from(resources).where(eq(resources.id, added.appId))).toEqual([]);
    expect(await pg.select().from(monitors).where(eq(monitors.resourceId, added.appId))).toEqual([]);
    expect(await pg.select().from(appRepos).where(eq(appRepos.appId, added.appId))).toEqual([]);
    expect(await pg.select().from(deployments).where(eq(deployments.resourceId, added.appId))).toEqual([]);
    // The repository itself stays (other apps may use it).
    expect((await pg.select().from(githubRepos)).length).toBe(2);
    expect(h.recordAction).toHaveBeenCalledWith({ kind: "ok", message: "App removed: Kasir", resourceId: null, actorUserId: ACTOR });
    await close();
  }, 60_000);

  it("refuses an app that isn't one added by address (a synced Vercel app stays)", async () => {
    const { pg, close } = await freshDb();
    const id = await vercelApp(pg);
    expect(await deleteAppByAddress(id, ACTOR)).toEqual({ ok: false, error: "Only an app added by address can be removed here." });
    expect((await pg.select().from(resources).where(eq(resources.id, id))).length).toBe(1);
    expect(await deleteAppByAddress("00000000-0000-4000-8000-0000000000ff", ACTOR)).toEqual({ ok: false, error: "Only an app added by address can be removed here." });
    expect(h.recordAction).not.toHaveBeenCalled();
    await close();
  }, 60_000);
});

describe("updateAppByAddress (operator, the Added by address box)", () => {
  it("a new address moves the app's monitors with it; name and host change; audited", async () => {
    const { pg, close } = await freshDb();
    const added = await addAppByAddress(form(), ACTOR);
    if (!added.ok) throw new Error(added.error);
    await pg.insert(monitors).values({ resourceId: added.appId, kind: "http", url: "https://kasir.example.id/up", expectedStatus: 200, timeoutMs: 5000 });
    h.recordAction.mockClear();

    const r = await updateAppByAddress(added.appId, edit({ name: "Kasir 2", url: "https://kasir2.example.id/anything", host: "Render" }), ACTOR);
    expect(r).toEqual({ ok: true, message: "Kasir 2 saved." });
    const [app] = await pg.select().from(resources).where(eq(resources.id, added.appId));
    expect(app.name).toBe("Kasir 2");
    expect(app.meta).toMatchObject({ url: "https://kasir2.example.id", host: "Render" });
    const urls = (await pg.select({ url: monitors.url }).from(monitors).where(eq(monitors.resourceId, added.appId))).map((m) => m.url).sort();
    expect(urls).toEqual(["https://kasir2.example.id/", "https://kasir2.example.id/up"]);
    expect(h.recordAction).toHaveBeenCalledWith({ kind: "ok", message: "App edited: Kasir 2", resourceId: added.appId, actorUserId: ACTOR });
    await close();
  }, 60_000);

  it("refuses an address another app added by address already has", async () => {
    const { close } = await freshDb();
    const a = await addAppByAddress(form(), ACTOR);
    const b = await addAppByAddress(form({ name: "Toko", url: "https://toko.example.id" }), ACTOR);
    if (!a.ok || !b.ok) throw new Error("add failed");
    expect(await updateAppByAddress(b.appId, edit({ name: "Toko", url: "https://KASIR.example.id/" }), ACTOR)).toEqual({ ok: false, error: "Already watched as Kasir." });
    await close();
  }, 60_000);

  it("changing the repository relinks it, reads its language again and keeps the picked workflow; no repository clears both", async () => {
    const { pg, close } = await freshDb();
    const { r1, r2 } = await seedRepos(pg);
    const added = await addAppByAddress(form({ repoId: r1 }), ACTOR);
    if (!added.ok) throw new Error(added.error);
    h.rootFiles.mockClear();

    // Same repository and folder: no GitHub read.
    expect((await updateAppByAddress(added.appId, edit({ repoId: r1, workflow: ".github/workflows/deploy.yml" }), ACTOR)).ok).toBe(true);
    expect(h.rootFiles).not.toHaveBeenCalled();
    expect((await byAddressView(added.appId))?.workflow).toBe(".github/workflows/deploy.yml");

    h.rootFiles.mockResolvedValue({ ok: true, data: [{ name: "go.mod", sha: "a".repeat(40), size: 10 }] });
    expect((await updateAppByAddress(added.appId, edit({ repoId: r2, workflow: ".github/workflows/release.yml" }), ACTOR)).ok).toBe(true);
    expect(h.rootFiles).toHaveBeenCalledTimes(1);
    expect((await pg.select().from(appRepos).where(eq(appRepos.appId, added.appId)))[0]).toMatchObject({ repoId: r2, source: "manual" });
    expect(await byAddressView(added.appId)).toMatchObject({ language: "go", workflow: ".github/workflows/release.yml", repo: { id: r2, fullName: "acme/toko" } });

    expect((await updateAppByAddress(added.appId, edit({ repoId: null }), ACTOR)).ok).toBe(true);
    expect(await pg.select().from(appRepos).where(eq(appRepos.appId, added.appId))).toEqual([]);
    expect(await byAddressView(added.appId)).toMatchObject({ language: null, framework: null, workflow: null, repo: null });
    await close();
  }, 60_000);

  it("refuses an app that isn't one added by address", async () => {
    const { close, pg } = await freshDb();
    const id = await vercelApp(pg);
    expect(await updateAppByAddress(id, edit(), ACTOR)).toEqual({ ok: false, error: "That app isn't one added by address." });
    expect(await byAddressView(id)).toBeNull();
    await close();
  }, 60_000);
});
