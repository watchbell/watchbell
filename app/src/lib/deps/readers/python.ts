// Python lockfiles: poetry.lock, uv.lock, Pipfile.lock (exact pins) and requirements.txt (only `==` pins are exact).
import type { Dep } from "../lockfile";
import type { Read } from "./composer";
import { tomlPackages } from "./toml-packages";

// PEP 503 normalisation, which is also how OSV names PyPI packages.
export const pypiName = (n: string): string => n.toLowerCase().replace(/[-_.]+/g, "-");

export function parsePoetryLock(text: string): Read | null {
  const pkgs = tomlPackages(text);
  if (!pkgs.length) return null;
  const deps: Dep[] = pkgs.map((p) => ({
    name: pypiName(p.name),
    version: p.version,
    dev: p.extra.category === "dev" || (!!p.extra.groups && !/["']main["']/.test(p.extra.groups)),
    ecosystem: "PyPI",
  }));
  return { deps, skipped: 0 };
}

export function parseUvLock(text: string): Read | null {
  const pkgs = tomlPackages(text);
  if (!pkgs.length) return null;
  const deps: Dep[] = [];
  let skipped = 0;
  for (const p of pkgs) {
    // The project itself and path/git sources have no registry release to match.
    if (p.extra.source && !/registry/.test(p.extra.source)) { skipped++; continue; }
    deps.push({ name: pypiName(p.name), version: p.version, dev: false, ecosystem: "PyPI" });
  }
  return { deps, skipped };
}

export function parsePipfileLock(text: string): Read | null {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return null; }
  if (typeof j !== "object" || j === null) return null;
  const o = j as Record<string, unknown>;
  if (typeof o.default !== "object" && typeof o.develop !== "object") return null;
  const deps: Dep[] = [];
  let skipped = 0;
  for (const [key, dev] of [["default", false], ["develop", true]] as const) {
    const group = o[key];
    if (typeof group !== "object" || group === null) continue;
    for (const [name, v] of Object.entries(group)) {
      const ver = typeof (v as { version?: unknown })?.version === "string" ? (v as { version: string }).version : "";
      const m = /^==\s*(\S+)$/.exec(ver);
      if (m) deps.push({ name: pypiName(name), version: m[1], dev, ecosystem: "PyPI" });
      else skipped++;
    }
  }
  return { deps, skipped };
}

// Logical requirement lines: comments gone, backslash continuations joined, options (-r, --index-url ...) dropped.
function requirementLines(text: string): string[] {
  const out: string[] = [];
  let acc = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, "");
    const cont = /\\\s*$/.test(line);
    acc += line.replace(/\\\s*$/, " ");
    if (cont) continue;
    const t = acc.trim();
    acc = "";
    if (t && !t.startsWith("-")) out.push(t);
  }
  if (acc.trim() && !acc.trim().startsWith("-")) out.push(acc.trim());
  return out;
}

export function parseRequirements(text: string): Read {
  const deps: Dep[] = [];
  let skipped = 0;
  for (const l of requirementLines(text)) {
    const spec = l.split(";")[0].split(/\s--/)[0].trim();
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*==\s*([A-Za-z0-9.!+_-]+)$/.exec(spec);
    if (m) deps.push({ name: pypiName(m[1]), version: m[2], dev: false, ecosystem: "PyPI" });
    else if (/^[A-Za-z0-9]/.test(spec) && !/^[a-z]+:\/\//i.test(spec)) skipped++;
  }
  return { deps, skipped };
}
