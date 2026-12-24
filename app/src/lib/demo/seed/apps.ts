import { accounts, appRepos, dependencyScans, dependencyVulns, deployments, githubRepos, resources, snapshots } from "@/db/schema";
import { pickFlags } from "@/lib/collector/deploy-sync";
import { appState } from "@/lib/collector/rules";
import { MANUAL_LABEL } from "@/lib/data/manual-apps-db";
import type { State } from "@/lib/status";
import { ago, DAY, HOUR, MINUTE, type SeedCtx } from "./context";
import { APP_NAMES, COMMIT_MESSAGES, demoHost, FAILED_COMMIT, FRAMEWORKS, PREVIEW_BRANCHES, REGIONS, REPO_ORG, TEAMS } from "./names";
import { demoUserId } from "./members";
import { rngFor, stableHex, stableId, stableToken } from "./rng";

// One Vercel account with 5-8 watched apps, as Sync and the collector's `vercel` task write them: the project rows with
// Sync's meta, and 30 days of deployments (the retention) with the current / previous production flags. Across all
// apps exactly one production build failed (the newest deploy of its app, a few hours ago) and one preview is building.

// `paths` is set for the apps added by address: the monitors they get (the Vercel apps draw theirs at random).
export type SeededApp = { id: string; index: number; name: string; externalId: string; host: string; createdAt: Date; paths?: string[] };
// `apps` are the Vercel ones every other module builds on; `manual` are the apps added by address (Watchbell 1.9), which
// only the uptime history and the app snapshots add on top of.
export type SeededApps = { accountId: string; team: { id: string; name: string; slug: string }; apps: SeededApp[]; manual: SeededApp[] };

type DeploymentRow = typeof deployments.$inferInsert;

export async function seedApps(ctx: SeedCtx): Promise<SeededApps> {
  const { db, seed, now } = ctx;
  const rng = rngFor(seed, "apps");
  const t = rng.pick(TEAMS);
  const team = { id: `team_${stableToken(24, seed, "team")}`, name: t.name, slug: t.slug };
  const accountId = stableId(seed, "account", "vercel");
  const connected = ago(now, rng.int(120, 300) * DAY);
  const synced = ago(now, rng.int(3, 50) * MINUTE);
  await db.insert(accounts).values({
    id: accountId, provider: "vercel", label: team.name,
    // Not a credential: nothing in the demo calls Vercel, so there is nothing to decrypt.
    credentialCiphertext: "demo", credentialIv: "demo", credentialKind: "Access token",
    status: "ok", lastTestAt: synced, lastSyncAt: synced, createdAt: connected, updatedAt: synced,
  });

  const names = rng.shuffle(APP_NAMES).slice(0, rng.int(5, 8)).sort();
  const apps: SeededApp[] = names.map((name, index) => ({
    id: stableId(seed, "app", name), index, name, externalId: `prj_${stableToken(28, seed, "project", name)}`,
    host: demoHost(name), createdAt: ago(now, rng.int(95, 400) * DAY - rng.int(0, 23) * HOUR),
  }));
  await db.insert(resources).values(apps.map((a) => ({
    id: a.id, accountId, kind: "app" as const, externalId: a.externalId, name: a.name, monitored: true,
    firstSeenAt: a.createdAt, lastSeenAt: synced, createdAt: a.createdAt, updatedAt: synced,
    meta: {
      teamId: team.id, teamSlug: team.slug, teamName: team.name, framework: rng.pick(FRAMEWORKS), productionBranch: "main",
      createdAt: a.createdAt.toISOString(), repo: `${REPO_ORG}/${a.name}`, repoType: "github", functionRegions: [rng.pick(REGIONS)],
    },
  })));

  await db.insert(deployments).values(deploymentRows(ctx, apps));
  return { accountId, team, apps, manual: await seedManualApps(ctx) };
}

