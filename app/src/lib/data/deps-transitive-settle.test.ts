import { describe, expect, it, vi } from "vitest";

// Watchbell 1.8.8: after GitHub Actions pushed (or didn't), open the PR, delete an unused branch (owner 2a), or give up.
vi.mock("@/db/client", () => ({ db: () => { throw new Error("no database in tests"); } }));
vi.mock("@/lib/extensions", () => ({ extensions: { nav: [], palette: [] } }));

import { DEPS_COPY } from "@/lib/copy/edition";
import { LATE_KEY, OUTCOME_KEY, PENDING_KEY, type Pending, type SettleDeps, settleTransitive, transitiveViewOf } from "./deps-transitive";

const APP = "22222222-2222-4222-8222-222222222222";
const REPO = "33333333-3333-4333-8333-333333333333";
const SHA = "a".repeat(40);
const BRANCH = "watchpost/deps-0a1b2c3d";
const KEY = `acme/acme-notes#${BRANCH}`;
const now = new Date("2026-12-04T10:00:00Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
const ok = <T>(data: T) => ({ ok: true as const, data });
const lock = (minimatch: string) => JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "node_modules/glob/node_modules/minimatch": { version: minimatch } } });
const entry = (o: Partial<Pending> = {}): Pending => ({ appId: APP, repoId: REPO, base: "main", sha: SHA, lockfile: "package-lock.json", dir: null, names: ["minimatch"], at: ago(3), ...o });

function deps(o: Partial<SettleDeps> & { pendingMap?: Record<string, Pending>; lateMap?: Record<string, Pending>; after?: string } = {}) {
  const put = vi.fn().mockResolvedValue(undefined);
  const drop = vi.fn().mockResolvedValue(undefined);
  const d: SettleDeps = {
    token: vi.fn().mockResolvedValue("t"),
    read: vi.fn(async (key: string) => (key === PENDING_KEY ? o.pendingMap ?? {} : key === LATE_KEY ? o.lateMap ?? {} : {})),
    put, drop,
    vulns: vi.fn().mockResolvedValue([{ package: "minimatch", installedVersion: "11.0.4", fixedVersion: "11.0.7", vulnId: "GHSA-cf2h", severity: "high", dev: false, direct: false }]),
    record: vi.fn().mockResolvedValue(undefined),
    branchHead: vi.fn().mockResolvedValue(ok("b".repeat(40))),
    lockfileAt: vi.fn(async (_t: string, _r: string, ref: string) => ok(ref === SHA ? lock("11.0.4") : o.after ?? lock("11.0.10"))),
    createPull: vi.fn().mockResolvedValue(ok({ number: 9, url: "https://github.com/acme/acme-notes/pull/9" })),
    deleteBranch: vi.fn().mockResolvedValue(ok(true)),
    openPulls: vi.fn().mockResolvedValue(ok([])),
    ...o,
  };
  return d;
}
const deadline = () => Date.now() + 60_000;

