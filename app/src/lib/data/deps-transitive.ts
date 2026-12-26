import "server-only";
import { and, desc, eq, isNull, like, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { appRepos, dependencyPrs, dependencyVulns, type Ecosystem, resources, settings } from "@/db/schema";
import { ACTIONS_WAIT_MS, fixPayload } from "@/lib/deps/actions-lockfile";
import { prDir } from "@/lib/deps/auto-policy";
import { productionMismatch, scannedBranch } from "@/lib/deps/branch";
import { inDir } from "@/lib/deps/root-dir";
import { OPEN_STAGES, type PrStage, stageLine } from "@/lib/deps/pr-watch";
import {
  copiesOf, isTransitivePr, npmLockVersion, OVERRIDE_PINS_KEY, pinnedByOverrides, TRANSITIVE_OUTCOME_KEY, TRANSITIVE_PARENTS_KEY, transitiveBranch, transitiveOutcome, transitivePrBody, transitiveTargets, transitiveTitle,
  type TransitiveVuln, type ViaParents,
} from "@/lib/deps/transitive";
import { type OutcomeKind, type StepsPr, type TransitiveProgress, transitiveSteps } from "@/lib/deps/transitive-steps";
import { DEPS_COPY } from "@/lib/copy/edition";
import { pausedSections } from "./sections-db";
import { isUuid } from "@/lib/ids";
import { branchHead, createPull, deleteBranch, dispatchLockfileFix, lockfileAt, manifestAt, openWatchpostPulls, repoInfo } from "@/lib/providers/github-write";
import type { FetchOpts } from "@/lib/providers/http";
import { readActionsRepo } from "./actions-lockfile-db";
import { loadPrTarget, NEED_WRITE_TOKEN, prBase, writeAccount } from "./deps-pr";

// Watchbell 1.8.8 (docs/superpowers/specs/2026-12-04-watchbell-transitive-dependency-fixes-design.md): the owner asks
// for a lockfile-only fix of an app's transitive advisories. GitHub Actions (the owner's actions repository) runs
// `npm update <names>` on a new watchpost/deps-… branch; the settle step (below) opens the PR from what it pushed.
// State lives in ops.settings and changes only through single atomic statements (no migration).

export const PENDING_KEY = "deps.transitivePending";
export const LATE_KEY = "deps.transitiveLate";
export const OUTCOME_KEY = TRANSITIVE_OUTCOME_KEY;

// dir: the app's folder, which the PR title names (final review I3; older entries without it use the lockfile's).
export type Pending = { appId: string; repoId: string; base: string; sha: string; lockfile: string; dir?: string | null; names: string[]; at: string };

// value || {field: value}: one statement, so a request and the settle step dropping another entry can't lose each other.
export async function putSetting(key: string, field: string, value: unknown, now = new Date()): Promise<void> {
  const piece = { [field]: value };
  await db().insert(settings).values({ key, value: piece })
    .onConflictDoUpdate({ target: settings.key, set: { value: sql`${settings.value} || ${JSON.stringify(piece)}::jsonb`, updatedAt: now } });
}

// 1.8.10 (1.8.8 deferred minor M3): the pending slot in one statement. Written only when neither this branch, nor this
// app, nor another app of the same repository folder or lockfile (a workspace's root lockfile) already waits; true when
// it was written. Two clicks at once: one
// wins, the other is refused before anything is sent to GitHub Actions.
export async function claimPending(key: string, entry: Pending, now = new Date()): Promise<boolean> {
  const piece = { [key]: entry };
  const vars = JSON.stringify({ a: entry.appId, r: entry.repoId, d: entry.dir ?? null, l: entry.lockfile });
  const rows = await db().insert(settings).values({ key: PENDING_KEY, value: piece })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: sql`${settings.value} || ${JSON.stringify(piece)}::jsonb`, updatedAt: now },
      setWhere: sql`(${settings.value} -> ${key}) IS NULL AND NOT jsonb_path_exists(${settings.value}, '$.* ? (@.appId == $a || (@.repoId == $r && (@.dir == $d || @.lockfile == $l)))', ${vars}::jsonb)`,
    })
    .returning({ key: settings.key });
  return rows.length > 0;
}

export async function dropSetting(key: string, field: string, now = new Date()): Promise<void> {
  await db().update(settings).set({ value: sql`${settings.value} - ${field}`, updatedAt: now }).where(eq(settings.key, key));
}

