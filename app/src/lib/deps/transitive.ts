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
export function transitiveTargets(vulns: TransitiveVuln[]): { names: string[]; more: number } {
  const all = [...new Set(vulns.filter((v) => !v.direct && v.fixedVersion && isPackageName(v.package)).map((v) => v.package))].sort();
  return { names: all.slice(0, TRANSITIVE_MAX), more: Math.max(0, all.length - TRANSITIVE_MAX) };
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
