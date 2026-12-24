import "server-only";
import { and, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { accounts, appSecurity, deployments, monitors, resources, snapshots } from "@/db/schema";
import type { SecurityRow } from "@/lib/security/types";
import type { State } from "@/lib/status";
import { storedDomains } from "@/lib/domain-move";
import { type ProductionSource, readProductionSource } from "@/lib/deps/branch";
import { type DomainFlag, type DomainLines, appDomainLines } from "@/lib/view/app-domains";
import { appDomain } from "@/lib/view/format";
import { appStatus } from "@/lib/view/labels";
import { type PageViewsView, pageViewsOf, pageViewsUnavailable } from "@/lib/view/pageviews";
import { type DayCount, lastDays, UPTIME_DAYS, uptimePct } from "@/lib/view/uptime";
import { PAGE_ROWS, WINDOWS } from "@/lib/view/windows";
import { type LinkedDb, linkedDatabases } from "./databases-db";
import { activeFor } from "@/lib/maintenance";
import { type DeployLite, toDeployLite } from "./deployments-db";
import { recordEvents } from "./events-write";
import { listRawWindows } from "./maintenance-db";
import { type AppResponse, appResponse, monitorDays } from "./metrics-db";
import { type MonitorLite, movesOf, toMonitorLite } from "./monitors-db";
import { toSecurityRow } from "./security-db";

export type AppSummary = {
  id: string; name: string; gone: boolean; state: State; stateSince: Date | null; domain: string;
  workspaceId?: string; // 1.8: the workspace the app is in
  framework: string | null; productionBranch: string | null; createdAt: Date | null; teamName: string | null;
  // 1.2.2 (D15): what the live production deployment was really built from (the collector's meta.productionSource).
  productionSource?: ProductionSource | null;
  // From Sync's project data (the next Sync fills them in): the Vercel team slug and Git repository for "Open in", and
  // the function regions for Details.
  teamSlug: string | null; repo: string | null; repoType: string | null; functionRegions: string[];
  // 1.2.1: every domain the app has on Vercel (primary, attached, former) for the Details card.
  domainLines: DomainLines;
  // Each monitor carries `maintUntil` (U5): the end of the maintenance window it is inside now, else null.
  monitors: (MonitorLite & { maintUntil: Date | null })[]; lastDeploy: DeployLite | null; uptime30: number | null; response: AppResponse;
  days: Map<string, Map<string, DayCount>>;
  // The Next.js security check (ops.app_security), null until the first check.
  security: SecurityRow | null;
  // The database the owner linked to this app (ops.links, uses_db), and whether the collector found it paused (D7).
  database: LinkedDb | null; dbPaused: boolean;
  // Page views of the last 24 h from Vercel Web Analytics (the `pageviews` task), null until the first read.
  pageViews: PageViewsView | null;
  // Why the pageviews task can never read this app (not in a connected Vercel account, no production deployment); null when it can.
  pageViewsNote: string | null;
  // Watchbell 1.9: added by its address (the built-in "manual" account), not synced from Vercel; its language (from
  // the repository, null when none was told) and where it runs, as the owner picked it.
  byAddress: boolean; language: string | null; host: string | null;
};

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

// Watched apps (a gone one too, so a vanished project still shows), with everything the app tables need: monitors,
// the latest production deployment, 30-day uptime, 24 h response and the Next.js security row. At most 200 apps and 200 monitors (R8).
// 1.8: `ws` = the workspace shown (null = every workspace); one app by id (its page) ignores it.
export async function listApps(now: Date, onlyId?: string, ws: string | null = null): Promise<AppSummary[]> {
  const apps = await db().select({ r: resources, s: snapshots, sec: appSecurity, accStatus: accounts.status, accProvider: accounts.provider }).from(resources)
    .leftJoin(accounts, eq(accounts.id, resources.accountId))
    .leftJoin(snapshots, eq(snapshots.resourceId, resources.id))
    .leftJoin(appSecurity, eq(appSecurity.resourceId, resources.id))
    .where(and(eq(resources.kind, "app"), eq(resources.monitored, true), onlyId ? eq(resources.id, onlyId) : ws ? eq(resources.workspaceId, ws) : undefined))
    .orderBy(resources.name).limit(PAGE_ROWS.apps);
  if (!apps.length) return [];
  const ids = apps.map((a) => a.r.id);
  const mons = (await db().select().from(monitors).where(inArray(monitors.resourceId, ids)).orderBy(monitors.createdAt)
    .limit(PAGE_ROWS.monitors)).map(toMonitorLite);
  // Watchbell 1.2.2 (D16): Last deploy is the production deployment Vercel serves (the collector's isCurrent), so a
  // promote or roll back to an older one shows that one, not the newest READY one. A production build newer than it that
  // isn't READY (building, failed, canceled) still shows, as before. An app with no current row yet: the newest one.
  // Review I1: the "no current row" test is uncorrelated (NOT IN over the current production rows, at most one per app;
  // resource_id is NOT NULL), so Postgres evaluates it once as a hashed subplan instead of once per READY row.
  const latest = await db().selectDistinctOn([deployments.resourceId]).from(deployments)
    .where(and(inArray(deployments.resourceId, ids), eq(deployments.target, "production"), or(
      eq(deployments.isCurrent, true), ne(deployments.state, "ready"),
      sql`${deployments.resourceId} not in (select serving.resource_id from ${deployments} as serving where serving.target = 'production' and serving.is_current)`,
    )))
    .orderBy(deployments.resourceId, desc(deployments.createdAtProvider));
  const days = await monitorDays(mons.map((m) => m.id), now);
  // Watchbell 1.2.1: monitors still on a domain their app no longer has ("Domain changed", Update monitor).
  const appRow = new Map(apps.map((a) => [a.r.id, a.r]));
  const moves = await movesOf(mons.map((m) => ({ id: m.id, kind: m.kind, url: m.url, appId: m.appId, appName: appRow.get(m.appId)?.name ?? "", appMeta: appRow.get(m.appId)?.meta, lastError: m.lastError })));
  // 1.2.1: redirect / verified flags of each app's domain rows (the names themselves are on the app: storedDomains).
  const flags = new Map<string, Record<string, DomainFlag>>();
  for (const d of await db().select({ parentId: resources.parentId, name: resources.name, meta: resources.meta }).from(resources)
    .where(and(eq(resources.kind, "domain"), inArray(resources.parentId, ids), isNull(resources.goneAt)))) {
    if (!d.parentId) continue;
    const m = flags.get(d.parentId) ?? {};
    m[d.name.toLowerCase()] = { redirect: str(d.meta.redirect), verified: d.meta.verified !== false };
    flags.set(d.parentId, m);
  }
  const response = await appResponse(ids, now);
  const dbs = await linkedDatabases(ids);
  // U5 / review I1: one read of the maintenance windows (at most 20 rows), so every page built on listApps (Overview,
  // Applications, the app page, Topology) shows a monitor inside a window as Uptime does.
  const windows = mons.length ? await listRawWindows() : [];
  return apps.map(({ r, s, sec, accStatus, accProvider }) => {
    const own = mons.filter((m) => m.appId === r.id).map((m) => ({ ...m, maintUntil: activeFor(windows, { monitorId: m.id, appId: m.appId }, now)?.end ?? null, move: moves.get(m.id) ?? null }));
    const created = str(r.meta.createdAt);
    const dep = latest.find((d) => d.resourceId === r.id);
    return {
      id: r.id, name: r.name, workspaceId: r.workspaceId, gone: r.goneAt !== null, state: s?.state ?? "unknown", stateSince: s?.stateSince ?? null,
      // 1.2.1: the domain production is served on (Sync / the domains task), else the first monitor's host as before.
      domain: storedDomains(r.meta)?.primaryDomain ?? appDomain(r.name, own.map((m) => m.url)),
      domainLines: appDomainLines(r.meta, flags.get(r.id) ?? {}, storedDomains(r.meta)?.primaryDomain ?? appDomain(r.name, own.map((m) => m.url))),
      framework: str(r.meta.framework), productionBranch: str(r.meta.productionBranch), productionSource: readProductionSource(r.meta.productionSource),
      createdAt: created ? new Date(created) : null, teamName: str(r.meta.teamName),
      teamSlug: str(r.meta.teamSlug), repo: str(r.meta.repo), repoType: str(r.meta.repoType),
      functionRegions: Array.isArray(r.meta.functionRegions) ? r.meta.functionRegions.filter((x): x is string => typeof x === "string") : [],
      monitors: own, lastDeploy: dep ? toDeployLite(dep) : null,
      uptime30: uptimePct(own.flatMap((m) => lastDays(days.get(m.id), now, UPTIME_DAYS))),
      response: response.get(r.id) ?? { hourly: Array.from({ length: WINDOWS.responseHours }, () => null), p95: null, p50: null },
      days: new Map(own.flatMap((m) => { const d = days.get(m.id); return d ? [[m.id, d] as const] : []; })),
      security: sec ? toSecurityRow(sec) : null,
      database: dbs.get(r.id) ?? null, dbPaused: s?.data.dbPaused === true, pageViews: pageViewsOf(s?.data),
      pageViewsNote: pageViewsUnavailable({ gone: r.goneAt !== null, teamId: str(r.meta.teamId), accountOk: accStatus === "ok", hasProductionDeploy: dep !== undefined }),
      ...(accProvider === "manual" ? { byAddress: true, language: str(r.meta.language), host: str(r.meta.host) } : { byAddress: false, language: null, host: null }),
    };
  });
}

// 1.8.1 (final review I3): each watched app's shown state and workspace, for All workspaces. The same inputs as
// listApps' state (snapshot, monitors with maintenance, the latest production deploy) without the page's extras
// (30 days of uptime, response times, pageviews, domains), and no 200-app cap.
export async function appShownStates(now: Date): Promise<{ workspaceId: string; state: State }[]> {
  const apps = await db().select({ id: resources.id, ws: resources.workspaceId, goneAt: resources.goneAt, s: snapshots }).from(resources)
    .leftJoin(snapshots, eq(snapshots.resourceId, resources.id))
    .where(and(eq(resources.kind, "app"), eq(resources.monitored, true), isNull(resources.goneAt)));
  if (!apps.length) return [];
  const ids = apps.map((a) => a.id);
  const mons = (await db().select().from(monitors).where(inArray(monitors.resourceId, ids))).map(toMonitorLite);
  const latest = await db().selectDistinctOn([deployments.resourceId], { resourceId: deployments.resourceId, state: deployments.state }).from(deployments)
    .where(and(inArray(deployments.resourceId, ids), eq(deployments.target, "production")))
    .orderBy(deployments.resourceId, desc(deployments.createdAtProvider));
  const windows = mons.length ? await listRawWindows() : [];
  return apps.map((a) => {
    const own = mons.filter((m) => m.appId === a.id).map((m) => ({ ...m, maintUntil: activeFor(windows, { monitorId: m.id, appId: m.appId }, now)?.end ?? null }));
    const dep = latest.find((d) => d.resourceId === a.id);
    return { workspaceId: a.ws, state: appStatus({ state: a.s?.state ?? "unknown", gone: false, monitors: own, dbPaused: a.s?.data.dbPaused === true, lastDeploy: dep ? { state: dep.state } : null }).state };
  });
}

export async function getApp(id: string, now: Date): Promise<AppSummary | null> {
  return (await listApps(now, id))[0] ?? null;
}

// App page → "Remove from console" (owner): unwatches the app and deletes its console history (monitors with their
// checks and rollups, deployments, the snapshot, the security check, its domain rows). Events stay as the record of what happened, and one more is added
// for the removal itself (spec §12). Nothing changes at Vercel, and ticking the app in Sync later brings it back
// with a fresh default monitor.
export async function removeApp(appId: string, actorUserId: string): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const [app] = await db().select({ id: resources.id, name: resources.name }).from(resources)
    .where(and(eq(resources.id, appId), eq(resources.kind, "app"))).limit(1);
  if (!app) return { ok: false, error: "That app is no longer in the console." };
  await db().transaction(async (tx) => {
    const now = new Date();
    await tx.update(resources).set({ monitored: false, updatedAt: now }).where(eq(resources.id, appId));
    await tx.delete(monitors).where(eq(monitors.resourceId, appId));
    await tx.delete(deployments).where(eq(deployments.resourceId, appId));
    await tx.delete(snapshots).where(eq(snapshots.resourceId, appId));
    await tx.delete(appSecurity).where(eq(appSecurity.resourceId, appId));
    // The app's domain rows (console rows only; their snapshots go with them by cascade).
    await tx.delete(resources).where(and(eq(resources.kind, "domain"), eq(resources.parentId, appId)));
    await recordEvents([{ type: "action", kind: "ok", message: `${app.name} removed from the console`, detail: null, resourceId: appId, actorUserId }], tx);
  });
  return { ok: true, message: `${app.name} is no longer in the console. The Vercel project itself isn't touched.` };
}