// 1.9.1: one repository's recorded parents ({ package: [names] }) out of the deps.transitiveParents setting; anything
// malformed counts as no parent.
export function parentsOfRepo(all: Record<string, unknown>, repoId: string): Record<string, string[]> {
  const mine = all[repoId];
  if (!mine || typeof mine !== "object" || Array.isArray(mine)) return {};
  return Object.fromEntries(Object.entries(mine as Record<string, unknown>)
    .map(([k, v]) => [k, Array.isArray(v) ? v.filter((n): n is string => typeof n === "string") : []] as const)
    .filter(([, v]) => v.length));
}

export async function readSetting<T>(key: string): Promise<Record<string, T>> {
  const [row] = await db().select({ value: settings.value }).from(settings).where(eq(settings.key, key)).limit(1);
  const v = row?.value;
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, T>) : {};
}

// The repository's open npm advisories, as the planning needs them (1.9: the fix updates package-lock.json only).
export async function openTransitiveVulns(repoId: string): Promise<TransitiveVuln[]> {
  const rows = await db().select({
    package: dependencyVulns.package, installedVersion: dependencyVulns.installedVersion, fixedVersion: dependencyVulns.fixedVersion, vulnId: dependencyVulns.vulnId,
    severity: dependencyVulns.severity, dev: dependencyVulns.dev, direct: dependencyVulns.direct,
  }).from(dependencyVulns).where(and(eq(dependencyVulns.repoId, repoId), isNull(dependencyVulns.resolvedAt), eq(dependencyVulns.ecosystem, "npm")));
  return rows;
}

export const NO_ACTIONS = `Fixing transitive packages needs GitHub Actions: set the actions repository in ${DEPS_COPY.lockfileSettings}.`;
const WAITING = "A request for this app is already waiting for GitHub Actions.";
export const NPM_ONLY = "Only package-lock.json can be fixed this way for now.";
const isPackageLock = (path: string | null) => (path ?? "package-lock.json").split("/").pop() === "package-lock.json";

type Answer = { ok: true; message: string; names: string[] } | { ok: false; error: string };

