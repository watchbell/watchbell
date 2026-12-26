// What the rules look at, read once per evaluation (lib/data/alert-facts-db.ts). `dbs`, `domains` and `dns` are null
// until stages 3 and 4 deliver them: the rules that need them are then not evaluated at all (S1).
import type { RepoRun } from "@/db/schema";
import type { ComputeFact } from "@/lib/databases/compute-metrics";
import type { Finding, SecurityStatus } from "@/lib/security/types";
import type { State } from "@/lib/status";

export type MonitorFact = {
  id: string; appId: string; appName: string; url: string; kind: "http" | "heartbeat"; state: State; failStreak: number;
  lastStatus: number | null; lastError?: string | null; lastCheckedAt: Date | null; p95Last10: number | null; checksLast10: number;
  // Watchbell 1.2.1: an HTTP monitor whose host is no longer a domain of its app (lib/domain-move.ts): the app's
  // primary domain. MonitorDomainMoved fires and MonitorDown is suppressed while it is set.
  movedTo?: string | null;
};
export type AppFact = { id: string; name: string; latestProduction: { state: string; sha: string | null; createdAt: Date } | null };
export type AccountFact = { id: string; provider: string; label: string; expiresAt: Date | null; status: "ok" | "error"; lastError: string | null };
export type DbFact = {
  id: string; name: string; provider: "supabase" | "neon" | "firestore" | "turso" | "upstash" | "d1"; state: State;
  sizeBytes: number | null; sizeLimitBytes: number | null; lastApiAt: Date | null;
  cuHours: number | null; cuLimit: number | null; readsToday: number | null; readsLimit: number | null; quotaExhausted: boolean | null;
  // Stage 8 (Turso, Upstash, D1): the highest usage quota share in % and what it is ("Rows read of 500M this month (org)").
  quotaPct?: number | null; quotaLabel?: string | null;
};
export type DomainFact = { id: string; name: string; tlsNotAfter: Date | null; expiresAt: Date | null };
// `id` is the alert subject (`zoneId:recordId`); `resourceId` is the domain row the record serves, else its zone.
export type DnsFact = { id: string; resourceId: string; name: string; proxied: boolean; pointsToVercel: boolean };
export type LinkFact = { appId: string; dbId: string };
// Stage 9 slice 5: a scanned app's open dependency advisories (lib/data/deps-db.ts loadAppDeps). error: the last scan
// failed, so its rows may be stale (the rule then holds: unknown). direct (Watchbell 1.2.1): package.json lists it, so a
// moderate advisory rings too.
export type DepFact = {
  appId: string; error: string | null;
  vulns: { package: string; installedVersion: string; fixedVersion: string | null; severity: "critical" | "high" | "moderate" | "low" | "unknown"; summary: string; dev: boolean; direct?: boolean;
    // 1.9.1: nothing to apply yet (no fixed version, or the last transitive fix left this package open).
    waiting?: boolean }[];
};

// Watchbell 1.2: a watched app's last Next.js security check (ops.app_security, lib/data/security-db.ts frameworkFacts).
export type FrameworkFact = { appId: string; version: string | null; status: SecurityStatus; findings: Finding[] };

// Watchbell 1.4: a watched app's linked repository and its default branch's latest Actions run (github_repos.actions,
// lib/data/ci-facts-db.ts). run null: not read yet.
export type CiFact = { appId: string; repo: string; branch: string | null; run: RepoRun | null };

// Owner 12 Nov: the last OS scan of a self-hosted console's machine (lib/os/view.ts osFact). updates: the security
// updates whose fixed CVEs have a score, worst CVE first; kernelWaiting: a newer kernel is installed than runs.
export type OsFact = {
  system: string;
  updates: { source: string; score: number | null; cves: string[] }[];
  kernelWaiting: { installed: string; running: string } | null;
  // A lookup failed (Ubuntu's API, the time limit): fire on what is known, never resolve on what isn't (review I2).
  partial?: boolean;
};

// The month a report's automatic send last touched, and how it ended ("claimed": in flight or waiting for a retry).
export type ReportSendFact = { reportId: string; clientName: string; month: string; status: "claimed" | "sent" | "failed"; lastError: string | null };

export type Facts = {
  now: Date; lastMinuteRunAt: Date | null;
  // The last finished run of any scheduler (cron-job.org, QStash fallback, manual). Absent: use lastMinuteRunAt.
  lastAnyRunAt?: Date | null; monitors: MonitorFact[]; apps: AppFact[]; accounts: AccountFact[];
  dbs: DbFact[] | null; domains: DomainFact[] | null; dns: DnsFact[] | null; links: LinkFact[];
  // Stage 12: Supabase projects with a metrics key (null/absent: none has one, ComputeHigh is not evaluated).
  compute?: ComputeFact[] | null;
  // Absent or null: no app has been scanned yet, so VulnerableDependency isn't evaluated.
  deps?: DepFact[] | null;
  // Absent or null: no app has a Next.js security check yet, so FrameworkVulnerable isn't evaluated.
  frameworks?: FrameworkFact[] | null;
  // Absent, null or empty: no linked repository has Actions data (the token may lack Actions: Read), so CiFailing isn't evaluated.
  ci?: CiFact[] | null;
  // Absent or null: the cloud edition, or no OS scan yet, so OsSecurityUpdate isn't evaluated.
  os?: OsFact | null;
  // Watchbell 1.7: the latest automatic send of each report that sends itself. Absent or null: couldn't be read, not
  // evaluated. Empty: evaluated, so an alert whose report was deleted or stopped sending resolves (review I-4).
  reportSends?: ReportSendFact[] | null;
};
