import { describe, expect, it } from "vitest";
import { detectLanguage, healthPath, normalizedOrigin } from "./by-address";

describe("normalizedOrigin", () => {
  it("keeps scheme and lowercase host only", () => {
    expect(normalizedOrigin("https://Kasir.example.id/login?x=1#a")).toBe("https://kasir.example.id");
  });
  it("drops the default port", () => {
    expect(normalizedOrigin("https://kasir.example.id:443/")).toBe("https://kasir.example.id");
    expect(normalizedOrigin("http://kasir.example.id:80/")).toBe("http://kasir.example.id");
  });
  it("refuses other schemes, junk, odd ports, userinfo", () => {
    expect(normalizedOrigin("ftp://x")).toBeNull();
    expect(normalizedOrigin("not a url")).toBeNull();
    expect(normalizedOrigin("https://kasir.example.id:8443")).toBeNull();
    expect(normalizedOrigin("https://a:b@kasir.example.id")).toBeNull();
  });
  it("refuses private and loopback hosts like monitors do", () => {
    expect(normalizedOrigin("http://127.0.0.1")).toBeNull();
    expect(normalizedOrigin("https://localhost")).toBeNull();
    expect(normalizedOrigin("https://192.168.1.5")).toBeNull();
    expect(normalizedOrigin("https://10.0.0.1")).toBeNull();
  });
});

describe("detectLanguage", () => {
  it("Laravel", () => {
    const r = detectLanguage(["composer.json", "composer.lock"], { composerJson: '{"require":{"laravel/framework":"^11"}}' });
    expect(r).toMatchObject({ lang: "php", framework: "Laravel", health: "/up" });
    expect(r.found).toBe("composer.json + composer.lock → PHP · Laravel");
  });
  it("plain PHP", () => {
    expect(detectLanguage(["composer.json"], { composerJson: "{}" })).toMatchObject({ lang: "php", framework: null, health: "/" });
  });
  it("Go, Rust", () => {
    expect(detectLanguage(["go.mod"], {})).toMatchObject({ lang: "go", health: "/healthz" });
    expect(detectLanguage(["Cargo.toml"], {})).toMatchObject({ lang: "rust", health: "/health" });
  });
  it("Python frameworks", () => {
    expect(detectLanguage(["pyproject.toml", "poetry.lock"], { pyLock: 'name = "fastapi"' })).toMatchObject({ lang: "python", framework: "FastAPI", health: "/healthz" });
    expect(detectLanguage(["requirements.txt"], { pyLock: "Django==5.0" })).toMatchObject({ lang: "python", framework: "Django" });
    expect(detectLanguage(["Pipfile"], {})).toMatchObject({ lang: "python", framework: null, health: "/healthz" });
  });
  it("Java Spring", () => {
    expect(detectLanguage(["pom.xml"], { pomXml: "<artifactId>spring-boot-starter</artifactId>" })).toMatchObject({ lang: "java", framework: "Spring", health: "/actuator/health" });
    expect(detectLanguage(["build.gradle.kts"], { gradle: 'id("org.springframework.boot")\nspring-boot' })).toMatchObject({ lang: "java", framework: "Spring" });
    expect(detectLanguage(["build.gradle"], {})).toMatchObject({ lang: "java", framework: null, health: "/" });
  });
  it("Node, and backend wins over Node", () => {
    expect(detectLanguage(["package.json"], {})).toMatchObject({ lang: "node", health: "/" });
    expect(detectLanguage(["package.json", "composer.json"], { composerJson: '{"require":{"laravel/framework":"^11"}}' }).lang).toBe("php");
  });
  it("nothing", () => {
    expect(detectLanguage([], {})).toMatchObject({ lang: null, framework: null, health: "/" });
  });
});

it("found names only the files that exist", () => {
  expect(detectLanguage(["go.mod"], {}).found).toBe("go.mod → Go");
});

it("a trailing dot names the same site", () => {
  expect(normalizedOrigin("https://kasir.example.id.")).toBe("https://kasir.example.id");
});

describe("healthPath (1.9, the First check's suggested health monitor)", () => {
  it("follows the language and framework, / when none is usual", () => {
    expect(healthPath("php", "Laravel")).toBe("/up");
    expect(healthPath("php", null)).toBe("/");
    expect(healthPath("java", "Spring")).toBe("/actuator/health");
    expect(healthPath("java", null)).toBe("/");
    expect(healthPath("go", null)).toBe("/healthz");
    expect(healthPath("python", "FastAPI")).toBe("/healthz");
    expect(healthPath("rust", null)).toBe("/health");
    expect(healthPath("node", null)).toBe("/");
    expect(healthPath(null, null)).toBe("/");
    expect(healthPath("cobol", null)).toBe("/");
  });
});
