import { beforeEach, describe, expect, it, vi } from "vitest";
import { dependencyScans, dependencyVulns, settings } from "@/db/schema";
import { fakeDb, payloadOf } from "@/lib/data/fake-db";

const h = vi.hoisted(() => ({ current: null as null | { db: () => unknown } }));
vi.mock("@/db/client", () => ({ db: () => (h.current as { db: () => unknown }).db() }));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ OPS_ENCRYPTION_KEY: Buffer.alloc(32, 4).toString("base64") }) }));

import { seal } from "@/lib/crypto";
import { depsDailyStep, depsSecurityStep, fixableApps, loadAppDeps, MIN_REPO_MS, reposToScan, runDepsScan, scanAppNow, scanDirs, scanRepo } from "./deps-db";

const REPO = { id: "33333333-3333-4333-8333-333333333333", fullName: "acme/acme-shop", defaultBranch: "main", scannedAt: null };
const LOCK_SHA = "1".repeat(40);
const PKG_SHA = "2".repeat(40);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const lockfile = JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "node_modules/next": { version: "15.0.0" }, "node_modules/vite": { version: "5.0.0", dev: true } } });

function net(over: { osv?: () => Response; dependabot?: () => Response; pkg?: Record<string, unknown>; lock?: string } = {}) {
  const seen: { url: string; method: string }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const method = String(init.method ?? "GET");
    seen.push({ url, method });
    const u = new URL(url);
    if (u.hostname === "api.github.com") {
      if (u.pathname.endsWith("/contents/")) return json([{ name: "package.json", type: "file", sha: PKG_SHA, size: 100 }, { name: "package-lock.json", type: "file", sha: LOCK_SHA, size: 1000 }]);
      if (u.pathname.endsWith("/contents/package.json")) return new Response(JSON.stringify(over.pkg ?? { dependencies: { next: "^15.0.0" }, devDependencies: { vite: "^5.0.0" } }), { status: 200 });
      if (u.pathname.endsWith("/contents/package-lock.json")) return new Response(over.lock ?? lockfile, { status: 200 });
      if (u.pathname.endsWith("/dependabot/alerts")) return over.dependabot?.() ?? json({ message: "Resource not accessible" }, 403);
    }
    if (url === "https://api.osv.dev/v1/querybatch") return over.osv?.() ?? json({ results: [{ vulns: [{ id: "GHSA-f82v-jwr5-mffw" }] }, {}] });
    if (url.startsWith("https://api.osv.dev/v1/vulns/")) {
      return json({ id: "GHSA-f82v-jwr5-mffw", aliases: ["CVE-2025-29927"], summary: "Authorization bypass in Next.js middleware", database_specific: { severity: "CRITICAL" },
        affected: [{ package: { name: "next", ecosystem: "npm" }, ranges: [{ type: "SEMVER", events: [{ introduced: "15.0.0" }, { fixed: "15.2.3" }] }] }] });
    }
    return json({}, 500);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, seen };
}

beforeEach(() => { h.current = null; });

describe("scanRepo", () => {
  it("an unchanged lockfile (same SHA, queried this week) costs one GitHub GET and no OSV query", async () => {
    const f = fakeDb([[{ repoId: REPO.id, lockfileSha: LOCK_SHA, scannedAt: new Date(), queriedAt: new Date(), error: null }]]);
    h.current = f;
    const n = net();
    expect(await scanRepo("github_pat_TEST", REPO, Date.now() + 30_000, { fetch: n.fetch })).toEqual({ status: "unchanged" });
    expect(n.seen).toEqual([{ url: "https://api.github.com/repos/acme/acme-shop/contents/?ref=main", method: "GET" }]);
    expect(f.writes).toEqual([]);
  });

  it("a new lockfile: reads it, queries OSV, stores the advisory with its fix and the scan's SHA; GitHub is only read", async () => {
    const f = fakeDb([[], []]);
    h.current = f;
    const n = net();
    const r = await scanRepo("github_pat_TEST", REPO, Date.now() + 30_000, { fetch: n.fetch });
    expect(r).toMatchObject({ status: "scanned", packages: 2 });
    expect(n.seen.filter((s) => s.url.startsWith("https://api.github.com")).every((s) => s.method === "GET")).toBe(true);
    const insert = f.writes.find((w) => w.kind === "insert" && w.table === dependencyVulns)!;
    expect(payloadOf(insert.calls)).toEqual([expect.objectContaining({
      repoId: REPO.id, package: "next", installedVersion: "15.0.0", vulnId: "GHSA-f82v-jwr5-mffw", aliases: ["CVE-2025-29927"], severity: "critical",
      fixedVersion: "15.2.3", direct: true, dev: false, source: "osv",
    })]);
    const scan = f.writes.find((w) => w.kind === "insert" && w.table === dependencyScans)!;
    expect(payloadOf(scan.calls)).toMatchObject({ lockfilePath: "package-lock.json", lockfileSha: LOCK_SHA, packageCount: 2, error: null });
    expect(String(payloadOf(scan.calls)?.note)).toContain("Dependabot alerts aren't readable");
  });

  // 15 Dec 2026: the names package.json pins with "overrides" are kept per repository, so the card can leave them out of
  // the transitive fix (a lockfile update can't move them).
  // 1.9.1: the packages in package-lock.json that depend on each npm advisory's package, so the transitive fix can
  // update those parents when the fix is on another major (parse5 7 → 8 through hast-util-raw).
  it("remembers the parents of each npm advisory's package from package-lock.json, per repository (none: {})", async () => {
    const f = fakeDb([[], []]);
    h.current = f;
    const lock = JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: { next: "^15.0.0" } }, "node_modules/next": { version: "15.0.0" },
      "node_modules/next-auth-x": { version: "1.0.0", peerDependencies: { next: "*" } }, "node_modules/vite": { version: "5.0.0", dev: true } } });
    const r = await scanRepo("github_pat_TEST", REPO, Date.now() + 30_000, { fetch: net({ lock, osv: () => json({ results: [{ vulns: [{ id: "GHSA-f82v-jwr5-mffw" }] }, {}, {}] }) }).fetch });
    expect(r).toMatchObject({ status: "scanned", packages: 3 });
    const writes = f.writes.filter((w) => w.kind === "insert" && w.table === settings).map((w) => payloadOf(w.calls));
    expect(writes).toContainEqual({ key: "deps.transitiveParents", value: { [REPO.id]: { next: ["next-auth-x"] } } });
    const g = fakeDb([[], []]);
    h.current = g;
    await scanRepo("github_pat_TEST", REPO, Date.now() + 30_000, { fetch: net().fetch });
    expect(g.writes.filter((w) => w.kind === "insert" && w.table === settings).map((w) => payloadOf(w.calls))).toContainEqual({ key: "deps.transitiveParents", value: { [REPO.id]: {} } });
  });

  it("remembers the names package.json pins with overrides, per repository (none: an empty list)", async () => {
    const f = fakeDb([[], []]);
    h.current = f;
    await scanRepo("github_pat_TEST", REPO, Date.now() + 30_000, { fetch: net({ pkg: { dependencies: { next: "^15.0.0" }, overrides: { minimatch: "11.0.13" } } }).fetch });
    const pins = f.writes.find((w) => w.kind === "insert" && w.table === settings)!;
    expect(payloadOf(pins.calls)).toEqual({ key: "deps.overridePins", value: { [REPO.id]: ["minimatch"] } });
    const g = fakeDb([[], []]);
    h.current = g;
    await scanRepo("github_pat_TEST", REPO, Date.now() + 30_000, { fetch: net().fetch });
    expect(payloadOf(g.writes.find((w) => w.kind === "insert" && w.table === settings)!.calls)).toEqual({ key: "deps.overridePins", value: { [REPO.id]: [] } });
  });

  it("an OSV failure records the error and changes no advisory row (fail closed)", async () => {
    const f = fakeDb([[]]);
    h.current = f;
    const n = net({ osv: () => json({}, 503) });
    expect(await scanRepo("github_pat_TEST", REPO, Date.now() + 30_000, { fetch: n.fetch })).toEqual({ status: "failed", error: "OSV.dev answered HTTP 503" });
    expect(f.writes.map((w) => w.table)).toEqual([dependencyScans]);
    expect(payloadOf(f.writes[0].calls)).toMatchObject({ error: "OSV.dev answered HTTP 503" });
    expect(payloadOf(f.writes[0].calls)).not.toHaveProperty("lockfileSha");
  });

  it("resolves the rows a new scan no longer finds", async () => {
    const f = fakeDb([[], [{ id: "row-old", package: "lodash", installedVersion: "4.17.20", vulnId: "GHSA-lo", severity: "high", fixedVersion: "4.17.21", summary: "", aliases: [], dev: false, direct: true }]]);
    h.current = f;
    await scanRepo("github_pat_TEST", REPO, Date.now() + 30_000, { fetch: net().fetch });
    const resolve = f.writes.find((w) => w.kind === "update" && w.table === dependencyVulns && "resolvedAt" in (payloadOf(w.calls) ?? {}));
    expect(resolve).toBeDefined();
  });
});