export async function requestTransitiveFix(appId: string, repoId: string, o: FetchOpts & { now?: Date } = {}): Promise<Answer> {
  const no = (error: string): Answer => ({ ok: false, error });
  if (!isUuid(appId) || !isUuid(repoId)) return no("Something in that request wasn't valid.");
  const now = o.now ?? new Date();
  const fetchOpts: FetchOpts = { timeoutMs: 8_000, ...(o.fetch ? { fetch: o.fetch } : {}) };
  const acc = await writeAccount();
  if (acc === null) return no(NEED_WRITE_TOKEN);
  if (acc === "unreadable") return no("Can't read the stored GitHub PR-write credential. Replace it on Connections.");
  const actions = await readActionsRepo();
  if (!actions) return no(NO_ACTIONS);
  // 1.8.10 (deferred minor M2): with DevOps off the minute job doesn't settle anything, so the request would only wait.
  if ((await pausedSections()).has("devops")) return no("DevOps is off (Manage › Sections), so nothing would pick the request up. Turn it on first.");
  const target = await loadPrTarget(appId, repoId);
  if ("refuse" in target) return no(target.refuse);
  if (target.appGone) return no("This app is gone from its provider.");
  const { dir } = target;
  const lockfile = target.lockfilePath ?? inDir(dir, "package-lock.json") ?? "package-lock.json";
  if (!isPackageLock(lockfile)) return no(NPM_ONLY);
  // The clear refusals first (one read); claimPending below is what really keeps two requests apart.
  const waiting = Object.values(await readSetting<Pending>(PENDING_KEY));
  if (waiting.some((p) => p?.appId === appId)) return no(WAITING);
  if (waiting.some((p) => p && p.repoId === repoId && (p.dir ?? null) === dir)) {
    return no(`Another app in the same folder of ${target.fullName} is already waiting for GitHub Actions. Ask again when it finishes.`);
  }
  if (waiting.some((p) => p && p.repoId === repoId && p.lockfile === lockfile)) {
    return no(`Another app of ${target.fullName} that uses ${lockfile} is already waiting for GitHub Actions. Ask again when it finishes.`);
  }
  const vulns = await openTransitiveVulns(repoId);
  const targets = transitiveTargets(vulns, [], parentsOfRepo(await readSetting<unknown>(TRANSITIVE_PARENTS_KEY), repoId));
  let names = targets.names;
  const { more } = targets;
  if (!names.length) return no("Nothing to fix: no transitive package has a fixed version for its open advisories.");

  const info = await repoInfo(acc.token, target.fullName, fetchOpts);
  if (!info.ok) return no(info.error);
  const pb = await prBase(acc.token, target.fullName, info.data.defaultBranch, target.meta, fetchOpts);
  if (!pb.ok) return no(pb.error);
  const base = pb.data.base;
  const mismatch = productionMismatch(target.meta.productionSource, base, now);
  if (mismatch) return no(`${mismatch} Check where production is built from, then ask again.`);
  const scanned = scannedBranch(target.lockfileSha, info.data.defaultBranch, dir);
  if (scanned && scanned !== base) {
    return no(`The dependency scan of ${target.app} read ${scanned}, but this pull request would go to ${base}. Scan again (Dependencies › Scan now on the app page), then ask again.`);
  }
  const head = pb.data.head;
  if (!head.ok) return no(head.error);
  if (!head.data) return no(`The branch ${base} wasn't found.`);
  const sha = head.data;
  const lock = await lockfileAt(acc.token, target.fullName, sha, lockfile, fetchOpts);
  if (!lock.ok) return no(lock.error);
  if (!lock.data) return no(`There is no ${lockfile} on ${base}.`);
  const version = npmLockVersion(lock.data);
  if (version !== 2 && version !== 3) return no("Lockfile version 1: run npm install once with npm 7 or newer, then ask again.");
  // 15 Dec 2026: a name pinned by "overrides" in the lockfile's package.json can't move (best effort: an unreadable
  // package.json pins nothing, and the outcome still says what really changed).
  const manifest = await manifestAt(acc.token, target.fullName, sha, fetchOpts, inDir(dirOf(lockfile), "package.json") ?? "package.json");
  const pinned = manifest.ok && manifest.data ? pinnedByOverrides(manifest.data.text, names) : [];
  if (pinned.length) {
    names = names.filter((n) => !pinned.includes(n));
    if (!names.length) {
      const one = pinned.length === 1;
      return no(`${pinned.join(", ")} ${one ? "is" : "are"} pinned by "overrides" in package.json, so a lockfile update can't move ${one ? "it" : "them"}. Change the override there.`);
    }
  }
  const open = await openWatchpostPulls(acc.token, target.fullName, fetchOpts);
  if (!open.ok) return no(open.error);
  // One Watchbell PR per folder; and (final review I3) any open transitive PR, or any PR at all when this app's lockfile
  // is a shared one outside its folder (a workspace's root lockfile), since both would rewrite the same lockfile.
  const shared = dirOf(lockfile) !== dir;
  const busy = open.data.find((p) => shared || prDir(p.title) === dir || isTransitivePr(p.title));
  if (busy) return no(`Pull request #${busy.number} of Watchbell is already open in ${target.app}. Merge or close it first.`);
  const branch = transitiveBranch(dir, sha, names);
  const had = await branchHead(acc.token, target.fullName, branch, fetchOpts);
  if (!had.ok) return no(had.error);
  if (had.data) return no(`Branch ${branch} already exists. Ask again after the next scan.`);
  const payload = fixPayload({ repo: target.fullName, base, sha, branch, lockfilePath: lockfile, names });
  if (!payload) return no("This request can't be sent to GitHub Actions (a name or path Watchbell doesn't accept).");
  const entry: Pending = { appId, repoId, base, sha, lockfile, dir, names, at: now.toISOString() };
  const key = `${target.fullName}#${branch}`;
  if (!(await claimPending(key, entry, now))) return no(WAITING);
  const sent = await dispatchLockfileFix(acc.token, actions, payload, fetchOpts);
  if (!sent.ok) {
    await dropSetting(PENDING_KEY, key, now).catch(() => console.warn("deps/transitive: giving the claim back failed"));
    return no(`GitHub Actions couldn't be reached: ${sent.error}`);
  }
  // Final review I5: a late entry of the same branch (asked again on the same base) must not delete this request's push.
  await dropSetting(LATE_KEY, key, now);
  const rest = more ? ` ${more} more wait for the next request.` : "";
  return { ok: true, message: `Asked GitHub Actions to update the lockfile for ${names.length} packages. The pull request opens in a few minutes.${rest}`, names };
}

