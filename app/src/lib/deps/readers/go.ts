// go.mod: `require` (single line or block). Local `replace` targets (./ ../ /) drop the module; a replace to another
// module swaps it. Pseudo-versions are kept as written.
import type { Dep } from "../lockfile";
import type { Read } from "./composer";

const stripComment = (l: string) => l.replace(/\/\/.*$/, "").trim();

export function parseGoMod(text: string): Read | null {
  const lines = text.split(/\r?\n/);
  if (!lines.some((l) => /^\s*module\s+\S/.test(l))) return null;
  const reqs: { name: string; version: string }[] = [];
  const dropped = new Set<string>();
  const swapped = new Map<string, { name: string; version: string }>();
  let block: "require" | "replace" | null = null;
  const handleReplace = (body: string) => {
    const [from, to] = body.split("=>").map((s) => s.trim());
    if (!from || !to) return;
    const fromName = from.split(/\s+/)[0];
    const t = to.split(/\s+/);
    if (/^(?:\.{1,2}\/|\/|\.\.?$)/.test(t[0]) || /^[A-Za-z]:[\\/]/.test(t[0])) dropped.add(fromName);
    else if (t[1]) swapped.set(fromName, { name: t[0], version: t[1] });
  };
  for (const raw of lines) {
    const l = stripComment(raw);
    if (!l) continue;
    if (block) {
      if (l === ")") { block = null; continue; }
      if (block === "require") {
        const m = /^(\S+)\s+(\S+)$/.exec(l);
        if (m) reqs.push({ name: m[1], version: m[2] });
      } else handleReplace(l);
      continue;
    }
    const open = /^(require|replace)\s*\($/.exec(l);
    if (open) { block = open[1] as "require" | "replace"; continue; }
    const one = /^require\s+(\S+)\s+(\S+)$/.exec(l);
    if (one) { reqs.push({ name: one[1], version: one[2] }); continue; }
    const rep = /^replace\s+(.+)$/.exec(l);
    if (rep) handleReplace(rep[1]);
  }
  const deps: Dep[] = [];
  for (const r of reqs) {
    if (dropped.has(r.name)) continue;
    const s = swapped.get(r.name);
    deps.push({ name: s?.name ?? r.name, version: s?.version ?? r.version, dev: false, ecosystem: "Go" });
  }
  return { deps, skipped: 0 };
}