describe("the daily step's time budget", () => {
  const key = Buffer.alloc(32, 4).toString("base64");
  const sealed = seal("github_pat_TESTONLY_0123456789abcdef", key);
  const acc = { id: "acc-1", provider: "github", credentialCiphertext: sealed.ciphertext, credentialIv: sealed.iv };

  it("starts no repository with less than MIN_REPO_MS left; the rest wait for the next run (oldest scan first)", async () => {
    const repos = [{ ...REPO, scannedAt: new Date("2026-10-10T00:00:00Z") }, { ...REPO, id: "44444444-4444-4444-8444-444444444444", scannedAt: null }];
    h.current = fakeDb([[acc], [], repos]);
    const n = net();
    expect(await runDepsScan(Date.now() + MIN_REPO_MS - 500, { fetch: n.fetch })).toEqual({ scanned: 0, unchanged: 0, failed: [], left: 2, done: [], listed: [repos[1].id, REPO.id] });
    expect(n.seen).toEqual([]);
  });

  it("does nothing without a GitHub connection, and says so when there's no time", async () => {
    h.current = fakeDb([[]]);
    expect(await depsDailyStep(Date.now() + 30_000)).toBeNull();
    h.current = fakeDb([[{ id: "acc-1" }]]);
    expect(await depsDailyStep(Date.now() + 1_000)).toBeNull(); // waits for the next run: not a failure of the daily job
  });
});