// ---- the settle step (depPrMinuteStep, every 2 minutes) ----

const LATE_KEEP_MS = 86_400_000;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
// "apps/web/package-lock.json" → "apps/web"; the root's → null (the folder the PR title names).
const dirOf = (lockfile: string): string | null => (lockfile.includes("/") ? lockfile.slice(0, lockfile.lastIndexOf("/")) : null);
const splitKey = (key: string): { fullName: string; branch: string } | null => {
  const at = key.lastIndexOf("#");
  return at > 0 ? { fullName: key.slice(0, at), branch: key.slice(at + 1) } : null;
};

export type SettleDeps = {
  token: () => Promise<string | null>;
  read: (key: string) => Promise<Record<string, Pending>>;
  put: (key: string, field: string, value: unknown) => Promise<void>;
  drop: (key: string, field: string) => Promise<void>;
  vulns: (repoId: string) => Promise<TransitiveVuln[]>;
  record: (row: typeof dependencyPrs.$inferInsert) => Promise<void>;
  branchHead: typeof branchHead;
  lockfileAt: typeof lockfileAt;
  createPull: typeof createPull;
  deleteBranch: typeof deleteBranch;
  openPulls: typeof openWatchpostPulls;
};

const SETTLE: SettleDeps = {
  token: async () => {
    const acc = await writeAccount();
    return acc && acc !== "unreadable" ? acc.token : null;
  },
  read: (key) => readSetting<Pending>(key),
  put: (key, field, value) => putSetting(key, field, value),
  drop: (key, field) => dropSetting(key, field),
  vulns: openTransitiveVulns,
  record: async (row) => { await db().insert(dependencyPrs).values(row).onConflictDoNothing(); },
  branchHead, lockfileAt, createPull, deleteBranch, openPulls: openWatchpostPulls,
};