// Watchbell 1.9: the built-in account and three apps added by address, one per language the app now reads. Each has its
// demo repository (linked 'manual'), two GitHub Actions deploys (the newest ready one on main is the production one,
// the other failed on a branch) and, for the PHP app, one Packagist advisory (low: a moderate or worse one would fire
// VulnerableDependency, an alert the seeded set would have to carry too). Their monitors and history come from
// seedUptime (SeededApp.paths). Nothing here is fetched: outbound calls stay blocked in the demo.
const BY_ADDRESS = [
  { name: "ledger-laravel", language: "php", framework: "Laravel", host: "VPS (own server)", paths: ["/", "/up"], lockfile: "composer.lock", failedBranch: "fix/queue-retry" },
  { name: "relay-go", language: "go", framework: null, host: "Render", paths: ["/"], lockfile: "go.sum", failedBranch: "feat/webhook-retries" },
  { name: "billing-spring", language: "java", framework: "Spring", host: "Oracle VM + Coolify", paths: ["/", "/actuator/health"], lockfile: "pom.xml", failedBranch: "chore/bump-jdk" },
] as const;

async function seedManualApps(ctx: SeedCtx): Promise<SeededApp[]> {
  const { db, seed, now } = ctx;
  const rng = rngFor(seed, "manual-apps");
  const manualId = stableId(seed, "account", "manual");
  const githubId = stableId(seed, "account", "github");
  const added = ago(now, rng.int(30, 70) * DAY);
  const synced = ago(now, rng.int(3, 50) * MINUTE);
  await db.insert(accounts).values([
    { id: manualId, provider: "manual", label: MANUAL_LABEL, credentialCiphertext: "demo", credentialIv: "demo", credentialKind: "none", status: "ok", createdAt: added, updatedAt: added },
    { id: githubId, provider: "github", label: REPO_ORG, credentialCiphertext: "demo", credentialIv: "demo", credentialKind: "Access token",
      status: "ok", lastTestAt: synced, lastSyncAt: synced, createdAt: added, updatedAt: synced },
  ]);

  const apps: SeededApp[] = BY_ADDRESS.map((spec, index) => ({
    id: stableId(seed, "app", spec.name), index, name: spec.name, externalId: stableId(seed, "manual-app", spec.name), host: demoHost(spec.name),
    createdAt: ago(now, rng.int(14, 28) * DAY + rng.int(0, 23) * HOUR), paths: [...spec.paths],
  }));
  await db.insert(resources).values(apps.map((a, i) => ({
    id: a.id, accountId: manualId, kind: "app" as const, externalId: a.externalId, name: a.name, monitored: true,
    firstSeenAt: a.createdAt, lastSeenAt: synced, createdAt: a.createdAt, updatedAt: a.createdAt,
    meta: {
      url: `https://${a.host}`, host: BY_ADDRESS[i].host, language: BY_ADDRESS[i].language, framework: BY_ADDRESS[i].framework,
      rootDir: null, addedBy: demoUserId(seed), deployWorkflow: ".github/workflows/deploy.yml",
    },
  })));

  const repos = apps.map((a) => ({
    id: stableId(seed, "repo", a.name), fullName: `${REPO_ORG}/${a.name}`,
  }));
  await db.insert(githubRepos).values(repos.map((r, i) => ({
    id: r.id, accountId: githubId, externalId: String(710_000_000 + rng.int(1000, 99_999)), owner: REPO_ORG, name: apps[i].name, fullName: r.fullName,
    defaultBranch: "main", private: true, htmlUrl: `https://${demoHost("github")}/${r.fullName}`,
    pushedAt: ago(now, rng.int(2, 20) * HOUR), firstSeenAt: added, lastSeenAt: synced, createdAt: added, updatedAt: synced,
  })));
  await db.insert(appRepos).values(apps.map((a, i) => ({ appId: a.id, repoId: repos[i].id, source: "manual" as const, linkedBy: demoUserId(seed), createdAt: a.createdAt, updatedAt: a.createdAt })));

  await db.insert(dependencyScans).values(apps.map((a, i) => ({
    repoId: repos[i].id, lockfilePath: BY_ADDRESS[i].lockfile, packageCount: rng.int(40, 180), scannedAt: ago(now, rng.int(1, 20) * HOUR), queriedAt: ago(now, rng.int(1, 20) * HOUR),
    createdAt: a.createdAt, updatedAt: synced,
  })));
  await db.insert(dependencyVulns).values({
    repoId: repos[0].id, ecosystem: "Packagist", file: "composer.lock", package: "example/http-client", installedVersion: "2.3.1",
    vulnId: "GHSA-demo-2k7q-x4m9", aliases: ["CVE-2026-00000"], severity: "low", fixedVersion: "2.3.4",
    summary: "Request headers are forwarded to a different host after a redirect", direct: true, dev: false, source: "osv",
    firstSeenAt: ago(now, 2 * DAY), lastSeenAt: ago(now, 3 * HOUR),
  });

  await db.insert(deployments).values(apps.flatMap((a, i) => {
    const repo = repos[i].fullName;
    const run = (n: number, createdAgo: number, state: "ready" | "error", branch: string, message: string) => {
      const id = 9_000_000_000 + rng.int(1_000_000, 900_000_000);
      const created = ago(now, createdAgo);
      const building = new Date(created.getTime() + rng.int(3, 12) * 1000);
      const done = new Date(building.getTime() + rng.int(40, 220) * 1000);
      return {
        id: stableId(seed, "deployment", a.name, n), resourceId: a.id, externalId: `gha:${repo}:${id}`, state, target: branch === "main" ? "production" : "preview",
        branch, commitSha: stableHex(40, seed, "commit", a.name, n), commitMessage: message, source: "github-actions",
        url: `https://${demoHost("github")}/${repo}/actions/runs/${id}`, buildingAt: building, readyAt: state === "ready" ? done : null,
        createdAtProvider: created, isCurrent: state === "ready", isPreviousProduction: false, createdAt: created, updatedAt: done,
      };
    };
    return [
      run(0, rng.int(26, 120) * HOUR, "ready", "main", rng.pick(COMMIT_MESSAGES)),
      run(1, rng.int(2, 20) * HOUR, "error", BY_ADDRESS[i].failedBranch, FAILED_COMMIT),
    ];
  }));
  return apps;
}