// Watchbell 1.2.1: the collector's 6-hourly `security` task scans the repositories of the apps marked after a production
// deploy first (an early run: only those), and tells which marked apps are done, so each deployment is checked once.
describe("the security task's dependency part", () => {
  const key = Buffer.alloc(32, 4).toString("base64");
  const sealed = seal("github_pat_TESTONLY_0123456789abcdef", key);
  const acc = { id: "acc-1", provider: "github", credentialCiphertext: sealed.ciphertext, credentialIv: sealed.iv };
  const APP = "22222222-2222-4222-8222-222222222222";
  const R2 = { ...REPO, id: "44444444-4444-4444-8444-444444444444", fullName: "acme/other", scannedAt: null };
  const unchangedRow = [{ repoId: REPO.id, lockfileSha: LOCK_SHA, scannedAt: new Date(), queriedAt: new Date(), error: null }];

  it("runDepsScan: `first` leads, `only` filters; every repository tried is done", async () => {
    const old = { ...REPO, scannedAt: new Date("2026-10-10T00:00:00Z") };
    h.current = fakeDb([[acc], [], [old, R2]]);
    expect(await runDepsScan(Date.now() + MIN_REPO_MS - 500, { first: [REPO.id] })).toMatchObject({ listed: [REPO.id, R2.id], left: 2 });
    h.current = fakeDb([[acc], [], [old, R2], [], unchangedRow]);
    const n = net();
    expect(await runDepsScan(Date.now() + 30_000, { fetch: n.fetch, only: [REPO.id] })).toEqual({ scanned: 0, unchanged: 1, failed: [], left: 0, done: [REPO.id], listed: [REPO.id] });
    h.current = fakeDb([[acc], [], [old, R2]]);
    expect(await runDepsScan(Date.now() + MIN_REPO_MS - 500, { skip: [REPO.id] })).toMatchObject({ listed: [R2.id] });
    expect(n.seen).toHaveLength(1); // the unchanged lockfile: one GitHub GET, no OSV query
  });

  // Fix round 1: the 6-hourly slot continues over several minute runs; repositories it already tried are left out, except
  // those of a marked app, and `complete` says whether nothing is left.
  it("a slot run skips the repositories already tried (not a marked one) and says whether anything is left", async () => {
    h.current = fakeDb([[{ id: "acc-1" }], [acc], [], [REPO, R2], [], unchangedRow]);
    const n = net();
    expect(await depsSecurityStep(Date.now() + 30_000, { marked: [], onlyMarked: false, skip: [R2.id] }, { fetch: n.fetch })).toEqual({ problem: null, settled: [], done: [REPO.id], complete: true });
    // A marked app's repository is scanned even when this slot tried it before (before the deploy).
    h.current = fakeDb([[{ id: "acc-1" }], [{ appId: APP, repoId: REPO.id }], [acc], [], [REPO, R2], [], unchangedRow]);
    expect(await depsSecurityStep(Date.now() + 30_000, { marked: [APP], onlyMarked: false, skip: [REPO.id, R2.id] }, { fetch: net().fetch }))
      .toEqual({ problem: null, settled: [APP], done: [REPO.id], complete: true });
  });

  it("no GitHub connection: nothing is scanned and the marks are done", async () => {
    const f = fakeDb([[]]);
    h.current = f;
    expect(await depsSecurityStep(Date.now() + 30_000, { marked: [APP], onlyMarked: true })).toEqual({ problem: null, settled: [APP], done: [], complete: true });
    expect(f.queries).toHaveLength(1);
  });

  it("an early run scans only the marked app's repository; the app is done once it was tried", async () => {
    h.current = fakeDb([[{ id: "acc-1" }], [{ appId: APP, repoId: REPO.id }], [acc], [], [REPO, R2], [], unchangedRow]);
    const n = net();
    expect(await depsSecurityStep(Date.now() + 30_000, { marked: [APP], onlyMarked: true }, { fetch: n.fetch })).toEqual({ problem: null, settled: [APP], done: [REPO.id], complete: true });
    expect(n.seen.map((s) => s.url)).toEqual(["https://api.github.com/repos/acme/acme-shop/contents/?ref=main"]);
  });

  it("a marked app without a linked repository has nothing to scan: done at once, no scan on an early run", async () => {
    const f = fakeDb([[{ id: "acc-1" }], []]);
    h.current = f;
    expect(await depsSecurityStep(Date.now() + 30_000, { marked: [APP], onlyMarked: true })).toEqual({ problem: null, settled: [APP], done: [], complete: true });
    expect(f.queries).toHaveLength(2);
  });

  it("no time left: the marked app waits for the next run", async () => {
    h.current = fakeDb([[{ id: "acc-1" }], [{ appId: APP, repoId: REPO.id }]]);
    expect(await depsSecurityStep(Date.now() + 1_000, { marked: [APP], onlyMarked: true })).toEqual({ problem: null, settled: [], done: [], complete: false });
  });

  it("an unreadable GitHub credential is reported once: the marks are done", async () => {
    h.current = fakeDb([[{ id: "acc-1" }], [{ appId: APP, repoId: REPO.id }], [{ ...acc, credentialIv: "bad" }]]);
    const r = await depsSecurityStep(Date.now() + 30_000, { marked: [APP], onlyMarked: true });
    expect(r.settled).toEqual([APP]);
    expect(r.problem).toMatch(/credential/);
  });
});

describe("isDeferral", () => {
  it("treats slow or rate-limited repositories as deferred, not failed", async () => {
    const { isDeferral } = await import("./deps-db");
    expect(isDeferral("Acme/orbit-notes: OSV.dev didn't answer in time")).toBe(true);
    expect(isDeferral("20 repositories left for the next run, time budget used")).toBe(true);
    expect(isDeferral("GitHub's rate limit is used up for now")).toBe(true);
    expect(isDeferral("Acme/beacon-app: No time left for OSV.dev")).toBe(true);
    expect(isDeferral("Acme/x: GitHub rejected the token (401)")).toBe(false);
  });
});

// Watchbell 1.2.1 (fix round 1): the scan reads the branch Vercel deploys to production when the repository has it, so
// the advisories come from what is live (shopfront: web-revamp, while main is stale); otherwise the default branch.
describe("scanRepo on the production branch", () => {
  const PROD = { ...REPO, prodBranch: "web-revamp" };
  const onProd = (exists: boolean | "error") => {
    const n = net();
    const fetch = (async (url: string, init: RequestInit) => {
      if (new URL(url).pathname === "/repos/acme/acme-shop/git/ref/heads/web-revamp") {
        n.seen.push({ url, method: "GET" });
        return exists === "error" ? json({}, 502) : exists ? json({ object: { sha: "9".repeat(40) } }) : json({ message: "Not Found" }, 404);
      }
      return n.fetch(url, init);
    }) as unknown as typeof globalThis.fetch;
    return { fetch, seen: n.seen };
  };

  it("the production branch exists: its files are read, and the scan key names the branch", async () => {
    const f = fakeDb([[], []]);
    h.current = f;
    const n = onProd(true);
    expect(await scanRepo("github_pat_TEST", PROD, Date.now() + 30_000, { fetch: n.fetch })).toMatchObject({ status: "scanned" });
    const gets = n.seen.filter((s) => s.url.startsWith("https://api.github.com/repos/acme/acme-shop/contents")).map((s) => new URL(s.url).searchParams.get("ref"));
    expect(new Set(gets)).toEqual(new Set(["web-revamp"]));
    const scan = payloadOf(f.writes.find((w) => w.kind === "insert" && w.table === dependencyScans)!.calls);
    expect(scan).toMatchObject({ lockfileSha: `br:web-revamp:${LOCK_SHA}` });
    expect(String(scan?.note)).toContain("web-revamp");
  });

  it("a stored scan of the default branch is scanned again once the production branch is used (the key changed)", async () => {
    const f = fakeDb([[{ repoId: REPO.id, lockfileSha: LOCK_SHA, scannedAt: new Date(), queriedAt: new Date(), error: null }], []]);
    h.current = f;
    expect(await scanRepo("github_pat_TEST", PROD, Date.now() + 30_000, { fetch: onProd(true).fetch })).toMatchObject({ status: "scanned" });
    const g = fakeDb([[{ repoId: REPO.id, lockfileSha: `br:web-revamp:${LOCK_SHA}`, scannedAt: new Date(), queriedAt: new Date(), error: null }]]);
    h.current = g;
    expect(await scanRepo("github_pat_TEST", PROD, Date.now() + 30_000, { fetch: onProd(true).fetch })).toEqual({ status: "unchanged" });
  });

  it("the production branch isn't in the repository: the default branch, with the key it always had", async () => {
    const f = fakeDb([[{ repoId: REPO.id, lockfileSha: LOCK_SHA, scannedAt: new Date(), queriedAt: new Date(), error: null }]]);
    h.current = f;
    const n = onProd(false);
    expect(await scanRepo("github_pat_TEST", PROD, Date.now() + 30_000, { fetch: n.fetch })).toEqual({ status: "unchanged" });
    expect(n.seen.map((s) => s.url)).toContain("https://api.github.com/repos/acme/acme-shop/contents/?ref=main");
  });

  // 1.2.2 (D15 fix round 1): the branch production was built from isn't in the repository: the production branch next,
  // like the update PR's base.
  it("the branch production was built from is missing: the production branch is scanned next", async () => {
    const f = fakeDb([[], []]);
    h.current = f;
    const n = net();
    const fetch = (async (url: string, init: RequestInit) => {
      const p = new URL(url).pathname;
      if (p === "/repos/acme/acme-shop/git/ref/heads/web-revamp") return json({ message: "Not Found" }, 404);
      if (p === "/repos/acme/acme-shop/git/ref/heads/release") return json({ object: { sha: "9".repeat(40) } });
      return n.fetch(url, init);
    }) as unknown as typeof globalThis.fetch;
    expect(await scanRepo("github_pat_TEST", { ...PROD, prodFallback: "release" }, Date.now() + 30_000, { fetch })).toMatchObject({ status: "scanned" });
    const gets = n.seen.filter((s) => s.url.startsWith("https://api.github.com/repos/acme/acme-shop/contents")).map((s) => new URL(s.url).searchParams.get("ref"));
    expect(new Set(gets)).toEqual(new Set(["release"]));
  });

  it("GitHub can't say whether the branch exists: the scan fails (retried), it doesn't guess", async () => {
    const f = fakeDb([]);
    h.current = f;
    expect(await scanRepo("github_pat_TEST", PROD, Date.now() + 30_000, { fetch: onProd("error").fetch })).toMatchObject({ status: "failed" });
  });
});