describe("settleTransitive (1.8.8)", () => {
  it("opens the PR from the lockfile the branch really holds, records it and drops the request", async () => {
    const d = deps({ pendingMap: { [KEY]: entry() } });
    expect(await settleTransitive(now, deadline(), d)).toEqual({ opened: 1, deleted: 0, expired: 0 });
    expect(d.createPull).toHaveBeenCalledWith("t", "acme/acme-notes", BRANCH, "main", "Watchbell: update 1 vulnerable packages (transitive)", expect.stringContaining("minimatch 11.0.4 → 11.0.10"), expect.anything());
    expect(d.record).toHaveBeenCalledWith(expect.objectContaining({ repoId: REPO, appId: APP, number: 9, branch: BRANCH, baseBranch: "main", headSha: "b".repeat(40), packages: ["minimatch"], auto: false, stage: "checks" }));
    expect(d.put).toHaveBeenCalledWith(OUTCOME_KEY, APP, expect.objectContaining({ kind: "opened", text: "Pull request #9 opened: 1 package fixed.", pr: 9 }));
    expect(d.drop).toHaveBeenCalledWith(PENDING_KEY, KEY);
    expect(d.deleteBranch).not.toHaveBeenCalled();
  });

  it("deletes the branch and says so when nothing was fixed (owner 2a)", async () => {
    const d = deps({ pendingMap: { [KEY]: entry() }, after: lock("11.0.4") });
    expect(await settleTransitive(now, deadline(), d)).toEqual({ opened: 0, deleted: 1, expired: 0 });
    expect(d.createPull).not.toHaveBeenCalled();
    expect(d.deleteBranch).toHaveBeenCalledTimes(1);
    expect(d.deleteBranch).toHaveBeenCalledWith("t", "acme/acme-notes", BRANCH, expect.anything());
    expect(d.put).toHaveBeenCalledWith(OUTCOME_KEY, APP, expect.objectContaining({ kind: "nothing", text: "Nothing to change: the fixes are outside the parents' ranges. Watchbell deleted its branch." }));
    expect(d.drop).toHaveBeenCalledWith(PENDING_KEY, KEY);
  });

  // 1.9.1: the packages a finished fix left open are kept with the outcome, so their alert can say nothing can be applied
  // yet and repeat once a day.
  it("keeps the packages a fix left open with its outcome (all of them when nothing changed, none when all were fixed)", async () => {
    const nothing = deps({ pendingMap: { [KEY]: entry() }, after: lock("11.0.4") });
    await settleTransitive(now, deadline(), nothing);
    expect(nothing.put).toHaveBeenCalledWith(OUTCOME_KEY, APP, expect.objectContaining({ kind: "nothing", open: ["minimatch"] }));
    const fixed = deps({ pendingMap: { [KEY]: entry() } });
    await settleTransitive(now, deadline(), fixed);
    expect(fixed.put).toHaveBeenCalledWith(OUTCOME_KEY, APP, expect.objectContaining({ kind: "opened", open: [] }));
  });

  it("waits up to 10 minutes, then moves the request to the late list", async () => {
    const waiting = deps({ pendingMap: { [KEY]: entry({ at: ago(4) }) }, branchHead: vi.fn().mockResolvedValue(ok(null)) });
    expect(await settleTransitive(now, deadline(), waiting)).toEqual({ opened: 0, deleted: 0, expired: 0 });
    expect(waiting.drop).not.toHaveBeenCalled();
    const late = deps({ pendingMap: { [KEY]: entry({ at: ago(11) }) }, branchHead: vi.fn().mockResolvedValue(ok(null)) });
    expect(await settleTransitive(now, deadline(), late)).toEqual({ opened: 0, deleted: 0, expired: 1 });
    expect(late.put).toHaveBeenCalledWith(OUTCOME_KEY, APP, expect.objectContaining({ kind: "no-push", text: expect.stringMatching(/^GitHub Actions didn't push a change \(nothing to update, or the run failed: see the actions repository's runs\)\./) }));
    expect(late.put).toHaveBeenCalledWith(LATE_KEY, KEY, expect.objectContaining({ appId: APP }));
    // 1.9.1 final review #1: npm update moving nothing pushes nothing, so the sent advisory packages wait from here.
    expect(late.put).toHaveBeenCalledWith(OUTCOME_KEY, APP, expect.objectContaining({ kind: "no-push", open: ["minimatch"] }));
    expect(late.drop).toHaveBeenCalledWith(PENDING_KEY, KEY);
    expect(late.deleteBranch).not.toHaveBeenCalled();
  });

  it("deletes a late push exactly once, never one with an open PR (Review Focus 2)", async () => {
    const withPr = deps({ lateMap: { [KEY]: entry({ at: ago(30) }) }, openPulls: vi.fn().mockResolvedValue(ok([{ number: 7, branch: BRANCH, title: "x", headSha: SHA, base: "main" }])) });
    await settleTransitive(now, deadline(), withPr);
    expect(withPr.deleteBranch).not.toHaveBeenCalled();
    const lone = deps({ lateMap: { [KEY]: entry({ at: ago(30) }) } });
    expect(await settleTransitive(now, deadline(), lone)).toEqual({ opened: 0, deleted: 1, expired: 0 });
    expect(lone.deleteBranch).toHaveBeenCalledTimes(1);
    expect(lone.put).toHaveBeenCalledWith(OUTCOME_KEY, APP, expect.objectContaining({ kind: "no-push", text: "GitHub Actions pushed after the wait; Watchbell deleted the branch." }));
    expect(lone.drop).toHaveBeenCalledWith(LATE_KEY, KEY);
    const gone = deps({ lateMap: {} });
    await settleTransitive(now, deadline(), gone);
    expect(gone.deleteBranch).not.toHaveBeenCalled();
    const old = deps({ lateMap: { [KEY]: entry({ at: ago(25 * 60) }) } });
    await settleTransitive(now, deadline(), old);
    expect(old.deleteBranch).not.toHaveBeenCalled();
    expect(old.drop).toHaveBeenCalledWith(LATE_KEY, KEY);
  });

  it("leaves everything as it was when GitHub doesn't answer, and does nothing without the token", async () => {
    const flaky = deps({ pendingMap: { [KEY]: entry() }, branchHead: vi.fn().mockResolvedValue({ ok: false, kind: "transient", error: "x" }) });
    expect(await settleTransitive(now, deadline(), flaky)).toEqual({ opened: 0, deleted: 0, expired: 0 });
    expect(flaky.drop).not.toHaveBeenCalled();
    const none = deps({ pendingMap: { [KEY]: entry() }, token: vi.fn().mockResolvedValue(null) });
    expect(await settleTransitive(now, deadline(), none)).toEqual({ opened: 0, deleted: 0, expired: 0 });
    expect(none.branchHead).not.toHaveBeenCalled();
  });
});

