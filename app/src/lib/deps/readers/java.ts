// Java: gradle.lockfile (exact, `group:artifact:version=configurations`) and pom.xml (declared versions only, so approximate).
import type { Dep } from "../lockfile";
import type { Read } from "./composer";

export function parseGradleLock(text: string): Read | null {
  const deps: Dep[] = [];
  let seen = false;
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || l.startsWith("#")) continue;
    const m = /^([^:=\s]+):([^:=\s]+):([^:=\s]+)=(.*)$/.exec(l);
    if (!m) continue;
    seen = true;
    const configs = m[4].split(",").map((c) => c.trim()).filter(Boolean);
    const dev = configs.length > 0 && configs.every((c) => /test/i.test(c));
    deps.push({ name: `${m[1]}:${m[2]}`, version: m[3], dev, ecosystem: "Maven" });
  }
  return seen || /gradle|^empty=/im.test(text) ? { deps, skipped: 0 } : null;
}

const tag = (xml: string, name: string): string | null => {
  const m = new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`).exec(xml);
  return m ? m[1] : null;
};

export function parsePom(text: string): Read | null {
  if (!/<project[\s>]/.test(text)) return null;
  const xml = text.replace(/<!--[\s\S]*?-->/g, "");
  const props = new Map<string, string>();
  const pb = /<properties>([\s\S]*?)<\/properties>/.exec(xml);
  if (pb) for (const m of pb[1].matchAll(/<([\w.-]+)>\s*([^<]*?)\s*<\/\1>/g)) props.set(m[1], m[2]);
  const projectVersion = tag(xml.replace(/<(parent|dependencies|dependencyManagement|build|profiles)>[\s\S]*?<\/\1>/g, ""), "version");
  if (projectVersion) props.set("project.version", projectVersion);
  const resolve = (v: string): string | null => {
    let out = v;
    for (let i = 0; i < 5 && /\$\{/.test(out); i++) out = out.replace(/\$\{([^}]+)\}/g, (_, k: string) => props.get(k) ?? "${" + k + "}");
    return /\$\{/.test(out) ? null : out;
  };
  const body = xml.replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g, "").replace(/<plugins>[\s\S]*?<\/plugins>/g, "");
  const deps: Dep[] = [];
  let skipped = 0;
  for (const m of body.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const g = tag(m[1], "groupId");
    const a = tag(m[1], "artifactId");
    if (!g || !a) continue;
    const raw = tag(m[1], "version");
    const v = raw ? resolve(raw) : null;
    if (!v || /[[\](),]/.test(v)) { skipped++; continue; }
    deps.push({ name: `${g}:${a}`, version: v, dev: tag(m[1], "scope") === "test", ecosystem: "Maven" });
  }
  return { deps, skipped };
}