export function deploymentRows(ctx: SeedCtx, apps: SeededApp[]): DeploymentRow[] {
  const { seed, now } = ctx;
  const rng = rngFor(seed, "deployments");
  const failedApp = rng.pick(apps).id;
  const buildingApp = rng.pick(apps).id;
  const rows: DeploymentRow[] = [];
  for (const app of apps) {
    const add = (n: number, target: "production" | "preview", createdAgo: number, state: "ready" | "error" | "building", message?: string) => {
      const created = ago(now, createdAgo);
      const building = new Date(created.getTime() + rng.int(3, 12) * 1000);
      const ready = state === "ready" ? new Date(building.getTime() + rng.int(25, 160) * 1000) : null;
      const branch = target === "production" ? "main" : rng.pick(PREVIEW_BRANCHES);
      rows.push({
        id: stableId(seed, "deployment", app.name, n), resourceId: app.id, externalId: `dpl_${stableToken(24, seed, "deployment", app.name, n)}`,
        state, target, branch,
        commitSha: stableHex(40, seed, "commit", app.name, n), commitMessage: message ?? rng.pick(COMMIT_MESSAGES), source: "git",
        url: demoHost(`${app.name}-git-${branch.replace(/[^a-z0-9]+/g, "-")}-${stableToken(9, seed, "deployment-url", app.name, n).toLowerCase()}`),
        buildingAt: building, readyAt: ready, createdAtProvider: created, isCurrent: false, isPreviousProduction: false,
        createdAt: created, updatedAt: ready ?? building,
      });
    };
    // Production: 2-5 ready deploys over the last 30 days, the newest within the last 4 days (at least 20 min ago, so
    // none reads as just finishing). The app with the failed build has its newest ready deploy before that build.
    const failed = app.id === failedApp;
    const prod = rng.int(2, 5);
    for (let i = 0; i < prod; i++) {
      const createdAgo = i === 0
        ? Math.max(failed ? 5 * HOUR : 0, rng.int(1, 96) * HOUR - rng.int(0, 40) * MINUTE)
        : rng.int(4 + i * 4, 6 + i * 6) * DAY + rng.int(0, 23) * HOUR;
      add(i, "production", createdAgo, "ready");
    }
    // Previews: 0-3 ready ones from the last 10 days.
    const previews = rng.int(0, 3);
    for (let i = 0; i < previews; i++) add(10 + i, "preview", rng.int(2, 240) * HOUR + rng.int(0, 59) * MINUTE, "ready");
    if (failed) add(20, "production", rng.int(30, 240) * MINUTE, "error", FAILED_COMMIT);
    if (app.id === buildingApp) add(21, "preview", rng.int(1, 6) * MINUTE, "building");
  }
  // Current is the newest ready production deploy, previous the one before it (what a Hobby rollback targets).
  for (const app of apps) {
    const ready = rows.filter((r) => r.resourceId === app.id && r.target === "production" && r.state === "ready")
      .map((r) => ({ id: r.externalId, createdAt: r.createdAtProvider }));
    const { currentId, previousId } = pickFlags(ready, null);
    for (const r of rows) {
      if (r.resourceId !== app.id) continue;
      r.isCurrent = r.externalId === currentId;
      r.isPreviousProduction = r.externalId === previousId;
    }
  }
  return rows;
}