// Watchbell 1.2 (owner 23 Oct): a monorepo (Vercel Root Directory "apps/web") is scanned in that folder.
describe("scanRepo in the app's Root Directory", () => {
  const WEB_LOCK = "3".repeat(40);
  const ROOT_LOCK = "4".repeat(40);
  function mono(o: { webLock?: boolean; folder?: boolean; rootPkg?: unknown; rootLock?: string } = {}) {
    const seen: string[] = [];
    const fetch = (async (url: string) => {
      seen.push(url);
      const u = new URL(url);
      if (u.hostname === "api.github.com") {
        if (u.pathname === "/repos/acme/acme-shop/contents/apps/web") {
          if (o.folder === false) return json({ message: "Not Found" }, 404);
          return json([{ name: "package.json", type: "file", sha: PKG_SHA, size: 100 }, ...(o.webLock !== false ? [{ name: "package-lock.json", type: "file", sha: WEB_LOCK, size: 1000 }] : [])]);
        }
        if (u.pathname === "/repos/acme/acme-shop/contents/") return json([{ name: "package.json", type: "file", sha: "5".repeat(40), size: 50 }, { name: "package-lock.json", type: "file", sha: ROOT_LOCK, size: 1000 }]);
        if (u.pathname === "/repos/acme/acme-shop/contents/apps/web/package.json") return new Response(JSON.stringify({ dependencies: { next: "^15.0.0" } }), { status: 200 });
        if (u.pathname === "/repos/acme/acme-shop/contents/package.json" && o.rootPkg !== undefined) return new Response(JSON.stringify(o.rootPkg), { status: 200 });
        if (u.pathname === "/repos/acme/acme-shop/contents/package-lock.json" && o.rootLock !== undefined) return new Response(o.rootLock, { status: 200 });
        if (u.pathname.endsWith("/package-lock.json")) return new Response(lockfile, { status: 200 });
        if (u.pathname.endsWith("/dependabot/alerts")) return json({ message: "Resource not accessible" }, 403);
      }
      if (url === "https://api.osv.dev/v1/querybatch") return json({ results: [{}, {}] });
      return json({}, 500);
    }) as unknown as typeof globalThis.fetch;
    return { fetch, seen };
  }
  const scanWrite = (f: ReturnType<typeof fakeDb>) => payloadOf(f.writes.find((w) => w.kind === "insert" && w.table === dependencyScans)!.calls);

  it("lists, reads and records apps/web's package.json and lockfile (the card shows apps/web/package-lock.json)", async () => {
    const f = fakeDb([[], []]);
    h.current = f;
    const n = mono();
    expect(await scanRepo("github_pat_TEST", { ...REPO, rootDir: "apps/web" }, Date.now() + 30_000, { fetch: n.fetch })).toMatchObject({ status: "scanned", packages: 2 });
    expect(n.seen.filter((u) => u.startsWith("https://api.github.com/repos/acme/acme-shop/contents"))).toEqual([
      "https://api.github.com/repos/acme/acme-shop/contents/apps/web?ref=main",
      "https://api.github.com/repos/acme/acme-shop/contents/apps/web/package.json?ref=main",
      "https://api.github.com/repos/acme/acme-shop/contents/apps/web/package-lock.json?ref=main",
    ]);
    expect(scanWrite(f)).toMatchObject({ lockfilePath: "apps/web/package-lock.json", lockfileSha: `apps/web:${WEB_LOCK}`, packageCount: 2 });
    expect(String(scanWrite(f)?.note)).not.toContain("Scanned");
  });

  it("a workspace without a lockfile in the folder uses the repository root's, and says so", async () => {
    const f = fakeDb([[], []]);
    h.current = f;
    const n = mono({ webLock: false, rootPkg: { name: "root", private: true, workspaces: ["apps/*"] } });
    expect(await scanRepo("github_pat_TEST", { ...REPO, rootDir: "apps/web" }, Date.now() + 30_000, { fetch: n.fetch })).toMatchObject({ status: "scanned" });
    expect(n.seen).toContain("https://api.github.com/repos/acme/acme-shop/contents/?ref=main");
    expect(n.seen).toContain("https://api.github.com/repos/acme/acme-shop/contents/package-lock.json?ref=main");
    expect(scanWrite(f)).toMatchObject({
      lockfilePath: "package-lock.json", lockfileSha: `apps/web:${ROOT_LOCK}+${PKG_SHA}`,
      note: expect.stringMatching(/^Scanned apps\/web \(the Vercel project's Root Directory\) with the repository root's package-lock\.json \(workspaces\)\./),
    });
  });

  it("a Root Directory that isn't in the repository is a failed scan naming it; nothing else is read", async () => {
    const f = fakeDb([]);
    h.current = f;
    const n = mono({ folder: false });
    expect(await scanRepo("github_pat_TEST", { ...REPO, rootDir: "apps/web" }, Date.now() + 30_000, { fetch: n.fetch }))
      .toEqual({ status: "failed", error: "The folder apps/web (the Vercel project's Root Directory) isn't in acme/acme-shop on main." });
    expect(n.seen).toHaveLength(1);
  });

  it("an unsafe Root Directory falls back to the root", async () => {
    h.current = fakeDb([[{ repoId: REPO.id, lockfileSha: LOCK_SHA, scannedAt: new Date(), queriedAt: new Date(), error: null }]]);
    const n = net();
    expect(await scanRepo("github_pat_TEST", { ...REPO, rootDir: "../other" }, Date.now() + 30_000, { fetch: n.fetch })).toEqual({ status: "unchanged" });
    expect(n.seen).toEqual([{ url: "https://api.github.com/repos/acme/acme-shop/contents/?ref=main", method: "GET" }]);
  });
});

// Review T1 minor 2: the root's lockfile stands in only when the root is a workspace that includes the folder.
describe("scanRepo, the root lockfile only for a real workspace", () => {
  const WEB_PKG = "2".repeat(40);
  function tree(o: { rootPkg?: unknown; rootLock?: string }) {
    const seen: string[] = [];
    const fetch = (async (url: string) => {
      seen.push(url);
      const u = new URL(url);
      if (u.pathname === "/repos/acme/acme-shop/contents/apps/web") return json([{ name: "package.json", type: "file", sha: WEB_PKG, size: 100 }]);
      if (u.pathname === "/repos/acme/acme-shop/contents/") return json([{ name: "package.json", type: "file", sha: "5".repeat(40), size: 50 }, { name: "package-lock.json", type: "file", sha: "4".repeat(40), size: 1000 }]);
      if (u.pathname === "/repos/acme/acme-shop/contents/apps/web/package.json") return new Response(JSON.stringify({ dependencies: { next: "^16.3.8" } }), { status: 200 });
      if (u.pathname === "/repos/acme/acme-shop/contents/package.json") return new Response(JSON.stringify(o.rootPkg ?? {}), { status: 200 });
      if (u.pathname === "/repos/acme/acme-shop/contents/package-lock.json") return new Response(o.rootLock ?? lockfile, { status: 200 });
      if (u.pathname.endsWith("/dependabot/alerts")) return json({ message: "Resource not accessible" }, 403);
      if (url === "https://api.osv.dev/v1/querybatch") return json({ results: [{}] });
      return json({}, 500);
    }) as unknown as typeof globalThis.fetch;
    return { fetch, seen };
  }
  const scanWrite = (f: ReturnType<typeof fakeDb>) => payloadOf(f.writes.find((w) => w.kind === "insert" && w.table === dependencyScans)!.calls);

  it("a root package.json that isn't a workspace (Firebase functions): the folder's package.json ranges, with a note", async () => {
    const f = fakeDb([[], []]);
    h.current = f;
    const n = tree({ rootPkg: { name: "functions", dependencies: { "firebase-admin": "^12.0.0" } } });
    expect(await scanRepo("github_pat_TEST", { ...REPO, rootDir: "apps/web" }, Date.now() + 30_000, { fetch: n.fetch })).toMatchObject({ status: "scanned", packages: 1 });
    expect(scanWrite(f)).toMatchObject({
      lockfilePath: "apps/web/package.json", packageCount: 1,
      note: expect.stringMatching(/^The repository root's package-lock\.json isn't a workspace that includes apps\/web, so the versions come from apps\/web\/package\.json ranges \(approximate\)\./),
    });
    expect(String(scanWrite(f)?.note)).not.toContain("(workspaces)");
  });

  it("an npm lockfile that lists the folder is enough (the root package.json isn't read)", async () => {
    const f = fakeDb([[], []]);
    h.current = f;
    const ws = JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "apps/web": { name: "web" }, "node_modules/next": { version: "16.3.8" } } });
    const n = tree({ rootLock: ws });
    expect(await scanRepo("github_pat_TEST", { ...REPO, rootDir: "apps/web" }, Date.now() + 30_000, { fetch: n.fetch })).toMatchObject({ status: "scanned" });
    expect(scanWrite(f)).toMatchObject({ lockfilePath: "package-lock.json", note: expect.stringContaining("(workspaces)") });
    expect(n.seen).not.toContain("https://api.github.com/repos/acme/acme-shop/contents/package.json?ref=main");
  });
});

