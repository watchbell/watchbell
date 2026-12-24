import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { selfhostMigrationsFolder } from "@/db/pglite";
import * as schema from "@/db/schema";
import { accounts, appRepos, dependencyVulns, deployments, githubRepos, monitors, resources } from "@/db/schema";
import { RUNS_ON } from "@/lib/apps/runs-on";
import { MANUAL_LABEL } from "@/lib/data/manual-apps-db";
import { seedDemoDb } from "./index";

const NOW = new Date("2026-10-19T05:03:27.000Z");
const SEED = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";

let client: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;

beforeAll(async () => {
  client = await PGlite.create();
  db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: selfhostMigrationsFolder() });
  await seedDemoDb(db, SEED, NOW, "visitor@example.com", { foreignKeyChecks: true });
}, 120_000);

afterAll(async () => {
  await client.close().catch(() => undefined);
});

async function manualApps() {
  const [acc] = await db.select().from(accounts).where(eq(accounts.provider, "manual"));
  const apps = acc ? await db.select().from(resources).where(and(eq(resources.accountId, acc.id), eq(resources.kind, "app"))) : [];
  return { acc, apps };
}

describe("demo seed: apps added by address (Watchbell 1.9)", () => {
  it("has the built-in account and three apps: PHP, Go and Java", async () => {
    const { acc, apps } = await manualApps();
    expect(acc).toMatchObject({ provider: "manual", label: MANUAL_LABEL, status: "ok" });
    expect(apps.every((a) => a.monitored && a.goneAt === null)).toBe(true);
    const by = Object.fromEntries(apps.map((a) => [(a.meta as Record<string, unknown>).language as string, a.meta as Record<string, unknown>]));
    expect(Object.keys(by).sort()).toEqual(["go", "java", "php"]);
    expect(by.php).toMatchObject({ framework: "Laravel", host: "VPS (own server)", rootDir: null, deployWorkflow: ".github/workflows/deploy.yml" });
    // Every seeded host is one Runs on offers, so the demo's Edit saves.
    for (const m of Object.values(by)) expect(RUNS_ON).toContain(m.host);
    expect(by.go).toMatchObject({ host: "Render" });
    expect(by.java).toMatchObject({ framework: "Spring", host: "Oracle VM + Coolify" });
    for (const m of Object.values(by)) expect(m.url).toMatch(/^https:\/\/[a-z0-9-]+\.example$/);
  });

  it("gives each a / monitor and links each to a demo repository as a manual link", async () => {
    const { apps } = await manualApps();
    const mons = await db.select().from(monitors);
    const links = await db.select().from(appRepos);
    expect(apps).toHaveLength(3);
    for (const a of apps) {
      expect(mons.filter((m) => m.resourceId === a.id).some((m) => new URL(m.url).pathname === "/")).toBe(true);
      const link = links.find((l) => l.appId === a.id);
      expect(link?.source).toBe("manual");
      const [repo] = await db.select().from(githubRepos).where(eq(githubRepos.id, link!.repoId));
      expect(repo.fullName).toMatch(/^example-org\//);
    }
  });

  it("has one Packagist advisory, on the PHP app's composer.lock", async () => {
    const vulns = await db.select().from(dependencyVulns);
    expect(vulns).toHaveLength(1);
    expect(vulns[0]).toMatchObject({ ecosystem: "Packagist", file: "composer.lock", resolvedAt: null });
    const { apps } = await manualApps();
    const php = apps.find((a) => (a.meta as Record<string, unknown>).language === "php")!;
    const [link] = await db.select().from(appRepos).where(eq(appRepos.appId, php.id));
    expect(vulns[0].repoId).toBe(link.repoId);
  });

  it("has two GitHub Actions deployments per app: a current production one and a failed one", async () => {
    const { apps } = await manualApps();
    expect(apps).toHaveLength(3);
    for (const a of apps) {
      const own = await db.select().from(deployments).where(eq(deployments.resourceId, a.id));
      expect(own).toHaveLength(2);
      expect(own.every((d) => d.source === "github-actions" && /^gha:example-org\/[a-z0-9-]+:\d+$/.test(d.externalId))).toBe(true);
      const ready = own.filter((d) => d.state === "ready");
      expect(ready).toHaveLength(1);
      expect(ready[0]).toMatchObject({ target: "production", branch: "main", isCurrent: true });
      expect(own.filter((d) => d.state === "error")).toHaveLength(1);
      expect(own.filter((d) => d.isCurrent)).toHaveLength(1);
    }
  });
});
