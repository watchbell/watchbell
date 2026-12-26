import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { settings } from "@/db/schema";
import { seal } from "@/lib/crypto";
import { fakeDb } from "@/lib/data/fake-db";

// Watchbell 1.8.8 (docs/superpowers/specs/2026-12-04-watchbell-transitive-dependency-fixes-design.md): the owner's
// request for a lockfile-only fix of the transitive advisories.
const key = Buffer.alloc(32, 4).toString("base64");
const h = vi.hoisted(() => ({ current: null as null | { db: () => unknown }, actions: vi.fn(), paused: vi.fn() }));
vi.mock("@/db/client", () => ({ db: () => (h.current as { db: () => unknown }).db() }));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ OPS_ENCRYPTION_KEY: key }) }));
vi.mock("./actions-lockfile-db", () => ({ readActionsRepo: h.actions, dispatchLockfileUpdate: vi.fn() }));
vi.mock("./provider-action-db", () => ({ finish: vi.fn(), targetQuota: vi.fn() }));
vi.mock("@/lib/extensions", () => ({ extensions: { nav: [], palette: [] } }));
vi.mock("./sections-db", () => ({ pausedSections: h.paused }));

import { DEPS_COPY } from "@/lib/copy/edition";
import { NEED_WRITE_TOKEN } from "./deps-pr";
import { openTransitiveVulns, PENDING_KEY, requestTransitiveFix, transitiveView } from "./deps-transitive";

const APP = "22222222-2222-4222-8222-222222222222";
const REPO = "33333333-3333-4333-8333-333333333333";
const SHA = "a".repeat(40);
const sealed = seal("github_pat_WRITE_TESTONLY_0123456789", key);
const writeAcc = { id: "acc-w", provider: "github_write", credentialCiphertext: sealed.ciphertext, credentialIv: sealed.iv };
const link = { app: "acme-notes", meta: {}, fullName: "acme/acme-notes", owner: "acme", goneAt: null, lockfilePath: "package-lock.json", lockfileSha: null };
const vuln = (pkg: string, o: Record<string, unknown> = {}) =>
  ({ package: pkg, installedVersion: "1.0.0", fixedVersion: "1.0.5", vulnId: `GHSA-${pkg}`, severity: "high", dev: false, direct: false, ...o });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const lockV = (version: number) => JSON.stringify({ lockfileVersion: version, packages: { "": {} } });

function github(o: { pulls?: unknown[]; lock?: string; manifest?: string; branchExists?: boolean; dispatch?: number } = {}) {
  const seen: { url: string; method: string; body: Record<string, unknown> | null }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const method = String(init.method ?? "GET");
    seen.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : null });
    const u = new URL(url);
    if (method === "GET" && u.pathname === "/repos/acme/acme-notes") return json({ default_branch: "main", permissions: { push: true } });
    if (method === "GET" && u.pathname === "/repos/acme/acme-notes/git/ref/heads/main") return json({ object: { sha: SHA } });
    if (method === "GET" && u.pathname.startsWith("/repos/acme/acme-notes/git/ref/heads/")) return o.branchExists ? json({ object: { sha: "b".repeat(40) } }) : json({}, 404);
    if (method === "GET" && u.pathname === "/repos/acme/acme-notes/contents/package-lock.json") return new Response(o.lock ?? lockV(3), { status: 200 });
    if (method === "GET" && u.pathname === "/repos/acme/acme-notes/contents/package.json" && o.manifest) return json({ sha: "m".repeat(40), encoding: "base64", content: Buffer.from(o.manifest).toString("base64") });
    if (method === "GET" && u.pathname === "/repos/acme/acme-notes/pulls") return json(o.pulls ?? []);
    if (method === "POST" && u.pathname === "/repos/acme/actions/dispatches") return new Response(null, { status: o.dispatch ?? 204 });
    return json({}, 500);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, seen };
}
const dispatched = (g: ReturnType<typeof github>) => g.seen.filter((s) => s.method === "POST" && s.url.endsWith("/dispatches"));
const sqlOf = (v: unknown) => new PgDialect().sqlToQuery(v as never);

beforeEach(() => {
  h.current = null;
  h.actions.mockReset().mockResolvedValue("acme/actions");
  h.paused.mockReset().mockResolvedValue(new Set());
});
// 1.8.10: the pending slot is claimed with one conditional upsert; a row back means the claim won.
const CLAIMED = [[{ key: "deps.transitivePending" }]];

