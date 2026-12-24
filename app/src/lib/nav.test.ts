import { describe, expect, it } from "vitest";
import type { ExtensionNavGroup } from "./extensions";
import { activeKey, canSee, findNav, groupOf, NAV, sectionOf, visibleNav } from "./nav";
import { SECTION_IDS, sectionsOn } from "./sections";

const keys = (role: "owner" | "operator" | "viewer") => visibleNav(role).flatMap((g) => g.items.map((i) => i.key));
const groupKeys = (role: "owner" | "operator" | "viewer" = "owner") => Object.fromEntries(visibleNav(role).map((g) => [g.group, g.items.map((i) => i.key)]));

describe("nav", () => {
  it("groups the pages into sections, in section order", () => {
    expect(visibleNav("owner").map((g) => g.group)).toEqual(["Home", "Hosting", "Database", "DevOps", "Manage"]);
    expect(NAV.map((g) => g.section)).toEqual([...SECTION_IDS]);
  });

  // Spec §5: where today's pages go. Every page is listed once.
  it("puts today's pages where spec §5 says", () => {
    expect(groupKeys()).toEqual({
      Home: ["overview", "topology", "events", "status"],
      Hosting: ["apps", "add", "deployments", "deploy", "domains", "dns", "uptime", "logs"],
      Database: ["supabase", "neon", "firebase", "turso", "upstash", "d1", "sql", "catalog"],
      DevOps: ["repos", "dependencies"],
      Manage: ["alerts", "status-page", "reports", "connections", "settings", "sections", "backups"],
    });
    const all = NAV.flatMap((g) => g.items.map((i) => i.key));
    expect(new Set(all).size).toBe(all.length);
  });

  // Owner 12 Nov: sub-headings in Hosting, Database and DevOps (same URLs, only the menu grouping).
  it("groups each section's items under sub-headings", () => {
    const subs = (group: string) => NAV.find((g) => g.group === group)!.items.map((i) => `${i.sub}:${i.key}`);
    expect(subs("Hosting")).toEqual(["Apps:apps", "Apps:add", "Apps:deployments", "Apps:deploy", "Network:domains", "Network:dns", "Watch:uptime", "Watch:logs"]);
    expect(subs("Database")).toEqual(["Providers:supabase", "Providers:neon", "Providers:firebase", "Providers:turso", "Providers:upstash", "Providers:d1", "Tools:sql", "Tools:catalog"]);
    expect(subs("DevOps")).toEqual(["Code:repos", "Code:dependencies", "Servers:containers", "Security:os"]);
  });

  // Watchbell 1.9 (spec §2): Add an app, right after Applications, NEW since 1.9, not for viewers.
  it("lists Add an app after Applications, tagged new in 1.9", () => {
    const item = NAV.flatMap((g) => g.items).find((i) => i.key === "add");
    expect(item).toEqual({ key: "add", label: "Add an app", href: "/apps/add", icon: "plus", stage: 16, hideForViewer: true, sub: "Apps", since: "1.9", tag: "new" });
    expect(findNav("/apps/add")?.key).toBe("add");
    expect(findNav("/apps/123e4567-e89b-42d3-a456-426614174000")?.key).toBe("apps");
    expect(keys("operator")).toContain("add");
    expect(keys("viewer")).not.toContain("add");
  });

  it("keeps every existing URL", () => {
    const hrefs = NAV.flatMap((g) => g.items.map((i) => i.href));
    for (const href of ["/overview", "/topology", "/events", "/apps", "/deployments", "/repos", "/domains", "/dns", "/supabase", "/neon", "/firebase", "/turso",
      "/upstash", "/d1", "/sql", "/catalog", "/uptime", "/alerts", "/logs", "/status", "/connections", "/backups", "/settings"]) expect(hrefs).toContain(href);
  });

  it("puts the GitHub pages under DevOps › Code and Containers under Servers", () => {
    expect(NAV.find((g) => g.section === "devops")?.items.map((i) => [i.key, i.sub])).toEqual([["repos", "Code"], ["dependencies", "Code"], ["containers", "Servers"], ["os", "Security"]]);
    expect(groupOf("repos")).toBe("DevOps");
    expect(sectionOf("uptime")).toBe("hosting");
    expect(sectionOf("alerts")).toBe("manage");
  });

  it("hides the owner's pages from operators, and keeps them owner only", () => {
    for (const k of ["connections", "settings", "sections", "backups", "status-page", "sql"]) {
      expect(keys("operator")).not.toContain(k);
      expect(keys("viewer")).not.toContain(k);
      expect(keys("owner")).toContain(k);
    }
    const sections = NAV.flatMap((g) => g.items).find((i) => i.key === "sections")!;
    expect(canSee(sections, "operator")).toBe(false);
    expect(keys("operator")).toContain("logs");
    expect(keys("operator")).toContain("alerts");
    expect(groupKeys("operator").Manage).toEqual(["alerts", "reports"]);
    // Watchbell 1.7: Reports for every role (viewers download, operators edit content, owners change who gets it).
    expect(keys("viewer")).toContain("reports");
  });

  it("also hides logs from viewers", () => {
    expect(keys("viewer")).not.toContain("logs");
  });

  it("shows only the sections that are on", () => {
    expect(visibleNav("owner", undefined, ["home", "manage"]).map((g) => g.group)).toEqual(["Home", "Manage"]);
    expect(visibleNav("owner", undefined, new Set(["home", "hosting", "manage"] as const)).map((g) => g.group)).toEqual(["Home", "Hosting", "Manage"]);
  });

  it("matches nested paths to their page", () => {
    expect(findNav("/apps/orbit-blog")?.key).toBe("apps");
    expect(activeKey("/settings")).toBe("settings");
    expect(activeKey("/manage/sections")).toBe("sections");
    expect(findNav("/manage")).toBeNull();
    expect(findNav("/nope")).toBeNull();
    expect(findNav("/applications")).toBeNull();
  });

  // Review A1, minor 8: the Status page item (a Settings tab) is highlighted on its tab.
  it("highlights Status page on its Settings tab, and Settings otherwise", () => {
    expect(activeKey("/settings", undefined, "tab=status-page")).toBe("status-page");
    expect(activeKey("/settings", undefined, new URLSearchParams("?tab=status-page"))).toBe("status-page");
    expect(activeKey("/settings?tab=status-page")).toBe("status-page");
    expect(activeKey("/settings", undefined, "tab=users")).toBe("settings");
    expect(activeKey("/settings")).toBe("settings");
    expect(activeKey("/settings/other", undefined, "tab=status-page")).toBe("settings");
  });

  // Review A1, Important 1: a fresh install (nothing connected) reaches Uptime from the menu.
  it("lists Uptime on a fresh install", () => {
    const fresh = visibleNav("owner", undefined, sectionsOn([], []));
    expect(fresh.map((g) => g.group)).toEqual(["Home", "Hosting", "Manage"]);
    expect(fresh.flatMap((g) => g.items.map((i) => i.key))).toContain("uptime");
    expect(visibleNav("operator", undefined, sectionsOn([], [])).flatMap((g) => g.items.map((i) => i.key))).toContain("uptime");
  });

  describe("extension groups (5c)", () => {
    const ext: { nav: ExtensionNavGroup[] } = { nav: [
      { section: "manage", after: "settings", items: [
        { key: "ai", label: "AI Gateway", href: "/ai", icon: "route", stage: 5, ownerOnly: true },
        { key: "api-docs", label: "API explorer", href: "/api-docs", icon: "api", stage: 5, ownerOnly: true },
      ] },
      { section: "manage", after: "alerts", items: [{ key: "auto-actions", label: "Auto-actions", href: "/auto-actions", icon: "bolt", stage: 9, ownerOnly: true }] },
    ] };

    it("puts the registry's pages into their section after their anchor, for owners only", () => {
      expect(visibleNav("owner", ext).find((g) => g.section === "manage")?.items.map((i) => i.key))
        .toEqual(["alerts", "auto-actions", "status-page", "reports", "connections", "settings", "ai", "api-docs", "sections", "backups"]);
      for (const role of ["operator", "viewer"] as const) {
        const k = visibleNav(role, ext).flatMap((g) => g.items.map((i) => i.key));
        expect(k).not.toContain("ai");
        expect(k).not.toContain("auto-actions");
      }
      // The core list is never changed in place.
      expect(NAV.find((g) => g.section === "manage")?.items.map((i) => i.key)).not.toContain("ai");
    });

    it("finds extension pages and their section", () => {
      expect(findNav("/ai/keys", ext)?.label).toBe("AI Gateway");
      expect(findNav("/ai", ext)?.key).toBe("ai");
      expect(findNav("/api-docs/status", ext)?.label).toBe("API explorer");
      expect(activeKey("/ai/quota", ext)).toBe("ai");
      expect(groupOf("api-docs", ext)).toBe("Manage");
    });

    it("has no extension page without a registry", () => {
      expect(keys("owner")).not.toContain("ai");
      expect(findNav("/ai/keys")).toBeNull();
    });

    it("appends items whose anchor is missing at the end of their section", () => {
      const lost = { nav: [{ ...ext.nav[0], after: "nope" }] };
      expect(visibleNav("owner", lost).find((g) => g.section === "manage")?.items.slice(-2).map((i) => i.key)).toEqual(["ai", "api-docs"]);
    });
  });
});

// Watchbell 1.5: DevOps › Containers is part of the self-hosted edition only (and the demo, which shows made-up ones).
describe("selfhost-only pages", () => {
  const keys = (selfhost?: boolean) => visibleNav("owner", undefined, undefined, { selfhost }).flatMap((g) => g.items.map((i) => i.key));
  it("shows Containers only when the console says it's self-hosted", () => {
    expect(keys()).not.toContain("containers");
    expect(keys(false)).not.toContain("containers");
    expect(keys(true)).toContain("containers");
  });
  it("shows Containers to operators but not viewers", () => {
    const of = (role: "operator" | "viewer") => visibleNav(role, undefined, undefined, { selfhost: true }).flatMap((g) => g.items.map((i) => i.key));
    expect(of("operator")).toContain("containers");
    expect(of("viewer")).not.toContain("containers");
  });
});