// Review T1 minor 4: an unusable Root Directory is scanned at the root, and the card says why.
describe("scanRepo, an unusable Root Directory", () => {
  it("scans the root and notes that the Root Directory couldn't be used", async () => {
    const f = fakeDb([[], []]);
    h.current = f;
    const r = await scanRepo("github_pat_TEST", { ...REPO, rootDir: null, rootDirUnsupported: "my app" }, Date.now() + 30_000, { fetch: net().fetch });
    expect(r).toMatchObject({ status: "scanned" });
    const scan = payloadOf(f.writes.find((w) => w.kind === "insert" && w.table === dependencyScans)!.calls);
    expect(scan).toMatchObject({ lockfilePath: "package-lock.json", lockfileSha: `odd:${LOCK_SHA}` });
    expect(String(scan?.note)).toMatch(/^The Vercel Root Directory "my app" couldn't be used \(Watchbell reads plain folder names, at most 4 deep\); scanned the repository root\./);
  });
});

describe("scanDirs / reposToScan", () => {
  it("each repository's folder is its linked app's Root Directory (a watched app first, then by name)", async () => {
    const R2 = "44444444-4444-4444-8444-444444444444";
    const R3 = "55555555-5555-4555-8555-555555555555";
    h.current = fakeDb([[
      { repoId: REPO.id, name: "web-b", monitored: true, meta: { rootDirectory: "apps/b" } },
      { repoId: REPO.id, name: "web-a", monitored: false, meta: { rootDirectory: "apps/web" } },
      { repoId: R2, name: "solo", monitored: true, meta: {} },
      { repoId: R3, name: "odd", monitored: true, meta: { rootDirectory: null, rootDirectoryUnsupported: "my app" } },
      { repoId: R3, name: "a-unwatched", monitored: false, meta: { rootDirectory: "apps/x" } },
    ]]);
    expect(await scanDirs([REPO.id, R2, R3, "nope"])).toEqual(new Map([
      [REPO.id, { dir: "apps/b", unsupported: null, branch: null }], [R2, { dir: null, unsupported: null, branch: null }], [R3, { dir: null, unsupported: "my app", branch: null }],
    ]));
  });

  it("reposToScan carries the folder and the production branch to the scan", async () => {
    h.current = fakeDb([[], [{ id: REPO.id, fullName: REPO.fullName, defaultBranch: "main", scannedAt: null }], [{ repoId: REPO.id, name: "web", monitored: true, meta: { rootDirectory: "./apps/web/", productionBranch: "web-revamp" } }]]);
    expect(await reposToScan()).toEqual([{ id: REPO.id, fullName: REPO.fullName, defaultBranch: "main", scannedAt: null, rootDir: "apps/web", rootDirUnsupported: null, prodBranch: "web-revamp" }]);
  });

  // Watchbell 1.2.2 (D15): production was built from web-revamp while the project's production branch says main; the scan
  // reads what is live (then the same exists-else-default rule). A CLI deploy keeps the production branch.
  it("the scan's branch is the Git branch the live production deployment was built from", async () => {
    h.current = fakeDb([[
      { repoId: REPO.id, name: "web", monitored: true, meta: { productionBranch: "main", productionSource: { kind: "git", ref: "web-revamp" } } },
      { repoId: "44444444-4444-4444-8444-444444444444", name: "cli", monitored: true, meta: { productionBranch: "release", productionSource: { kind: "cli" } } },
    ]]);
    const dirs = await scanDirs([REPO.id, "44444444-4444-4444-8444-444444444444"]);
    expect(dirs.get(REPO.id)).toMatchObject({ branch: "web-revamp", fallback: "main" });
    expect(dirs.get("44444444-4444-4444-8444-444444444444")?.branch).toBe("release");
    expect(dirs.get("44444444-4444-4444-8444-444444444444")?.fallback).toBeUndefined();
  });
});

// Review T1 minor 5: "Scan now" on an app's page scans that app's own folder.
describe("scanAppNow", () => {
  const key = Buffer.alloc(32, 4).toString("base64");
  const sealed = seal("github_pat_TESTONLY_0123456789abcdef", key);
  const acc = { id: "acc-1", provider: "github", credentialCiphertext: sealed.ciphertext, credentialIv: sealed.iv };
  it("uses the clicked app's Root Directory, not another app's of the same repository", async () => {
    const seen: string[] = [];
    const fetch = (async (url: string) => {
      seen.push(url);
      if (new URL(url).pathname === "/repos/acme/acme-shop/contents/apps/admin") return json({ message: "Not Found" }, 404);
      return json({}, 500);
    }) as unknown as typeof globalThis.fetch;
    h.current = fakeDb([[{ app: "admin", id: REPO.id, fullName: REPO.fullName, defaultBranch: "main", goneAt: null, meta: { rootDirectory: "apps/admin" } }], [acc]]);
    expect(await scanAppNow("22222222-2222-4222-8222-222222222222", { fetch })).toEqual({ ok: false, error: "The scan failed: The folder apps/admin (the Vercel project's Root Directory) isn't in acme/acme-shop on main." });
    expect(seen).toEqual(["https://api.github.com/repos/acme/acme-shop/contents/apps/admin?ref=main"]);
  });
  it("scans the clicked app's production branch when the repository has it", async () => {
    const seen: string[] = [];
    const fetch = (async (url: string) => {
      seen.push(url);
      const p = new URL(url).pathname;
      if (p === "/repos/acme/acme-shop/git/ref/heads/web-revamp") return json({ object: { sha: "9".repeat(40) } });
      if (p === "/repos/acme/acme-shop/contents/") return json({ message: "Not Found" }, 404);
      return json({}, 500);
    }) as unknown as typeof globalThis.fetch;
    h.current = fakeDb([[{ app: "shop", id: REPO.id, fullName: REPO.fullName, defaultBranch: "main", goneAt: null, meta: { productionBranch: "web-revamp" } }], [acc]]);
    await scanAppNow("22222222-2222-4222-8222-222222222222", { fetch });
    expect(seen).toContain("https://api.github.com/repos/acme/acme-shop/contents/?ref=web-revamp");
  });
});

// Review T1 minor 1: no second ask for next. The VulnerableDependency proposal leaves next out when the app already has
// a FrameworkVulnerable update-PR proposal (pending or done) or an open Watchbell PR that updates next.
describe("fixableApps", () => {
  const APP = "22222222-2222-4222-8222-222222222222";
  const APP2 = "66666666-6666-4666-8666-666666666666";
  const vulnRow = (pkg: string, o: Record<string, unknown> = {}) => ({
    repoId: REPO.id, package: pkg, installedVersion: "15.0.0", fixedVersion: "15.2.3", vulnId: `GHSA-${pkg}`, aliases: [], severity: "critical", direct: true, ...o,
  });

  it("apps whose direct packages have a fix → their repository (unchanged path)", async () => {
    const f = fakeDb([[{ appId: APP, repoId: REPO.id }], [vulnRow("next")], []]);
    h.current = f;
    expect(await fixableApps([APP])).toEqual(new Map([[APP, REPO.id]]));
  });

  it("skips next for an app the framework proposal already asked about; other packages still count", async () => {
    h.current = fakeDb([[{ appId: APP, repoId: REPO.id }], [vulnRow("next")], []]);
    expect(await fixableApps([APP], new Set([APP]))).toEqual(new Map());
    h.current = fakeDb([[{ appId: APP, repoId: REPO.id }], [vulnRow("next"), vulnRow("lodash", { installedVersion: "4.17.20", fixedVersion: "4.17.21" })], []]);
    expect(await fixableApps([APP], new Set([APP]))).toEqual(new Map([[APP, REPO.id]]));
  });

  it("skips next for an app with an open Watchbell PR that updates next (per app, not per repository)", async () => {
    const f = fakeDb([[{ appId: APP, repoId: REPO.id }, { appId: APP2, repoId: REPO.id }], [vulnRow("next")], [{ appId: APP }]]);
    h.current = f;
    expect(await fixableApps([APP, APP2])).toEqual(new Map([[APP2, REPO.id]]));
    expect(f.queries).toHaveLength(3);
  });

  it("reads no PRs when no open advisory is for next", async () => {
    const f = fakeDb([[{ appId: APP, repoId: REPO.id }], [vulnRow("lodash", { installedVersion: "4.17.20", fixedVersion: "4.17.21" })]]);
    h.current = f;
    expect(await fixableApps([APP])).toEqual(new Map([[APP, REPO.id]]));
    expect(f.queries).toHaveLength(2);
  });
});

// Watchbell 1.9 (stage 2): other languages. Each ecosystem's most exact file is read and queried in its own OSV
// ecosystem; a repository with both package.json and composer.lock scans both.
describe("scanRepo, other ecosystems", () => {
  const COMPOSER_SHA = "5".repeat(40);
  const POM_SHA = "6".repeat(40);
  const composer = JSON.stringify({ packages: [{ name: "guzzlehttp/guzzle", version: "7.0.0" }], "packages-dev": [{ name: "phpunit/phpunit", version: "v10.0.0" }] });
  const pom = `<project><dependencies><dependency><groupId>org.apache.logging.log4j</groupId><artifactId>log4j-core</artifactId><version>2.14.1</version></dependency></dependencies></project>`;
  const advisoryOf: Record<string, unknown> = {
    "GHSA-f82v-jwr5-mffw": { id: "GHSA-f82v-jwr5-mffw", aliases: [], summary: "Next.js bypass", database_specific: { severity: "CRITICAL" },
      affected: [{ package: { name: "next", ecosystem: "npm" }, ranges: [{ type: "SEMVER", events: [{ introduced: "15.0.0" }, { fixed: "15.2.3" }] }] }] },
    "GHSA-guzz-aaaa-bbbb": { id: "GHSA-guzz-aaaa-bbbb", aliases: ["CVE-2022-31090"], summary: "Guzzle leaks", database_specific: { severity: "HIGH" },
      affected: [{ package: { name: "guzzlehttp/guzzle", ecosystem: "Packagist" }, ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "7.0.0" }, { fixed: "7.4.5" }] }] }] },
    "GHSA-jfh8-c2jp-5v3q": { id: "GHSA-jfh8-c2jp-5v3q", aliases: ["CVE-2021-44228"], summary: "Log4Shell", database_specific: { severity: "CRITICAL" },
      affected: [{ package: { name: "org.apache.logging.log4j:log4j-core", ecosystem: "Maven" }, ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "2.0" }, { fixed: "2.15.0" }] }] }] },
  };
  const idsFor: Record<string, string[]> = { "npm:next": ["GHSA-f82v-jwr5-mffw"], "Packagist:guzzlehttp/guzzle": ["GHSA-guzz-aaaa-bbbb"], "Maven:org.apache.logging.log4j:log4j-core": ["GHSA-jfh8-c2jp-5v3q"] };
  function world(files: { name: string; sha: string; body: string }[]) {
    const queries: { package: { name: string; ecosystem: string }; version: string }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      const u = new URL(url);
      if (u.hostname === "api.github.com") {
        if (u.pathname.endsWith("/contents/")) return json(files.map((f) => ({ name: f.name, type: "file", sha: f.sha, size: f.body.length })));
        const f = files.find((x) => u.pathname.endsWith(`/contents/${x.name}`));
        if (f) return new Response(f.body, { status: 200 });
        if (u.pathname.endsWith("/dependabot/alerts")) return json({ message: "Resource not accessible" }, 403);
      }
      if (url === "https://api.osv.dev/v1/querybatch") {
        const q = JSON.parse(String(init.body)).queries as typeof queries;
        queries.push(...q);
        return json({ results: q.map((x) => ({ vulns: (idsFor[`${x.package.ecosystem}:${x.package.name}`] ?? []).map((id) => ({ id })) })) });
      }
      if (url.startsWith("https://api.osv.dev/v1/vulns/")) return json(advisoryOf[decodeURIComponent(url.slice("https://api.osv.dev/v1/vulns/".length))] ?? {});
      return json({}, 500);
    }) as unknown as typeof globalThis.fetch;
    return { fetch, queries };
  }

  it("scanRepo reads composer.lock and package.json side by side", async () => {
    const f = fakeDb([[], []]);
    h.current = f;
    const w = world([
      { name: "package.json", sha: PKG_SHA, body: JSON.stringify({ dependencies: { next: "^15.0.0" } }) },
      { name: "composer.lock", sha: COMPOSER_SHA, body: composer },
    ]);
    expect(await scanRepo("github_pat_TEST", REPO, Date.now() + 30_000, { fetch: w.fetch })).toMatchObject({ status: "scanned", packages: 3 });
    expect(w.queries.map((q) => q.package.ecosystem).sort()).toEqual(["Packagist", "Packagist", "npm"]);
    const insert = f.writes.find((wr) => wr.kind === "insert" && wr.table === dependencyVulns)!;
    const rows = payloadOf(insert.calls) as unknown as Record<string, unknown>[];
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ package: "next", ecosystem: "npm", file: "package.json", fixedVersion: "15.2.3", direct: true }),
      expect.objectContaining({ package: "guzzlehttp/guzzle", installedVersion: "7.0.0", ecosystem: "Packagist", file: "composer.lock", fixedVersion: "7.4.5", severity: "high", direct: false }),
    ]));
    const scan = payloadOf(f.writes.find((wr) => wr.kind === "insert" && wr.table === dependencyScans)!.calls)!;
    expect(scan).toMatchObject({ lockfilePath: "package.json", packageCount: 3 });
    expect(String(scan.note)).toContain("package.json");
    expect(String(scan.note)).toContain("composer.lock");
    // Both files are in the scan key: a change to either scans again.
    expect(String(scan.lockfileSha)).toContain(PKG_SHA);
    expect(String(scan.lockfileSha)).toContain(COMPOSER_SHA);
  });

  it("a pom.xml scan says approximate", async () => {
    const f = fakeDb([[], []]);
    h.current = f;
    const w = world([{ name: "pom.xml", sha: POM_SHA, body: pom }]);
    expect(await scanRepo("github_pat_TEST", REPO, Date.now() + 30_000, { fetch: w.fetch })).toMatchObject({ status: "scanned", packages: 1 });
    const scan = payloadOf(f.writes.find((wr) => wr.kind === "insert" && wr.table === dependencyScans)!.calls)!;
    expect(scan).toMatchObject({ lockfilePath: "pom.xml", lockfileSha: POM_SHA, packageCount: 1 });
    expect(String(scan.note)).toContain("versions come from pom.xml");
    expect(String(scan.note)).toContain("approximate");
    const rows = payloadOf(f.writes.find((wr) => wr.kind === "insert" && wr.table === dependencyVulns)!.calls) as unknown as Record<string, unknown>[];
    expect(rows).toEqual([expect.objectContaining({ package: "org.apache.logging.log4j:log4j-core", ecosystem: "Maven", file: "pom.xml", fixedVersion: "2.15.0" })]);
  });

  it("the approximate note survives the 300-character clip behind a long branch note", async () => {
    const f = fakeDb([[], []]);
    h.current = f;
    const branch = `release/${"x".repeat(180)}`;
    const w = world([{ name: "pom.xml", sha: POM_SHA, body: pom }]);
    const fetch = (async (url: string, init: RequestInit) =>
      new URL(url).pathname.includes("/git/ref/heads/") ? json({ object: { sha: "9".repeat(40) } }) : w.fetch(url, init)) as unknown as typeof globalThis.fetch;
    expect(await scanRepo("github_pat_TEST", { ...REPO, prodBranch: branch }, Date.now() + 30_000, { fetch })).toMatchObject({ status: "scanned" });
    const note = String(payloadOf(f.writes.find((wr) => wr.kind === "insert" && wr.table === dependencyScans)!.calls)!.note);
    expect(note.length).toBeLessThanOrEqual(300);
    expect(note).toContain("approximate");
  });

  it("a lockfile is preferred over a manifest of the same ecosystem (gradle.lockfile over pom.xml)", async () => {
    const f = fakeDb([[], []]);
    h.current = f;
    const w = world([
      { name: "pom.xml", sha: POM_SHA, body: pom },
      { name: "gradle.lockfile", sha: "7".repeat(40), body: "org.apache.logging.log4j:log4j-core:2.17.1=runtimeClasspath\nempty=\n" },
    ]);
    await scanRepo("github_pat_TEST", REPO, Date.now() + 30_000, { fetch: w.fetch });
    expect(w.queries).toEqual([{ package: { name: "org.apache.logging.log4j:log4j-core", ecosystem: "Maven" }, version: "2.17.1" }]);
    const scan = payloadOf(f.writes.find((wr) => wr.kind === "insert" && wr.table === dependencyScans)!.calls)!;
    expect(String(scan.note)).not.toContain("approximate");
  });

  it("an unreadable file of one ecosystem keeps that ecosystem's open rows (not resolved)", async () => {
    const open = [{ id: "row-guzzle", ecosystem: "Packagist", package: "guzzlehttp/guzzle", installedVersion: "7.0.0", vulnId: "GHSA-guzz-aaaa-bbbb", severity: "high", fixedVersion: "7.4.5", summary: "", aliases: [], dev: false, direct: false, source: "osv" }];
    const f = fakeDb([[], open]);
    h.current = f;
    const w = world([
      { name: "package.json", sha: PKG_SHA, body: JSON.stringify({ dependencies: { next: "^15.0.0" } }) },
      { name: "composer.lock", sha: COMPOSER_SHA, body: "not json" },
    ]);
    expect(await scanRepo("github_pat_TEST", REPO, Date.now() + 30_000, { fetch: w.fetch })).toMatchObject({ status: "scanned" });
    const resolves = f.writes.filter((wr) => wr.kind === "update" && wr.table === dependencyVulns && "resolvedAt" in (payloadOf(wr.calls) ?? {}));
    expect(resolves).toEqual([]);
    const scan = payloadOf(f.writes.find((wr) => wr.kind === "insert" && wr.table === dependencyScans)!.calls)!;
    expect(String(scan.note)).toContain("composer.lock couldn't be read");
  });
});