describe("transitiveViewOf (1.8.8: the card's line)", () => {
  const v = (o: Record<string, unknown> = {}) => ({ package: "minimatch", installedVersion: "11.0.4", fixedVersion: "11.0.7", vulnId: "GHSA-cf2h", severity: "high" as const, dev: false, direct: false, ...o });
  const base = { appId: APP, vulns: [v(), v({ package: "glob" }), v({ package: "next", direct: true })], lockfilePath: "package-lock.json", writeConnected: true, actionsRepo: "acme/actions", pending: {}, outcomes: {}, pr: null, repoFullName: "acme/acme-notes", now };
  it("counts the fixable names and says what blocks the button, first blocker first", () => {
    expect(transitiveViewOf(base)).toEqual({ fixable: 2, majorOnly: [], pinned: [], viaParents: [], blocker: null, waiting: false, outcome: null, progress: null, running: false, openPr: null });
    // 15 Dec 2026: a name pinned by "overrides" (read at scan time) gets no button; the card says to change it there.
    expect(transitiveViewOf({ ...base, vulns: [v()], pinned: ["minimatch"] })).toMatchObject({ fixable: 0, pinned: ["minimatch"] });
    // 15 Dec 2026: a fix only on another major isn't offered (no button), and the card says which.
    expect(transitiveViewOf({ ...base, vulns: [v({ installedVersion: "10.2.3", fixedVersion: "11.0.8" })] })).toMatchObject({ fixable: 0, majorOnly: ["minimatch"] });
    expect(transitiveViewOf({ ...base, writeConnected: false, actionsRepo: null }).blocker).toMatch(/^A GitHub PR-write token is needed/);
    expect(transitiveViewOf({ ...base, actionsRepo: null }).blocker).toBe(`Fixing transitive packages needs GitHub Actions: set the actions repository in ${DEPS_COPY.lockfileSettings}.`);
    expect(transitiveViewOf({ ...base, lockfilePath: "pnpm-lock.yaml" }).blocker).toBe("Only package-lock.json can be fixed this way for now.");
  });
  it("is waiting while a request for this app is pending, and shows its outcome for a day", () => {
    expect(transitiveViewOf({ ...base, pending: { [KEY]: entry() } }).waiting).toBe(true);
    expect(transitiveViewOf({ ...base, pending: { [KEY]: entry({ appId: "other" }) } }).waiting).toBe(false);
    const recent = { at: ago(30), kind: "opened" as const, text: "Pull request #9 opened: 1 package fixed.", pr: 9 };
    expect(transitiveViewOf({ ...base, outcomes: { [APP]: recent } }).outcome).toEqual({ at: new Date(recent.at), text: recent.text, pr: 9 });
    expect(transitiveViewOf({ ...base, outcomes: { [APP]: { ...recent, at: ago(25 * 60) } } }).outcome).toBeNull();
  });
});