// Never throws. Per request: the branch Actions pushed → the PR from what it holds (or, nothing fixed, the branch
// deleted: owner 2a); no branch after ACTIONS_WAIT_MS → given up and watched a day more for a late push, which is
// deleted unless a PR was opened from it. A GitHub hiccup leaves the request as it was for the next round.
export async function settleTransitive(now: Date, deadline: number, d: SettleDeps = SETTLE): Promise<{ opened: number; deleted: number; expired: number }> {
  const out = { opened: 0, deleted: 0, expired: 0 };
  const [pending, late] = await Promise.all([d.read(PENDING_KEY).catch(() => ({})), d.read(LATE_KEY).catch(() => ({}))]);
  if (!Object.keys(pending).length && !Object.keys(late).length) return out;
  const token = await d.token().catch(() => null);
  if (!token) return out;
  const o: FetchOpts = { timeoutMs: 8_000 };
  const timeLeft = () => deadline - Date.now() > 5_000;
  // 1.8.9: the kind says on which step the card's progress stops (transitive-steps.ts).
  // 1.9.1: `open` = the advisory packages this fix left open (their alert then says nothing can be applied yet).
  const outcome = (appId: string, kind: OutcomeKind, text: string, pr?: number, open?: string[]) =>
    d.put(OUTCOME_KEY, appId, { at: now.toISOString(), kind, text, ...(pr ? { pr } : {}), ...(open ? { open } : {}) });

  for (const [key, p] of Object.entries(pending)) {
    if (!timeLeft()) break;
    const k = splitKey(key);
    if (!k || !p) continue;
    try {
      // Final review I4: a request still open after a day (GitHub kept failing) is given up, its branch deleted when no
      // PR came from it, so the card doesn't say "Waiting…" for ever.
      if (now.getTime() - Date.parse(p.at) > LATE_KEEP_MS) {
        const old = await d.branchHead(token, k.fullName, k.branch, o);
        let deleted = false;
        if (old.ok && old.data) {
          const prs = await d.openPulls(token, k.fullName, o);
          if (prs.ok && !prs.data.some((x) => x.branch === k.branch)) deleted = (await d.deleteBranch(token, k.fullName, k.branch, o)).ok;
        }
        await outcome(p.appId, "expired", deleted ? "The request didn't finish within a day; Watchbell deleted its branch. Ask again." : "The request didn't finish within a day. Ask again.");
        await d.drop(PENDING_KEY, key);
        out.expired++;
        if (deleted) out.deleted++;
        continue;
      }
      const head = await d.branchHead(token, k.fullName, k.branch, o);
      if (!head.ok) continue;
      if (!head.data) {
        if (now.getTime() - Date.parse(p.at) < ACTIONS_WAIT_MS) continue;
        // 1.8.10 (1.8.8 deferred minor M5): where to look when every run fails (the 4 Dec case: a renamed secret).
        // 1.9.1 final review #1: `npm update` moving nothing pushes nothing, so the advisory packages it was sent for
        // wait from here (a failed run looks the same; its outcome text says where to look).
        const sent = new Set(p.names);
        const waitingNow = [...new Set((await d.vulns(p.repoId)).filter((v) => sent.has(v.package)).map((v) => v.package))].sort();
        await outcome(p.appId, "no-push", `GitHub Actions didn't push a change (nothing to update, or the run failed: see the actions repository's runs). If every run fails, copy the workflow again from ${DEPS_COPY.lockfileSettings} and check its secret name.`, undefined, waitingNow);
        await d.put(LATE_KEY, key, p);
        await d.drop(PENDING_KEY, key);
        out.expired++;
        continue;
      }
      const [before, after] = await Promise.all([d.lockfileAt(token, k.fullName, p.sha, p.lockfile, o), d.lockfileAt(token, k.fullName, head.data, p.lockfile, o)]);
      if (!before.ok || !after.ok || !before.data || !after.data) continue;
      const names = new Set(p.names);
      const vulns = (await d.vulns(p.repoId)).filter((v) => names.has(v.package));
      const result = transitiveOutcome(vulns, copiesOf(before.data, names), copiesOf(after.data, names));
      const dir = p.dir !== undefined ? p.dir : dirOf(p.lockfile);
      const leftOpen = [...new Set(result.open.map((x) => x.package))].sort();
      if (!result.fixed.length) {
        const del = await d.deleteBranch(token, k.fullName, k.branch, o);
        await outcome(p.appId, "nothing", del.ok
          ? "Nothing to change: the fixes are outside the parents' ranges. Watchbell deleted its branch."
          : `Nothing to change: the fixes are outside the parents' ranges. Delete branch ${k.branch} on GitHub.`, undefined, leftOpen);
        await d.drop(PENDING_KEY, key);
        if (del.ok) out.deleted++;
        continue;
      }
      const title = transitiveTitle(result.fixed.length, dir);
      // Final review I2: a PR GitHub made although the call timed out last round is adopted, never deleted.
      const prs = await d.openPulls(token, k.fullName, o);
      if (!prs.ok) continue;
      const made = prs.data.find((x) => x.branch === k.branch);
      const pr = made ? { ok: true as const, data: { number: made.number } } : await d.createPull(token, k.fullName, k.branch, p.base, title, transitivePrBody(result, dir), o);
      if (!pr.ok && pr.kind === "transient") continue;
      if (!pr.ok) {
        const del = await d.deleteBranch(token, k.fullName, k.branch, o);
        await outcome(p.appId, "refused", `GitHub refused the pull request: ${pr.error}${del.ok ? " Watchbell deleted its branch." : ` Delete branch ${k.branch} on GitHub.`}`);
        await d.drop(PENDING_KEY, key);
        continue;
      }
      // 1.8.10 (deferred minor M6): an unrecorded PR would never be watched. The request stays; next round adopts the
      // open PR above (no second PR) and records it again (onConflictDoNothing).
      const recorded = await d.record({
        repoId: p.repoId, appId: p.appId, proposalId: null, number: pr.data.number, branch: k.branch, baseBranch: p.base, headSha: head.data, title: title.slice(0, 200),
        packages: result.fixed.map((f) => f.package), auto: false, stage: "checks", stageText: stageLine(pr.data.number, "checks"),
      }).then(() => true, () => { console.warn("deps/transitive: recording the PR failed; trying again next round"); return false; });
      if (!recorded) continue;
      await outcome(p.appId, "opened", `Pull request #${pr.data.number} opened: ${plural(result.fixed.length, "package")} fixed.`, pr.data.number, leftOpen);
      await d.drop(PENDING_KEY, key);
      out.opened++;
    } catch (e) {
      console.warn("deps/transitive: a request failed:", e instanceof Error ? e.name : "error");
    }
  }

  for (const [key, p] of Object.entries(late)) {
    if (!timeLeft()) break;
    const k = splitKey(key);
    if (!k || !p || key in pending) continue; // final review I5: asked again; the pending request owns the branch now
    try {
      if (now.getTime() - Date.parse(p.at) > LATE_KEEP_MS) {
        await d.drop(LATE_KEY, key);
        continue;
      }
      const head = await d.branchHead(token, k.fullName, k.branch, o);
      if (!head.ok || !head.data) continue;
      const open = await d.openPulls(token, k.fullName, o);
      if (!open.ok) continue;
      if (open.data.some((x) => x.branch === k.branch)) {
        await d.drop(LATE_KEY, key);
        continue;
      }
      const del = await d.deleteBranch(token, k.fullName, k.branch, o);
      // 1.8.10 (deferred minor M1): a refusal (token scope, gone repository) won't change within the day: say so once.
      if (!del.ok && del.kind === "transient") continue;
      if (!del.ok) {
        await outcome(p.appId, "no-push", `GitHub Actions pushed after the wait, but Watchbell couldn't delete the branch: delete branch ${k.branch} on GitHub.`);
        await d.drop(LATE_KEY, key);
        continue;
      }
      await outcome(p.appId, "no-push", "GitHub Actions pushed after the wait; Watchbell deleted the branch.");
      await d.drop(LATE_KEY, key);
      out.deleted++;
    } catch (e) {
      console.warn("deps/transitive: a late request failed:", e instanceof Error ? e.name : "error");
    }
  }
  return out;
}

