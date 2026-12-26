import { createHash } from "node:crypto";
import type { DepSeverity } from "@/db/schema";
import { compareVersions } from "@/lib/security/semver";
import { FIX_MAX_NAMES } from "./actions-lockfile";
import { BRANCH_PREFIX } from "./bump";
import { isPackageName, isVersion } from "./lockfile";

// Watchbell 1.8.8 (docs/superpowers/specs/2026-12-04-watchbell-transitive-dependency-fixes-design.md): a lockfile-only
// PR for the advisories of packages that aren't in package.json. GitHub Actions runs `npm update <names>` in the owner's
// actions repository; Watchbell reads the lockfile it pushed and says what it really fixed. Pure.

export type TransitiveVuln = {
  package: string; installedVersion: string; fixedVersion: string | null; vulnId: string; severity: DepSeverity; dev: boolean; direct: boolean;
};

export const TRANSITIVE_MAX = FIX_MAX_NAMES;

// The names to update: transitive advisories with a fixed version, valid npm names, once each, sorted, at most 50.
// 15 Dec 2026: only a fix on the installed version's release line counts (`npm update` keeps every parent's range, so
// minimatch 10.2.3 → 11.0.8 never comes from a lockfile-only PR); `majorOnly` names the packages left out for that.
// 15 Dec 2026 (later): `pinned` are the names the package.json pins with "overrides" (read at scan time); npm keeps an
// override, so those are said (`pinned`), never offered, whatever line their fix is on.
// 1.9.1 (owner 26 Dec, parse5 7.3.0 → 8.1.1): a package whose fix is only on another line goes out together with its
// recorded parents (`parents`, from the lockfile at scan time), since a newer parent inside its own range may take the
// fixed major (hast-util-raw 9.2.2 needs parse5 ^8). The package stays in the names so settle compares its copies;
// parents pinned by overrides and invalid names are dropped. With no parent left it stays in `majorOnly`.
export type ViaParents = { package: string; parents: string[] };
// Final review #2: names go out in groups (a package, or a package with its parents) that never split under the 50-name
// cap; a group that doesn't fit waits whole and counts in `more`. `packages` counts the vulnerable packages sent.
export function transitiveTargets(vulns: TransitiveVuln[], pinned: readonly string[] = [], parents: Readonly<Record<string, readonly string[]>> = {}): {
  names: string[]; more: number; majorOnly: string[]; pinned: string[]; viaParents: ViaParents[]; packages: number;
} {
  const candidates = vulns.filter((v) => !v.direct && v.fixedVersion && isPackageName(v.package));
  const free = candidates.filter((v) => !pinned.includes(v.package));
  const same = [...new Set(free.filter((v) => sameLine(v.installedVersion, v.fixedVersion!)).map((v) => v.package))];
  const viaParents: ViaParents[] = [];
  const majorOnly: string[] = [];
  for (const pkg of [...new Set(free.map((v) => v.package))].filter((n) => !same.includes(n)).sort()) {
    const ps = [...new Set((parents[pkg] ?? []).filter((p) => isPackageName(p) && !pinned.includes(p) && p !== pkg))].sort();
    if (ps.length) viaParents.push({ package: pkg, parents: ps });
    else majorOnly.push(pkg);
  }
  const groups = [...same.sort().map((p) => ({ pkg: p, names: [p], via: null as ViaParents | null })), ...viaParents.map((x) => ({ pkg: x.package, names: [x.package, ...x.parents], via: x }))];
  const chosen = new Set<string>();
  const sentVia: ViaParents[] = [];
  let packages = 0;
  let more = 0;
  for (const g of groups) {
    const extra = g.names.filter((n) => !chosen.has(n));
    if (chosen.size + extra.length > TRANSITIVE_MAX) { more++; continue; }
    extra.forEach((n) => chosen.add(n));
    packages++;
    if (g.via) sentVia.push(g.via);
  }
  const held = [...new Set(candidates.map((v) => v.package))].filter((n) => pinned.includes(n)).sort();
  return { names: [...chosen].sort(), more, majorOnly, pinned: held, viaParents: sentVia, packages };
}

// The setting the scan writes: { [repoId]: the names its package.json pins with "overrides" }.
export const OVERRIDE_PINS_KEY = "deps.overridePins";
// 1.9.1: the setting the scan writes: { [repoId]: { [package]: the lockfile packages that depend on it } }.
export const TRANSITIVE_PARENTS_KEY = "deps.transitiveParents";
// The setting settle writes: { [appId]: the last transitive fix's outcome } (1.9.1: with `open`, the packages it left open).
export const TRANSITIVE_OUTCOME_KEY = "deps.transitiveOutcome";

// 15 Dec 2026: which of `names` the package.json pins with "overrides" (npm keeps an override, so a lockfile update
// can't move that package). Keys may be "name" or "name@range", at the top level or nested under a parent; "." is the
// parent's own version. Unreadable JSON pins nothing.
export function pinnedByOverrides(manifestText: string, names: readonly string[]): string[] {
  return overrideNames(manifestText).filter((n) => names.includes(n));
}

// Every name the package.json pins with "overrides", sorted.
export function overrideNames(manifestText: string): string[] {
  let j: unknown;
  try {
    j = JSON.parse(manifestText);
  } catch {
    return [];
  }
  const found = new Set<string>();
  const walk = (o: unknown) => {
    if (typeof o !== "object" || o === null || Array.isArray(o)) return;
    for (const [k, val] of Object.entries(o)) {
      if (k !== ".") {
        const at = k.indexOf("@", 1);
        found.add(at > 0 ? k.slice(0, at) : k);
      }
      walk(val);
    }
  };
  if (typeof j === "object" && j !== null) walk((j as Record<string, unknown>).overrides);
  return [...found].sort();
}