describe("settleTransitive, final review fixes (1.8.8)", () => {
  it("keeps the request when opening the PR timed out, then adopts the PR GitHub made (I2)", async () => {
    const slow = deps({ pendingMap: { [KEY]: entry() }, createPull: vi.fn().mockResolvedValue({ ok: false, kind: "transient", error: "GitHub didn't answer within 8 seconds." }) });
    expect(await settleTransitive(now, deadline(), slow)).toEqual({ opened: 0, deleted: 0, expired: 0 });
    expect(slow.deleteBranch).not.toHaveBeenCalled();
    expect(slow.drop).not.toHaveBeenCalled();
    const next = deps({ pendingMap: { [KEY]: entry() }, openPulls: vi.fn().mockResolvedValue(ok([{ number: 9, branch: BRANCH, title: "t", headSha: SHA, base: "main" }])) });
    expect(await settleTransitive(now, deadline(), next)).toEqual({ opened: 1, deleted: 0, expired: 0 });
    expect(next.createPull).not.toHaveBeenCalled();
    expect(next.record).toHaveBeenCalledWith(expect.objectContaining({ number: 9, branch: BRANCH }));
    expect(next.drop).toHaveBeenCalledWith(PENDING_KEY, KEY);
  });

  it("titles the PR with the app's folder, even when the lockfile is the root's (I3)", async () => {
    const d = deps({ pendingMap: { [KEY]: entry({ dir: "apps/web" }) } });
    await settleTransitive(now, deadline(), d);
    expect(d.createPull).toHaveBeenCalledWith("t", "acme/acme-notes", BRANCH, "main", "Watchbell: update 1 vulnerable packages in apps/web (transitive)", expect.any(String), expect.anything());
  });

  it("gives up on a request after a day, deleting its branch when no PR came from it (I4)", async () => {
    const stuck = deps({ pendingMap: { [KEY]: entry({ at: ago(25 * 60) }) }, lockfileAt: vi.fn().mockResolvedValue({ ok: false, kind: "transient", error: "x" }) });
    expect(await settleTransitive(now, deadline(), stuck)).toEqual({ opened: 0, deleted: 1, expired: 1 });
    expect(stuck.deleteBranch).toHaveBeenCalledTimes(1);
    expect(stuck.put).toHaveBeenCalledWith(OUTCOME_KEY, APP, expect.objectContaining({ kind: "expired", text: "The request didn't finish within a day; Watchbell deleted its branch. Ask again." }));
    expect(stuck.drop).toHaveBeenCalledWith(PENDING_KEY, KEY);
    const noBranch = deps({ pendingMap: { [KEY]: entry({ at: ago(25 * 60) }) }, branchHead: vi.fn().mockResolvedValue({ ok: false, kind: "transient", error: "x" }) });
    expect(await settleTransitive(now, deadline(), noBranch)).toEqual({ opened: 0, deleted: 0, expired: 1 });
    expect(noBranch.put).toHaveBeenCalledWith(OUTCOME_KEY, APP, expect.objectContaining({ kind: "expired", text: "The request didn't finish within a day. Ask again." }));
    expect(noBranch.drop).toHaveBeenCalledWith(PENDING_KEY, KEY);
  });

  it("never deletes a late branch that is pending again (I5)", async () => {
    const d = deps({ pendingMap: { [KEY]: entry() }, lateMap: { [KEY]: entry({ at: ago(30) }) }, lockfileAt: vi.fn().mockResolvedValue({ ok: false, kind: "transient", error: "x" }) });
    await settleTransitive(now, deadline(), d);
    expect(d.deleteBranch).not.toHaveBeenCalled();
  });
});