// ---- the card (Apps › app › Dependencies) ----

export type TransitiveView = {
  fixable: number; blocker: string | null; waiting: boolean; outcome: { at: Date; text: string; pr?: number } | null;
  // 15 Dec 2026: transitive packages fixed only on another major: no PR can fix them, the card names them.
  majorOnly: string[];
  // …and those package.json pins with "overrides" (read at scan time): change the override instead.
  pinned: string[];
  // 1.9.1: packages fixed only on another major that go out with their recorded parents (the card names the parents).
  viaParents: ViaParents[];
  // 1.8.9: the steps of the newest run (null: nothing to show), and whether one is still moving (hides the button).
  progress: TransitiveProgress | null; running: boolean;
  // Deferred minor M2: the fix's PR while it is still open on GitHub after the watcher stopped (ready, failed, timed
  // out): a new request would be refused, so the card says to merge or close it instead of offering the button.
  openPr: number | null;
};
type Outcome = { at: string; text: string; pr?: number; kind?: OutcomeKind; open?: string[] };
const OUTCOME_SHOWN_MS = 86_400_000;
// Stopped by the watcher but still open on GitHub until it notices a merge or a close.
const STILL_OPEN: readonly PrStage[] = ["ready-manual", "failed", "timeout"];

// Pure: what the card shows for one app. The first blocker wins: the token, the actions repository, the lockfile kind.
export function transitiveViewOf(o: {
  appId: string; vulns: TransitiveVuln[]; lockfilePath: string | null; writeConnected: boolean; actionsRepo: string | null; pinned?: string[]; parents?: Record<string, string[]>;
  pending: Record<string, Pending>; outcomes: Record<string, Outcome>; pr: StepsPr | null; repoFullName: string; now: Date;
}): TransitiveView {
  const blocker = !o.writeConnected ? NEED_WRITE_TOKEN : !o.actionsRepo ? NO_ACTIONS : !isPackageLock(o.lockfilePath) ? NPM_ONLY : null;
  const last = o.outcomes[o.appId];
  const at = last ? new Date(last.at) : null;
  const shown = last && at && Number.isFinite(at.getTime()) && o.now.getTime() - at.getTime() < OUTCOME_SHOWN_MS;
  // The newest request of this app (a workspace repo can hold one per folder).
  // Deferred minor M9: an entry without a readable time is ignored here as in the steps (the settle step clears it).
  const mine = Object.values(o.pending).filter((p) => p?.appId === o.appId && Number.isFinite(Date.parse(p.at))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0] ?? null;
  const progress = transitiveSteps({
    pending: mine ? { at: mine.at, names: Array.isArray(mine.names) ? mine.names : [] } : null,
    pr: o.pr,
    outcome: shown ? { at: at!, text: last.text, ...(last.pr ? { pr: last.pr } : {}), ...(last.kind ? { kind: last.kind } : {}) } : null,
    actionsRepo: o.actionsRepo, repoFullName: o.repoFullName, now: o.now,
  });
  const targets = transitiveTargets(o.vulns, o.pinned ?? [], o.parents ?? {});
  const running = !!mine || (!!o.pr && OPEN_STAGES.includes(o.pr.stage));
  const openPr = o.pr && STILL_OPEN.includes(o.pr.stage) ? o.pr.number : null;
  // 15 Dec 2026: with no transitive advisory open, a finished run (nothing waiting, no PR still open) is history: its
  // steps go, so a clean scan looks clean instead of showing yesterday's red step for a day.
  const settled = !running && openPr === null && !o.vulns.some((v) => !v.direct);
  return {
    fixable: targets.packages,
    majorOnly: targets.majorOnly,
    pinned: targets.pinned,
    viaParents: targets.viaParents,
    blocker,
    waiting: !!mine,
    outcome: shown ? { at: at!, text: last.text, ...(last.pr ? { pr: last.pr } : {}) } : null,
    progress: settled ? null : progress,
    running,
    openPr,
  };
}

