// Shared reader for lockfiles made of [[package]] tables (poetry.lock, uv.lock, Cargo.lock). Only the top-level keys of
// each table are read; sub-tables ([package.dependencies], [[package.dependencies]]) end the current package. Values that
// aren't plain strings (inline tables, arrays) come back as their raw text so callers can look inside.

const MAX_JOIN = 200;

// Bracket balance of a value fragment, ignoring brackets inside quoted strings.
function depth(s: string): number {
  let d = 0;
  let q = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === "\\" && q === '"') i++;
      else if (c === q) q = "";
    } else if (c === '"' || c === "'") q = c;
    else if (c === "#") break;
    else if (c === "[" || c === "{") d++;
    else if (c === "]" || c === "}") d--;
  }
  return d;
}

export type TomlPackage = { name: string; version: string; extra: Record<string, string> };

const unquote = (s: string): string => {
  const t = s.trim();
  const m = /^"((?:[^"\\]|\\.)*)"/.exec(t) ?? /^'([^']*)'/.exec(t);
  return m ? m[1] : t.replace(/\s+#.*$/, "");
};

export function tomlPackages(text: string): TomlPackage[] {
  const out: TomlPackage[] = [];
  let cur: Record<string, string> | null = null;
  const flush = () => {
    if (cur && cur.name && cur.version) {
      const { name, version, ...extra } = cur;
      out.push({ name, version, extra });
    }
    cur = null;
  };
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      flush();
      if (/^\[\[package\]\]\s*(?:#.*)?$/.test(line)) cur = {};
      continue;
    }
    if (!cur) continue;
    const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    let raw = kv[2];
    // Multi-line arrays / inline tables: join until the brackets balance. Strings are single-line, so they never join.
    // Capped, and a table header always ends the join, so one odd value cannot swallow the rest of the file.
    if (!/^["']/.test(raw)) {
      let joined = 0;
      let open = depth(raw);
      while (open > 0 && joined < MAX_JOIN && i + 1 < lines.length && !/^\[\[?[A-Za-z0-9_.-]+\]\]?\s*(?:#.*)?$/.test(lines[i + 1].trim())) {
        const next = lines[++i].trim();
        raw += " " + next;
        open += depth(next);
        joined++;
      }
    }
    cur[kv[1]] = /^["']/.test(raw) ? unquote(raw) : raw.replace(/\s+#.*$/, "").trim();
  }
  flush();
  return out;
}