// What the app snapshots need from each monitor: its live state and last result.
export type MonitorFacts = { appId: string; state: State; lastStatus: number | null; lastLatencyMs: number | null; stateSince: Date; createdAt: Date };

// The app's state row, as the collector's refreshAppSnapshots derives it from the monitors (down beats degraded), with
// the last 24 h of page views (Vercel Web Analytics) that the `pageviews` task merges in.
export async function seedAppSnapshots(ctx: SeedCtx, seeded: SeededApps, mons: MonitorFacts[]): Promise<void> {
  const { db, seed, now } = ctx;
  const rng = rngFor(seed, "snapshots");
  const collected = ago(now, rng.int(5, 40) * 1000);
  const manual = new Set(seeded.manual.map((a) => a.id));
  await db.insert(snapshots).values([...seeded.apps, ...seeded.manual].map((app) => {
    const own = mons.filter((m) => m.appId === app.id);
    const state = appState({ monitors: own.map((m) => m.state), building: false, dbPaused: false });
    const worst = own.find((m) => m.state === "err") ?? own.find((m) => m.state === "warn");
    // When the app's state began: the change of the monitor that decides it, else the latest change among them.
    const since = worst?.stateSince ?? new Date(Math.max(...own.map((m) => m.stateSince.getTime())));
    return {
      resourceId: app.id, state, stateSince: since, collectedAt: collected,
      data: { code: worst?.lastStatus ?? null, latencyMs: own[0]?.lastLatencyMs ?? null, dbPaused: false, ...(manual.has(app.id) ? {} : { pageviews: pageViews(rng, now) }) },
    };
  }));
}

// 24 hourly counts with a day/night swing (busiest in the WIB afternoon), as storedPageViews writes them.
function pageViews(rng: ReturnType<typeof rngFor>, now: Date) {
  const readAt = ago(now, rng.int(2, 25) * MINUTE);
  const lastHour = Math.floor(readAt.getTime() / HOUR) * HOUR;
  const peak = rng.int(20, 400);
  const hourly: [string, number][] = Array.from({ length: 24 }, (_, i) => {
    const at = lastHour - (23 - i) * HOUR;
    const wibHour = (new Date(at).getUTCHours() + 7) % 24;
    const swing = 0.15 + 0.85 * Math.max(0, Math.sin(((wibHour - 6) / 24) * 2 * Math.PI));
    return [new Date(at).toISOString(), Math.round(peak * swing * (0.7 + 0.6 * rng.next()))];
  });
  const total = hourly.reduce((s, [, n]) => s + n, 0);
  return { enabled: true, total24h: total, visitors24h: Math.round(total * (0.3 + 0.2 * rng.next())), hourly, readAt: readAt.toISOString() };
}
