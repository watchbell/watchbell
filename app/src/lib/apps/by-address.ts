import { blockedHostname } from "@/lib/net/public-host";

// "https://Host/path?x#y" -> "https://host". Same host rules as monitors (public hosts only), http or https, default port only.
export function normalizedOrigin(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.port !== "" || !url.hostname) return null;
  if (blockedHostname(url.hostname)) return null;
  return `${url.protocol}//${url.hostname.replace(/\.$/, "")}`;
}

export type DetectedLang = {
  lang: "php" | "go" | "python" | "java" | "rust" | "node" | null;
  framework: string | null;
  health: string;
  found: string;
};

export type Texts = { composerJson?: string; pomXml?: string; gradle?: string; pyLock?: string };

// The health path the First check tries (added as a 2nd monitor only if it answers 200); "/" when none is usual.
export function healthPath(lang: string | null, framework: string | null): string {
  if (lang === "php") return framework === "Laravel" ? "/up" : "/";
  if (lang === "java") return framework === "Spring" ? "/actuator/health" : "/";
  if (lang === "go" || lang === "python") return "/healthz";
  if (lang === "rust") return "/health";
  return "/";
}

const NAMES = ["composer.json", "composer.lock", "go.mod", "go.sum", "Cargo.toml", "Cargo.lock", "pyproject.toml", "requirements.txt", "Pipfile", "Pipfile.lock", "poetry.lock", "uv.lock", "pom.xml", "build.gradle", "build.gradle.kts", "package.json", "package-lock.json"];

// A repo can hold several manifests (a Laravel app with a Vite package.json): the backend language wins over Node.
export function detectLanguage(files: string[], texts: Texts): DetectedLang {
  const has = (...n: string[]) => n.some((x) => files.includes(x));
  const line = (group: string[], label: string) => {
    const read = group;
    return `${read.join(" + ")} → ${label}`;
  };
  const known = (re: RegExp) => NAMES.filter((n) => files.includes(n) && re.test(n));

  if (has("composer.json")) {
    const laravel = /"laravel\/framework"/.test(texts.composerJson ?? "");
    return { lang: "php", framework: laravel ? "Laravel" : null, health: healthPath("php", laravel ? "Laravel" : null), found: line(known(/^composer\./), laravel ? "PHP · Laravel" : "PHP") };
  }
  if (has("go.mod")) return { lang: "go", framework: null, health: healthPath("go", null), found: line(known(/^go\./), "Go") };
  if (has("Cargo.toml")) return { lang: "rust", framework: null, health: healthPath("rust", null), found: line(known(/^Cargo\./), "Rust") };
  if (has("pyproject.toml", "requirements.txt", "Pipfile")) {
    const t = (texts.pyLock ?? "").toLowerCase();
    const framework = /fastapi/.test(t) ? "FastAPI" : /django/.test(t) ? "Django" : null;
    const group = known(/^(pyproject\.toml|requirements\.txt|Pipfile(\.lock)?|poetry\.lock|uv\.lock)$/);
    return { lang: "python", framework, health: healthPath("python", framework), found: line(group, framework ? `Python · ${framework}` : "Python") };
  }
  if (has("pom.xml", "build.gradle", "build.gradle.kts")) {
    const spring = /spring-boot/.test(`${texts.pomXml ?? ""}\n${texts.gradle ?? ""}`);
    return { lang: "java", framework: spring ? "Spring" : null, health: healthPath("java", spring ? "Spring" : null), found: line(known(/^(pom\.xml|build\.gradle(\.kts)?)$/), spring ? "Java · Spring" : "Java") };
  }
  if (has("package.json")) return { lang: "node", framework: null, health: "/", found: line(known(/^package(-lock)?\.json$/), "Node") };
  return { lang: null, framework: null, health: "/", found: "No known manifest found" };
}

// Watchbell 1.9 (mockup "Applications" and the app page): the language of an app added by address, with its framework
// when known ("PHP · Laravel"), and the colour of the small dot before it. Null when the repository told no language.
export const LANGUAGES: Record<string, { name: string; color: string }> = {
  php: { name: "PHP", color: "#8b8fe0" },
  go: { name: "Go", color: "#5fc4e8" },
  python: { name: "Python", color: "#6fa8ff" },
  java: { name: "Java", color: "#f0b456" },
  rust: { name: "Rust", color: "#ff9a6a" },
  node: { name: "Node", color: "#7cc36a" },
};

export function languageLabel(lang: string | null, framework: string | null): string | null {
  const l = lang ? LANGUAGES[lang] : undefined;
  if (!l) return null;
  return framework ? `${l.name} · ${framework}` : l.name;
}