describe("requestTransitiveFix (1.8.8)", () => {
  it("dispatches one fix with the payload and remembers it atomically", async () => {
    const f = fakeDb([[writeAcc], [link], [], [vuln("minimatch"), vuln("glob"), vuln("next", { direct: true })]], CLAIMED);
    h.current = f;
    const g = github();
    const r = await requestTransitiveFix(APP, REPO, { fetch: g.fetch });
    expect(r).toEqual({ ok: true, message: "Asked GitHub Actions to update the lockfile for 2 packages. The pull request opens in a few minutes.", names: ["glob", "minimatch"] });
    const [d] = dispatched(g);
    expect(d.body).toMatchObject({ event_type: "watchpost-lockfile-fix", client_payload: { repo: "acme/acme-notes", base: "main", sha: SHA, lockfile: "package-lock.json", packages: "glob minimatch" } });
    // The pending entry is merged in with one statement (value || {...}), never read-then-write.
    const w = f.writes.find((x) => x.table === settings && x.kind === "insert")!;
    const upsert = w.calls.find((c) => c.method === "onConflictDoUpdate")?.args[0] as { set: { value: unknown } };
    expect(sqlOf(upsert.set.value).sql).toContain("||");
    expect(JSON.stringify(sqlOf(upsert.set.value).params)).toContain(`acme/acme-notes#${String(d.body!.client_payload && (d.body!.client_payload as { branch: string }).branch)}`);
  });

  // 1.9.1 (parse5 7.3.0 → 8.1.1): a fix on another major goes out with the parents the scan recorded, so npm can move
  // them to releases that take the fixed major.
  it("sends a package whose fix is on another major together with its recorded parents", async () => {
    const parents = [{ value: { [REPO]: { parse5: ["hast-util-raw", "hast-util-from-html"] } } }];
    h.current = fakeDb([[writeAcc], [link], [], [vuln("parse5", { installedVersion: "7.3.0", fixedVersion: "8.1.1" })], parents], CLAIMED);
    const g = github();
    expect(await requestTransitiveFix(APP, REPO, { fetch: g.fetch })).toMatchObject({ ok: true, names: ["hast-util-from-html", "hast-util-raw", "parse5"] });
    expect(dispatched(g)[0].body).toMatchObject({ client_payload: { packages: "hast-util-from-html hast-util-raw parse5" } });
  });

  // 15 Dec 2026: a name package.json pins with overrides can't move in a lockfile-only update (npm keeps the override).
  it("leaves out names pinned by overrides in package.json, and refuses when nothing is left", async () => {
    const pinned = JSON.stringify({ overrides: { minimatch: "10.2.3" } });
    h.current = fakeDb([[writeAcc], [link], [], [vuln("minimatch")]]);
    const g = github({ manifest: pinned });
    expect(await requestTransitiveFix(APP, REPO, { fetch: g.fetch })).toEqual({
      ok: false, error: "minimatch is pinned by \"overrides\" in package.json, so a lockfile update can't move it. Change the override there.",
    });
    expect(dispatched(g)).toHaveLength(0);
    h.current = fakeDb([[writeAcc], [link], [], [vuln("minimatch"), vuln("glob")]], CLAIMED);
    const g2 = github({ manifest: pinned });
    expect(await requestTransitiveFix(APP, REPO, { fetch: g2.fetch })).toMatchObject({ ok: true, names: ["glob"] });
    expect(dispatched(g2)[0].body).toMatchObject({ client_payload: { packages: "glob" } });
  });

  it("refuses a second request while one waits (Review Focus 3)", async () => {
    h.current = fakeDb([[writeAcc], [link], [{ value: { "acme/acme-notes#watchpost/deps-0a0b0c0d": { appId: APP } } }]]);
    const g = github();
    expect(await requestTransitiveFix(APP, REPO, { fetch: g.fetch })).toEqual({ ok: false, error: "A request for this app is already waiting for GitHub Actions." });
    expect(dispatched(g)).toEqual([]);
  });

  it("refuses while any Watchbell PR is open in the folder", async () => {
    h.current = fakeDb([[writeAcc], [link], [], [vuln("minimatch")]]);
    const g = github({ pulls: [{ number: 12, title: "Watchbell: update next to 16.4.6 (security fix)", head: { ref: "watchpost/deps-0a0b0c0d", sha: "d".repeat(40), repo: { full_name: "acme/acme-notes" } }, base: { ref: "main" } }] });
    expect(await requestTransitiveFix(APP, REPO, { fetch: g.fetch })).toEqual({ ok: false, error: "Pull request #12 of Watchbell is already open in acme-notes. Merge or close it first." });
    expect(dispatched(g)).toEqual([]);
  });

  it("refuses lockfile version 1, a pnpm lockfile, no actions repository and no PR-write token", async () => {
    h.current = fakeDb([[writeAcc], [link], [], [vuln("minimatch")]]);
    const v1 = github({ lock: JSON.stringify({ lockfileVersion: 1, dependencies: {} }) });
    expect(await requestTransitiveFix(APP, REPO, { fetch: v1.fetch })).toEqual({ ok: false, error: "Lockfile version 1: run npm install once with npm 7 or newer, then ask again." });
    expect(dispatched(v1)).toEqual([]);
    h.current = fakeDb([[writeAcc], [{ ...link, lockfilePath: "pnpm-lock.yaml" }]]);
    expect(await requestTransitiveFix(APP, REPO, { fetch: github().fetch })).toEqual({ ok: false, error: "Only package-lock.json can be fixed this way for now." });
    h.actions.mockResolvedValue(null);
    h.current = fakeDb([[writeAcc]]);
    expect(await requestTransitiveFix(APP, REPO, { fetch: github().fetch })).toEqual({ ok: false, error: `Fixing transitive packages needs GitHub Actions: set the actions repository in ${DEPS_COPY.lockfileSettings}.` });
    h.current = fakeDb([[]]);
    expect(await requestTransitiveFix(APP, REPO, { fetch: github().fetch })).toEqual({ ok: false, error: NEED_WRITE_TOKEN });
  });

  it("says nothing to fix, and refuses an existing branch and a failed dispatch", async () => {
    h.current = fakeDb([[writeAcc], [link], [], [vuln("next", { direct: true })]]);
    expect(await requestTransitiveFix(APP, REPO, { fetch: github().fetch })).toEqual({ ok: false, error: "Nothing to fix: no transitive package has a fixed version for its open advisories." });
    h.current = fakeDb([[writeAcc], [link], [], [vuln("minimatch")]]);
    expect(await requestTransitiveFix(APP, REPO, { fetch: github({ branchExists: true }).fetch })).toMatchObject({ ok: false, error: expect.stringMatching(/^Branch watchpost\/deps-[0-9a-f]{8} already exists\. Ask again after the next scan\.$/) });
    h.current = fakeDb([[writeAcc], [link], [], [vuln("minimatch")]], CLAIMED);
    const off = github({ dispatch: 404 });
    expect(await requestTransitiveFix(APP, REPO, { fetch: off.fetch })).toMatchObject({ ok: false, error: expect.stringMatching(/^GitHub Actions couldn't be reached: /) });
  });

  it("refuses bad ids before reading anything", async () => {
    h.current = fakeDb([]);
    expect(await requestTransitiveFix("nope", REPO)).toEqual({ ok: false, error: "Something in that request wasn't valid." });
  });
});

it("keeps the pending key name the settle step reads", () => {
  expect(PENDING_KEY).toBe("deps.transitivePending");
});

describe("requestTransitiveFix, final review fixes (1.8.8)", () => {
  const pr = (n: number, title: string) => ({ number: n, title, head: { ref: "watchpost/deps-0a0b0c0d", sha: "d".repeat(40), repo: { full_name: "acme/acme-notes" } }, base: { ref: "main" } });
  const web = { ...link, meta: { rootDirectory: "apps/web" }, lockfilePath: "package-lock.json" };
  it("with the root lockfile shared by a workspace app, any open Watchbell PR blocks (I3)", async () => {
    h.current = fakeDb([[writeAcc], [web], [], [vuln("minimatch")]]);
    const g = github({ pulls: [pr(12, "Watchbell: update next to 16.4.6 (security fix)")] });
    expect(await requestTransitiveFix(APP, REPO, { fetch: g.fetch })).toEqual({ ok: false, error: "Pull request #12 of Watchbell is already open in acme-notes. Merge or close it first." });
    expect(dispatched(g)).toEqual([]);
  });

  it("an open transitive PR of another folder blocks too (I3)", async () => {
    h.current = fakeDb([[writeAcc], [link], [], [vuln("minimatch")]]);
    const g = github({ pulls: [pr(14, "Watchbell: update 2 vulnerable packages in apps/admin (transitive)")] });
    expect(await requestTransitiveFix(APP, REPO, { fetch: g.fetch })).toEqual({ ok: false, error: "Pull request #14 of Watchbell is already open in acme-notes. Merge or close it first." });
  });

  it("remembers the app's folder and clears a late entry of the same branch (I3, I5)", async () => {
    const f = fakeDb([[writeAcc], [link], [], [vuln("minimatch")]], CLAIMED);
    h.current = f;
    const g = github();
    expect(await requestTransitiveFix(APP, REPO, { fetch: g.fetch })).toMatchObject({ ok: true });
    const writes = f.writes.filter((x) => x.table === settings);
    const drop = writes.find((x) => x.kind === "update");
    expect(drop).toBeDefined();
    expect(sqlOf((drop!.calls.find((c) => c.method === "set")!.args[0] as { value: unknown }).value).sql).toContain(" - ");
    const upsert = writes.find((x) => x.kind === "insert")!.calls.find((c) => c.method === "onConflictDoUpdate")?.args[0] as { set: { value: unknown } };
    expect(JSON.stringify(sqlOf(upsert.set.value).params)).toContain('\\"dir\\":null');
  });
});

describe("requestTransitiveFix, 1.8.8 deferred minors (1.8.10)", () => {
  const claimOf = (f: ReturnType<typeof fakeDb>) => f.writes.find((x) => x.table === settings && x.kind === "insert")?.calls.find((c) => c.method === "onConflictDoUpdate")?.args[0] as { setWhere?: unknown } | undefined;

  it("M3: the claim is one conditional statement: it writes only when neither the branch nor this app waits", async () => {
    const f = fakeDb([[writeAcc], [link], [], [vuln("minimatch")]], CLAIMED);
    h.current = f;
    expect(await requestTransitiveFix(APP, REPO, { fetch: github().fetch })).toMatchObject({ ok: true });
    const where = claimOf(f)?.setWhere;
    expect(where).toBeDefined();
    const q = sqlOf(where);
    expect(q.sql).toContain("jsonb_path_exists");
    expect(JSON.stringify(q.params)).toContain(APP);
    // the claim comes before the dispatch: a lost claim sends nothing
    expect(f.writes.findIndex((x) => x.kind === "insert")).toBe(0);
  });

  it("M3: a lost claim refuses with the waiting text and dispatches nothing", async () => {
    h.current = fakeDb([[writeAcc], [link], [], [vuln("minimatch")]], [[]]);
    const g = github();
    expect(await requestTransitiveFix(APP, REPO, { fetch: g.fetch })).toEqual({ ok: false, error: "A request for this app is already waiting for GitHub Actions." });
    expect(dispatched(g)).toEqual([]);
  });

  it("M3: another app of the same repository folder waiting refuses", async () => {
    const other = "44444444-4444-4444-8444-444444444444";
    h.current = fakeDb([[writeAcc], [link], [{ value: { "acme/acme-notes#watchpost/deps-0a0b0c0d": { appId: other, repoId: REPO, dir: null } } }]]);
    const g = github();
    expect(await requestTransitiveFix(APP, REPO, { fetch: g.fetch })).toEqual({ ok: false, error: "Another app in the same folder of acme/acme-notes is already waiting for GitHub Actions. Ask again when it finishes." });
    expect(dispatched(g)).toEqual([]);
  });

  it("final review: another folder's app that shares this lockfile refuses (one lockfile, one request)", async () => {
    const other = "55555555-5555-4555-8555-555555555555";
    h.current = fakeDb([[writeAcc], [link], [{ value: { "acme/acme-notes#watchpost/deps-apps-admin-0a0b0c0d": { appId: other, repoId: REPO, dir: "apps/admin", lockfile: "package-lock.json" } } }]]);
    const g = github();
    expect(await requestTransitiveFix(APP, REPO, { fetch: g.fetch })).toEqual({ ok: false, error: "Another app of acme/acme-notes that uses package-lock.json is already waiting for GitHub Actions. Ask again when it finishes." });
    expect(dispatched(g)).toEqual([]);
  });

  it("final review: the claim also refuses a waiting entry of the same repository and lockfile", async () => {
    const f = fakeDb([[writeAcc], [link], [], [vuln("minimatch")]], CLAIMED);
    h.current = f;
    expect(await requestTransitiveFix(APP, REPO, { fetch: github().fetch })).toMatchObject({ ok: true });
    const q = sqlOf(claimOf(f)?.setWhere);
    expect(q.sql).toContain("@.lockfile == $l");
    expect(JSON.stringify(q.params)).toContain('\\"l\\":\\"package-lock.json\\"');
  });

  it("M3: a failed dispatch gives the claim back", async () => {
    const f = fakeDb([[writeAcc], [link], [], [vuln("minimatch")]], CLAIMED);
    h.current = f;
    expect(await requestTransitiveFix(APP, REPO, { fetch: github({ dispatch: 404 }).fetch })).toMatchObject({ ok: false, error: expect.stringMatching(/^GitHub Actions couldn't be reached: /) });
    const back = f.writes.find((x) => x.table === settings && x.kind === "update");
    expect(back).toBeDefined();
    expect(sqlOf((back!.calls.find((c) => c.method === "set")!.args[0] as { value: unknown }).value).sql).toContain(" - ");
  });

  it("M2: DevOps off refuses before reading the repository", async () => {
    h.paused.mockResolvedValue(new Set(["devops"]));
    h.current = fakeDb([[writeAcc]]);
    expect(await requestTransitiveFix(APP, REPO, { fetch: github().fetch })).toEqual({ ok: false, error: "DevOps is off (Manage › Sections), so nothing would pick the request up. Turn it on first." });
  });

  it("M2: a gone app refuses", async () => {
    h.current = fakeDb([[writeAcc], [{ ...link, appGoneAt: new Date("2026-12-01T00:00:00Z") }]]);
    const g = github();
    expect(await requestTransitiveFix(APP, REPO, { fetch: g.fetch })).toEqual({ ok: false, error: "This app is gone from its provider." });
    expect(dispatched(g)).toEqual([]);
  });
});

// Watchbell 1.9: the transitive fix updates package-lock.json, so only npm advisories count.
describe("non-npm advisories (1.9)", () => {
  it("openTransitiveVulns reads npm rows only", async () => {
    const f = fakeDb([[vuln("ws")]]);
    h.current = f;
    await openTransitiveVulns(REPO);
    const where = f.queries[0].find((c) => c.method === "where")!.args[0];
    const q = sqlOf(where);
    expect(q.sql).toContain('"ecosystem" = $');
    expect(q.params).toContain("npm");
  });

  it("the card's count leaves out a PyPI package that happens to have an npm-like name", async () => {
    h.current = fakeDb([]);
    const base = { lockfilePath: "package-lock.json", writeConnected: true, repo: { id: REPO, fullName: "acme/acme-notes" } };
    const py = await transitiveView(APP, { ...base, vulns: [{ ...vuln("requests"), severity: "high" as const, ecosystem: "PyPI" as const }] });
    expect(py.fixable).toBe(0);
    h.current = fakeDb([]);
    const npm = await transitiveView(APP, { ...base, vulns: [{ ...vuln("ws"), severity: "high" as const, ecosystem: "npm" as const }] });
    expect(npm.fixable).toBe(1);
  });

  // 1.9.1: the card offers the fix and names the parents that carry it, instead of "needs a new major".
  it("offers a fix on another major through the recorded parents, and names them", async () => {
    const base = { lockfilePath: "package-lock.json", writeConnected: true, repo: { id: REPO, fullName: "acme/acme-notes" } };
    const vulns = [{ ...vuln("parse5", { installedVersion: "7.3.0", fixedVersion: "8.1.1" }), severity: "high" as const, ecosystem: "npm" as const }];
    h.current = fakeDb([[], [], [], [], [{ value: { [REPO]: { parse5: ["hast-util-raw", "hast-util-from-html"] }, other: { x: ["y"] } } }]]);
    expect(await transitiveView(APP, { ...base, vulns })).toMatchObject({ fixable: 1, majorOnly: [], viaParents: [{ package: "parse5", parents: ["hast-util-from-html", "hast-util-raw"] }] });
    // Nothing recorded (an older scan): as before, named as major-only.
    h.current = fakeDb([]);
    expect(await transitiveView(APP, { ...base, vulns })).toMatchObject({ fixable: 0, majorOnly: ["parse5"], viaParents: [] });
  });
});