// The base sha is part of the name, so a branch left behind never blocks a later request on a newer base.
export function transitiveBranch(dir: string | null, baseSha: string, names: string[]): string {
  const hash = createHash("sha256").update(`transitive|${dir ?? ""}|${baseSha}|${names.join(",")}`).digest("hex");
  return `${BRANCH_PREFIX}${hash.slice(0, 8)}`;
}

// The shape auto-policy.ts reads (TITLE_DIR, prPackages): "update <n> vulnerable packages[ in <dir>] (…)".
export const transitiveTitle = (n: number, dir: string | null): string =>
  `Watchbell: update ${n} vulnerable packages${dir ? ` in ${dir}` : ""} (transitive)`;

export const isTransitivePr = (title: string): boolean => title.endsWith(" (transitive)");

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function npmLockVersion(text: string): number | null {
  const j = parse(text);
  return isObj(j) && Number.isInteger(j.lockfileVersion) ? (j.lockfileVersion as number) : null;
}

const NAME_AT_END = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)$/;
const byVersionDesc = (a: string, b: string) => compareVersions(b, a) || (a < b ? -1 : a > b ? 1 : 0);

// Every installed version of each name in a version 2 or 3 lockfile, nested copies included, newest first.
export function copiesOf(text: string, names: ReadonlySet<string>): Map<string, string[]> {
  const j = parse(text);
  const out = new Map<string, string[]>();
  if (!isObj(j) || !isObj(j.packages)) return out;
  for (const [path, entry] of Object.entries(j.packages)) {
    if (!path || !isObj(entry) || entry.link === true || typeof entry.version !== "string" || !isVersion(entry.version)) continue;
    const name = NAME_AT_END.exec(path)?.[1];
    if (!name || !names.has(name)) continue;
    const list = out.get(name) ?? [];
    if (!list.includes(entry.version)) list.push(entry.version);
    out.set(name, list);
  }
  for (const list of out.values()) list.sort(byVersionDesc);
  return out;
}

export type TransitiveOutcome = {
  fixed: { package: string; before: string[]; after: string[]; vulnIds: string[]; dev: boolean }[];
  open: { package: string; vulnIds: string[]; why: "parent" | "partly" }[];
};

// The release line a version belongs to: its major, and for 0.x also its minor (npm treats 0.y as breaking).
// Final review C1: no ordering condition (auto-policy's sameMajor also wants to >= from, so a copy that moved up but
// stayed below the fix was ignored and its advisory looked fixed).
const LINE = /^(\d+)\.(\d+)\./;
function sameLine(a: string, b: string): boolean {
  const x = LINE.exec(a);
  const y = LINE.exec(b);
  if (!x || !y || x[1] !== y[1]) return false;
  return x[1] !== "0" || x[2] === y[2];
}

// An advisory is fixed when no copy of its package on the vulnerable version's line is still below the fix (Review
// Focus 1: minimatch 3.x and 11.x are separate advisories). A package with some advisories fixed and some not is in
// both lists (final review I1: the PR still opens for what it fixed); "parent" when none of its advisories was fixed.
export function transitiveOutcome(vulns: TransitiveVuln[], before: Map<string, string[]>, after: Map<string, string[]>): TransitiveOutcome {
  const out: TransitiveOutcome = { fixed: [], open: [] };
  const byPkg = new Map<string, TransitiveVuln[]>();
  for (const v of vulns) {
    if (v.direct || !v.fixedVersion) continue;
    byPkg.set(v.package, [...(byPkg.get(v.package) ?? []), v]);
  }
  for (const [pkg, rows] of byPkg) {
    const now = after.get(pkg) ?? [];
    const isFixed = (r: TransitiveVuln) => !now.some((c) => sameLine(c, r.installedVersion) && compareVersions(c, r.fixedVersion!) < 0);
    const done = rows.filter(isFixed);
    const open = rows.filter((r) => !isFixed(r));
    if (done.length) out.fixed.push({ package: pkg, before: before.get(pkg) ?? [], after: now, vulnIds: done.map((r) => r.vulnId), dev: done.every((r) => r.dev) });
    if (open.length) out.open.push({ package: pkg, vulnIds: open.map((r) => r.vulnId), why: done.length ? "partly" : "parent" });
  }
  return out;
}

export function transitivePrBody(o: TransitiveOutcome, dir: string | null): string {
  const where = dir ? ` in \`${dir}\`` : "";
  const lines = [`Watchbell updated transitive packages${where} to clear their security advisories.`, "", "### Fixed", ""];
  for (const f of o.fixed) lines.push(`- ${f.package} ${f.before.join(", ")} → ${f.after.join(", ")} · ${f.vulnIds.join(", ")}${f.dev ? " · dev only" : ""}`);
  if (o.open.length) {
    lines.push("", "### Still open", "");
    for (const p of o.open) {
      lines.push(`- ${p.package} · ${p.vulnIds.join(", ")} · ${p.why === "parent" ? "needs its parent updated" : "partly fixed: some copies are still below the fix"}`);
    }
  }
  lines.push("", "Lockfile only: package.json is unchanged. Watchbell watched checks, the preview and the smoke test; merge it yourself when they pass.");
  return lines.join("\n");
}