// Ruling (Task 4): an app added by its address keeps its folder in meta.rootDir; the scan reads it too.
describe("the scanned folder of an app added by address", () => {
  it("scanDirs reads meta.rootDirectory, else meta.rootDir", async () => {
    const R2 = "44444444-4444-4444-8444-444444444444";
    h.current = fakeDb([[
      { repoId: REPO.id, name: "manual", monitored: true, meta: { rootDir: "backend", url: "https://shop.example.com" } },
      { repoId: R2, name: "vercel", monitored: true, meta: { rootDirectory: "apps/web" } },
    ]]);
    const dirs = await scanDirs([REPO.id, R2]);
    expect(dirs.get(REPO.id)?.dir).toBe("backend");
    expect(dirs.get(R2)?.dir).toBe("apps/web");
  });

  it("Scan now uses an added-by-address app's folder", async () => {
    const key = Buffer.alloc(32, 4).toString("base64");
    const sealed = seal("github_pat_TESTONLY_0123456789abcdef", key);
    const acc = { id: "acc-1", provider: "github", credentialCiphertext: sealed.ciphertext, credentialIv: sealed.iv };
    const seen: string[] = [];
    const fetch = (async (url: string) => {
      seen.push(url);
      return json({ message: "Not Found" }, 404);
    }) as unknown as typeof globalThis.fetch;
    h.current = fakeDb([[{ app: "manual", id: REPO.id, fullName: REPO.fullName, defaultBranch: "main", goneAt: null, meta: { rootDir: "backend" } }], [acc]]);
    await scanAppNow("22222222-2222-4222-8222-222222222222", { fetch });
    expect(seen).toEqual(["https://api.github.com/repos/acme/acme-shop/contents/backend?ref=main"]);
  });
});