describe("settleTransitive outcome kinds (1.8.9)", () => {
  it("a refused pull request is tagged refused, so the card stops at step 4", async () => {
    const d = deps({ pendingMap: { [KEY]: entry() }, createPull: vi.fn().mockResolvedValue({ ok: false, kind: "invalid", error: "Validation Failed." }) });
    await settleTransitive(now, deadline(), d);
    expect(d.put).toHaveBeenCalledWith(OUTCOME_KEY, APP, expect.objectContaining({ kind: "refused", text: expect.stringContaining("GitHub refused the pull request: Validation Failed.") }));
  });
});

describe("transitiveViewOf progress (1.8.9)", () => {
  const base = { appId: APP, vulns: [], lockfilePath: "package-lock.json", writeConnected: true, actionsRepo: "acme/actions", pending: {}, outcomes: {}, pr: null, repoFullName: "acme/acme-notes", now };
  const row = (stage: "preview" | "ready-manual") => ({ number: 9, branch: BRANCH, packages: ["minimatch"], stage, stageText: null, openedAt: new Date(ago(20)), previewReadyAt: null, finishedAt: stage === "ready-manual" ? new Date(ago(1)) : null });
  it("a pending request for this app: the steps run from step 2", () => {
    const t = transitiveViewOf({ ...base, pending: { [KEY]: entry() } });
    expect(t.running).toBe(true);
    expect(t.progress?.state).toBe("running");
    expect(t.progress?.steps[1].state).toBe("now");
    expect(transitiveViewOf({ ...base, pending: { [KEY]: entry({ appId: "other" }) } }).progress).toBeNull();
  });
  it("an open PR in preview runs step 6; a PR ready to merge no longer counts as running", () => {
    const t = transitiveViewOf({ ...base, pr: row("preview") });
    expect(t.running).toBe(true);
    expect(t.progress?.steps[5].state).toBe("now");
    const r = transitiveViewOf({ ...base, pr: row("ready-manual") });
    expect(r.running).toBe(false);
    expect(r.progress?.state).toBe("ready");
  });
  const open = { package: "minimatch", installedVersion: "11.0.8", fixedVersion: "11.0.10", vulnId: "GHSA-3924", severity: "low" as const, dev: true, direct: false };
  const noPush = { [APP]: { at: ago(5), kind: "no-push" as const, text: "GitHub Actions didn't push a change" } };
  it("an outcome with its kind stops on its step", () => {
    const t = transitiveViewOf({ ...base, vulns: [open], outcomes: noPush });
    expect(t.progress?.steps[1].state).toBe("failed");
    expect(t.running).toBe(false);
  });
  // 15 Dec 2026: the owner fixed minimatch by hand; the scan was clean, yet the card still showed the old red run until
  // a day had passed. Once no transitive advisory is open, a finished run's steps go; a moving run or an open PR stays.
  it("once no transitive advisory is open, a finished run's steps go (a clean scan looks clean)", () => {
    expect(transitiveViewOf({ ...base, outcomes: noPush }).progress).toBeNull();
    expect(transitiveViewOf({ ...base, vulns: [{ ...open, direct: true }], outcomes: noPush }).progress).toBeNull();
    expect(transitiveViewOf({ ...base, pending: { [KEY]: entry() } }).progress?.state).toBe("running");
    expect(transitiveViewOf({ ...base, pr: row("ready-manual") }).progress?.state).toBe("ready");
  });
});