// 1.8.9: the app's newest transitive fix PR (title "… (transitive)"), for the card's steps. Never fails the page.
export async function latestTransitivePr(repoId: string, appId: string): Promise<StepsPr | null> {
  if (!isUuid(repoId) || !isUuid(appId)) return null;
  const rows = await db().select({
    number: dependencyPrs.number, branch: dependencyPrs.branch, packages: dependencyPrs.packages, stage: dependencyPrs.stage, stageText: dependencyPrs.stageText,
    openedAt: dependencyPrs.openedAt, previewReadyAt: dependencyPrs.previewReadyAt, finishedAt: dependencyPrs.finishedAt, title: dependencyPrs.title,
  }).from(dependencyPrs)
    .where(and(eq(dependencyPrs.repoId, repoId), eq(dependencyPrs.appId, appId), like(dependencyPrs.title, "%(transitive)")))
    .orderBy(desc(dependencyPrs.openedAt)).limit(3)
    .catch((e) => { console.warn("deps/transitive: reading the PR failed:", e instanceof Error ? e.name : "error"); return []; });
  const row = (rows ?? []).find((r) => isTransitivePr(r.title));
  if (!row) return null;
  return {
    number: row.number, branch: row.branch, packages: Array.isArray(row.packages) ? row.packages : [], stage: row.stage, stageText: row.stageText,
    openedAt: row.openedAt, previewReadyAt: row.previewReadyAt, finishedAt: row.finishedAt,
  };
}

// Reads for transitiveViewOf: two settings, the actions repository and the newest transitive PR (the page already has
// the scan and the vulns; 1.9: its npm ones count, absent ecosystem being npm).
export async function transitiveView(
  appId: string, v: { vulns: (TransitiveVuln & { ecosystem?: Ecosystem })[]; lockfilePath: string | null; writeConnected: boolean; repo: { id: string; fullName: string } }, now = new Date(),
): Promise<TransitiveView> {
  const [pending, outcomes, actionsRepo, pr, pins, parentsAll] = await Promise.all([
    readSetting<Pending>(PENDING_KEY), readSetting<Outcome>(OUTCOME_KEY), readActionsRepo(), latestTransitivePr(v.repo.id, appId), readSetting<unknown>(OVERRIDE_PINS_KEY),
    readSetting<unknown>(TRANSITIVE_PARENTS_KEY),
  ]);
  const mine = pins[v.repo.id];
  const pinned = Array.isArray(mine) ? mine.filter((n): n is string => typeof n === "string") : [];
  const vulns = v.vulns.filter((x) => (x.ecosystem ?? "npm") === "npm");
  return transitiveViewOf({ appId, vulns, lockfilePath: v.lockfilePath, writeConnected: v.writeConnected, actionsRepo, pinned, parents: parentsOfRepo(parentsAll, v.repo.id), pending, outcomes, pr, repoFullName: v.repo.fullName, now });
}

// The app's linked repository (the card's button names only the app).
export async function appRepoOf(appId: string): Promise<{ repoId: string; app: string } | null> {
  if (!isUuid(appId)) return null;
  const [row] = await db().select({ repoId: appRepos.repoId, app: resources.name }).from(appRepos).innerJoin(resources, eq(resources.id, appRepos.appId))
    .where(eq(appRepos.appId, appId)).limit(1);
  return row ?? null;
}