// 1.9.1: an advisory waits (nothing to apply yet) when it has no fixed version, or the app's last transitive fix left
// its package open; the VulnerableDependency alert then repeats once a day.
describe("loadAppDeps: waiting advisories", () => {
  const APP_ID = "22222222-2222-4222-8222-222222222222";
  const row = (pkg: string, fixed: string | null, direct = false) =>
    ({ repoId: REPO.id, package: pkg, installedVersion: "1.0.0", fixedVersion: fixed, severity: "high", summary: "", dev: false, direct });
  it("marks no-fix advisories and the packages the last transitive fix left open", async () => {
    h.current = fakeDb([
      [{ appId: APP_ID, repoId: REPO.id, error: null }],
      [row("parse5", "8.1.1"), row("ws", null), row("glob", "10.0.1"), row("parse5-direct", "8.1.1", true)],
      [{ value: { [APP_ID]: { at: "2026-12-26T00:00:00Z", kind: "nothing", text: "x", open: ["parse5", "parse5-direct"] } } }],
    ]);
    const [d] = await loadAppDeps([APP_ID]);
    expect(Object.fromEntries(d.vulns.map((v) => [v.package, v.waiting]))).toEqual({ parse5: true, ws: true, glob: false, "parse5-direct": false });
  });
  it("without a recorded outcome only the no-fix ones wait", async () => {
    h.current = fakeDb([[{ appId: APP_ID, repoId: REPO.id, error: null }], [row("parse5", "8.1.1"), row("ws", null)], []]);
    const [d] = await loadAppDeps([APP_ID]);
    expect(d.vulns.map((v) => v.waiting)).toEqual([false, true]);
  });
});
