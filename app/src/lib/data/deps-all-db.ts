import "server-only";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { appRepos, type DepSeverity, dependencyScans, dependencyVulns, type Ecosystem, resources } from "@/db/schema";

// 1.9: the Dependencies page (DevOps › Code): the open advisories of every watched app, whatever its package manager.
// Rows come through app_repos (an app's repository), so an app without a linked repository has none.

export const ECOSYSTEMS: Ecosystem[] = ["npm", "Packagist", "Go", "PyPI", "Maven", "crates.io"];
const MAX_ROWS = 2000;
const SEV_ORDER: Record<DepSeverity, number> = { critical: 0, high: 1, moderate: 2, low: 3, unknown: 4 };

export type OpenAdvisory = {
  appId: string; app: string; package: string; installed: string; fixed: string | null;
  severity: DepSeverity; ecosystem: Ecosystem; file: string | null;
};

const watched = (ws: string | null) => and(eq(resources.kind, "app"), eq(resources.monitored, true), isNull(resources.goneAt), ws ? eq(resources.workspaceId, ws) : undefined);

// `ws` = the workspace shown (null = every workspace).
export async function openAdvisories(ws: string | null): Promise<OpenAdvisory[]> {
  const rows = await db().select({
    appId: resources.id, app: resources.name, package: dependencyVulns.package, installed: dependencyVulns.installedVersion, fixed: dependencyVulns.fixedVersion,
    severity: dependencyVulns.severity, ecosystem: dependencyVulns.ecosystem, file: dependencyVulns.file,
  }).from(dependencyVulns)
    .innerJoin(appRepos, eq(appRepos.repoId, dependencyVulns.repoId))
    .innerJoin(resources, eq(resources.id, appRepos.appId))
    .where(and(isNull(dependencyVulns.resolvedAt), watched(ws))).limit(MAX_ROWS);
  return rows.sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || a.app.localeCompare(b.app) || a.package.localeCompare(b.package));
}

// Watched apps whose repository has been scanned (the empty state says how many were looked at).
export async function scannedAppCount(ws: string | null): Promise<number> {
  const [r] = await db().select({ n: sql<number>`count(distinct ${resources.id})::int` }).from(appRepos)
    .innerJoin(resources, eq(resources.id, appRepos.appId))
    .innerJoin(dependencyScans, eq(dependencyScans.repoId, appRepos.repoId))
    .where(and(isNotNull(dependencyScans.scannedAt), watched(ws)));
  return r?.n ?? 0;
}

// One entry per ecosystem (all six, even at 0): the apps with an open advisory and the open advisories.
export function ecosystemSummary(rows: Pick<OpenAdvisory, "appId" | "ecosystem">[]): { ecosystem: Ecosystem; apps: number; open: number }[] {
  return ECOSYSTEMS.map((ecosystem) => {
    const mine = rows.filter((r) => r.ecosystem === ecosystem);
    return { ecosystem, apps: new Set(mine.map((r) => r.appId)).size, open: mine.length };
  });
}
