// composer.lock: "packages" and "packages-dev". Branch versions ("dev-main") have no release to match: skipped.
import type { Dep } from "../lockfile";

export type Read = { deps: Dep[]; skipped: number };

export function parseComposerLock(text: string): Read | null {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return null; }
  if (typeof j !== "object" || j === null) return null;
  const o = j as Record<string, unknown>;
  if (!Array.isArray(o.packages) && !Array.isArray(o["packages-dev"])) return null;
  const deps: Dep[] = [];
  let skipped = 0;
  for (const [key, dev] of [["packages", false], ["packages-dev", true]] as const) {
    const list = o[key];
    if (!Array.isArray(list)) continue;
    for (const p of list) {
      const name = typeof p?.name === "string" ? p.name : null;
      if (!name) continue;
      const version = typeof p.version === "string" ? p.version.replace(/^v/, "") : "";
      if (/^\d/.test(version)) deps.push({ name, version, dev, ecosystem: "Packagist" });
      else skipped++;
    }
  }
  return { deps, skipped };
}