describe("transitiveViewOf, deferred minors (1.8.9)", () => {
  const base = { appId: APP, vulns: [], lockfilePath: "package-lock.json", writeConnected: true, actionsRepo: "acme/actions", pending: {}, outcomes: {}, pr: null, repoFullName: "acme/acme-notes", now };
  const row = (stage: "ready-manual" | "failed" | "merged" | "closed") => ({ number: 9, branch: BRANCH, packages: ["minimatch"], stage, stageText: null, openedAt: new Date(ago(20)), previewReadyAt: null, finishedAt: new Date(ago(1)) });
  it("M2: a PR still open on GitHub (ready, failed) is named, so the card holds the button back", () => {
    expect(transitiveViewOf({ ...base, pr: row("ready-manual") }).openPr).toBe(9);
    expect(transitiveViewOf({ ...base, pr: row("failed") }).openPr).toBe(9);
    expect(transitiveViewOf({ ...base, pr: row("merged") }).openPr).toBeNull();
    expect(transitiveViewOf({ ...base, pr: row("closed") }).openPr).toBeNull();
  });
  it("M9: a pending entry with an unreadable time doesn't count as waiting or running", () => {
    const t = transitiveViewOf({ ...base, pending: { [KEY]: entry({ at: "x" }) } });
    expect(t.waiting).toBe(false);
    expect(t.running).toBe(false);
  });
});


describe("settleTransitive, 1.8.8 deferred minors (1.8.10)", () => {
  it("M1: a late branch whose delete is refused (403) writes one failure line and is dropped", async () => {
    const d = deps({ lateMap: { [KEY]: entry({ at: ago(30) }) }, deleteBranch: vi.fn().mockResolvedValue({ ok: false, kind: "scope", status: 403, error: "no" }) });
    expect(await settleTransitive(now, deadline(), d)).toEqual({ opened: 0, deleted: 0, expired: 0 });
    expect(d.put).toHaveBeenCalledWith(OUTCOME_KEY, APP, expect.objectContaining({ kind: "no-push", text: `GitHub Actions pushed after the wait, but Watchbell couldn't delete the branch: delete branch ${BRANCH} on GitHub.` }));
    expect(d.drop).toHaveBeenCalledWith(LATE_KEY, KEY);
  });

  it("M1: a late delete that times out stays for the next round", async () => {
    const d = deps({ lateMap: { [KEY]: entry({ at: ago(30) }) }, deleteBranch: vi.fn().mockResolvedValue({ ok: false, kind: "transient", error: "slow" }) });
    await settleTransitive(now, deadline(), d);
    expect(d.put).not.toHaveBeenCalled();
    expect(d.drop).not.toHaveBeenCalled();
  });

  it("M5: the didn't-push line says where to re-check the workflow", async () => {
    const d = deps({ pendingMap: { [KEY]: entry({ at: ago(11) }) }, branchHead: vi.fn().mockResolvedValue(ok(null)) });
    await settleTransitive(now, deadline(), d);
    expect(d.put).toHaveBeenCalledWith(OUTCOME_KEY, APP, expect.objectContaining({
      kind: "no-push",
      text: `GitHub Actions didn't push a change (nothing to update, or the run failed: see the actions repository's runs). If every run fails, copy the workflow again from ${DEPS_COPY.lockfileSettings} and check its secret name.`,
    }));
  });

  it("M6: when recording the PR fails the request stays, and the next round adopts the PR and records it", async () => {
    const first = deps({ pendingMap: { [KEY]: entry() }, record: vi.fn().mockRejectedValue(new Error("db down")) });
    expect(await settleTransitive(now, deadline(), first)).toEqual({ opened: 0, deleted: 0, expired: 0 });
    expect(first.createPull).toHaveBeenCalledTimes(1);
    expect(first.put).not.toHaveBeenCalledWith(OUTCOME_KEY, APP, expect.objectContaining({ kind: "opened" }));
    expect(first.drop).not.toHaveBeenCalled();
    const second = deps({ pendingMap: { [KEY]: entry() }, openPulls: vi.fn().mockResolvedValue(ok([{ number: 9, branch: BRANCH, title: "x", headSha: "b".repeat(40), base: "main" }])) });
    expect(await settleTransitive(now, deadline(), second)).toEqual({ opened: 1, deleted: 0, expired: 0 });
    expect(second.createPull).not.toHaveBeenCalled();
    expect(second.record).toHaveBeenCalledTimes(1);
    expect(second.put).toHaveBeenCalledWith(OUTCOME_KEY, APP, expect.objectContaining({ kind: "opened", pr: 9 }));
    expect(second.drop).toHaveBeenCalledWith(PENDING_KEY, KEY);
  });
});
