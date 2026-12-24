// Cargo.lock: registry crates only. A package without `source` is a workspace or path crate: skipped.
import type { Dep } from "../lockfile";
import type { Read } from "./composer";
import { tomlPackages } from "./toml-packages";

export function parseCargoLock(text: string): Read | null {
  const pkgs = tomlPackages(text);
  if (!pkgs.length) return null;
  const deps: Dep[] = [];
  let skipped = 0;
  for (const p of pkgs) {
    if (p.extra.source?.startsWith("registry+")) deps.push({ name: p.name, version: p.version, dev: false, ecosystem: "crates.io" });
    else skipped++;
  }
  return { deps, skipped };
}
