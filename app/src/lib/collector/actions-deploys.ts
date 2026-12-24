import "server-only";
import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { accounts, appRepos, deployments, githubRepos, resources, settings } from "@/db/schema";
import { githubReadToken } from "@/lib/data/deps-db";
import { recordEvents } from "@/lib/data/events-write";
import { eventShape, pickDeployWorkflow, runToDeployment } from "@/lib/deploy/actions-runs";
import { listWorkflows, workflowRuns } from "@/lib/providers/github";
import type { DeploymentState } from "@/lib/providers/vercel";
import { AFTER_DEPLOY_SETTING, type AfterDeploy, parseAfterDeploy } from "@/lib/security/after-deploy";
import { deploymentChanged } from "./deploy-sync";
import { deploymentEvent, type NewEvent } from "./rules";
import { updateCurrentFlags } from "./run";
import { safeError } from "./safe-error";

// Watchbell 1.9 (A): deploy history of the apps added by address, from their repository's deploy workflow in GitHub
// Actions, with the read-only GitHub token. Runs inside the `vercel` task, after it. Per run: each app gets at most one
// GitHub call (the workflow list while no deploy workflow is known, else its newest 20 runs), the app read longest ago
// first (meta.deployReadAt, an ISO time, written on every attempt), stopping when the time budget runs low.
// The step has its own slice of the run (STEP_MS) so a slow GitHub never eats the later tasks' time, and it stops after
// two transient failures in a row (timeouts, 5xx); the apps not read wait for the next run, oldest first.

const MAX_APPS = 200;
const MIN_LEFT_MS = 3_000; // no GitHub call starts with less left of the run's budget
const STEP_MS = 6_000; // this step's slice of the run
const MIN_SLICE_LEFT_MS = 1_000; // no GitHub call starts with less left of the slice
const MAX_TRANSIENT_IN_A_ROW = 2;
const LABEL = "actions-deploys";

type App = { id: string; meta: Record<string, unknown>; fullName: string; defaultBranch: string | null };

// deployReadAt always. The workflow only changes while it is still what this run read, so an owner's pick made in
// between stands.
function metaAfterRead(readAt: Date, workflow?: { from: string | null; to: string | null }): SQL {
  const read = sql`${JSON.stringify({ deployReadAt: readAt.toISOString() })}::jsonb`;
  if (!workflow) return sql`${resources.meta} || ${read}`;
  const to = sql`${JSON.stringify(workflow.to ? { deployWorkflow: workflow.to } : {})}::jsonb`;
  return sql`(case when coalesce(${resources.meta}->>'deployWorkflow', '') = ${workflow.from ?? ""} then (${resources.meta} - 'deployWorkflow') || ${to} else ${resources.meta} end) || ${read}`;
}

const saveMeta = (appId: string, meta: SQL) => db().update(resources).set({ meta }).where(eq(resources.id, appId));

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const dateOf = (v: unknown): Date | null => {
  const d = typeof v === "string" ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

// only: one app (refreshAppDeploys), else every app in oldest-read order.
async function appsToRead(only?: string): Promise<App[]> {
  const rows = await db().select({ id: resources.id, meta: resources.meta, fullName: githubRepos.fullName, defaultBranch: githubRepos.defaultBranch })
    .from(resources)
    .innerJoin(accounts, and(eq(accounts.id, resources.accountId), eq(accounts.provider, "manual")))
    .innerJoin(appRepos, eq(appRepos.appId, resources.id))
    .innerJoin(githubRepos, and(eq(githubRepos.id, appRepos.repoId), isNull(githubRepos.goneAt)))
    .where(and(eq(resources.kind, "app"), eq(resources.monitored, true), isNull(resources.goneAt), ...(only ? [eq(resources.id, only)] : [])))
    .orderBy(sql`${resources.meta}->>'deployReadAt' asc nulls first`, resources.id)
    .limit(MAX_APPS);
  return rows.map((r) => ({ ...r, meta: (r.meta ?? {}) as Record<string, unknown> }));
}

// Upserts the app's runs the way taskVercel upserts Vercel deployments: only new or changed rows are written, and each
// state change gives deploymentEvent's event. Returns the rows written.
async function saveRuns(app: App, runs: NonNullable<ReturnType<typeof runToDeployment>>[], previousRead: Date | null, now: Date, evs: (NewEvent | null)[]): Promise<number> {
  if (!runs.length) return 0;
  const stored = new Map((await db().select({
    externalId: deployments.externalId, state: deployments.state, target: deployments.target, branch: deployments.branch, commitSha: deployments.commitSha,
    commitMessage: deployments.commitMessage, source: deployments.source, url: deployments.url, buildingAt: deployments.buildingAt, readyAt: deployments.readyAt,
  }).from(deployments).where(inArray(deployments.externalId, runs.map((d) => d.externalId)))).map((r) => [r.externalId, r]));
  let written = 0;
  for (const d of runs) {
    const before = stored.get(d.externalId);
    const fields = {
      state: d.state, target: d.target, branch: d.branch || null, commitSha: d.commitSha || null, commitMessage: d.commitMessage || null, source: d.source, url: d.url,
      buildingAt: d.buildingAt, readyAt: d.readyAt,
    };
    if (deploymentChanged(before, fields)) {
      const row = { resourceId: app.id, externalId: d.externalId, ...fields, createdAtProvider: d.createdAtProvider, updatedAt: now };
      await db().insert(deployments).values(row).onConflictDoUpdate({ target: deployments.externalId, set: row });
      written++;
    }
    evs.push(deploymentEvent(before?.state as DeploymentState | undefined, eventShape(d, previousRead, now), app.id, now));
  }
  return written;
}

// One app: the workflow list while no deploy workflow is known, else its newest 20 runs. "stop": GitHub's rate limit.
// transient: GitHub timed out or answered 5xx (the step stops after two in a row).
async function readApp(app: App, token: string, now: Date, opts: { timeoutMs: number }, errors: string[], evs: (NewEvent | null)[]): Promise<{ outcome: "read" | "skip" | "stop"; written: number; transient?: boolean }> {
  const workflow = str(app.meta.deployWorkflow);
  if (!workflow) {
    const list = await listWorkflows(token, app.fullName, opts);
    if (!list.ok) {
      errors.push(`${LABEL}/${app.fullName}: ${list.error}`);
      await saveMeta(app.id, metaAfterRead(now));
      return { outcome: list.kind === "transient" && list.retryAfterS ? "stop" : "skip", written: 0, transient: list.kind === "transient" };
    }
    const picked = pickDeployWorkflow(list.data);
    // Its runs are read on the next run: one GitHub call per app per run.
    await saveMeta(app.id, metaAfterRead(now, picked ? { from: null, to: picked } : undefined));
    return { outcome: "skip", written: 0 };
  }
  const runs = await workflowRuns(token, app.fullName, workflow, opts);
  if (!runs.ok) {
    // The workflow was renamed or removed: forget it (the next run looks for one again). Its rows stay as history.
    if (runs.kind === "missing") {
      await saveMeta(app.id, metaAfterRead(now, { from: workflow, to: null }));
      return { outcome: "skip", written: 0 };
    }
    errors.push(`${LABEL}/${app.fullName}: ${runs.error}`);
    await saveMeta(app.id, metaAfterRead(now));
    return { outcome: runs.kind === "transient" && runs.retryAfterS ? "stop" : "skip", written: 0, transient: runs.kind === "transient" };
  }
  const mapped = runs.data.flatMap((r) => runToDeployment(r, app.fullName, app.defaultBranch ?? "") ?? []);
  const written = await saveRuns(app, mapped, dateOf(app.meta.deployReadAt), now, evs);
  await saveMeta(app.id, metaAfterRead(now));
  return { outcome: "read", written };
}

// is_current: the newest READY production run of each app read, through the Vercel task's own flag update (no host
// names a current one, so pickFlags takes the newest).
async function currentFlags(read: App[], now: Date, afterDeploy: AfterDeploy, errors: string[]): Promise<void> {
  if (!read.length) return;
  const ready = await db().select({ resourceId: deployments.resourceId, id: deployments.externalId, createdAt: deployments.createdAtProvider }).from(deployments)
    .where(and(inArray(deployments.resourceId, read.map((a) => a.id)), eq(deployments.target, "production"), eq(deployments.state, "ready")));
  await updateCurrentFlags(read.map((a) => ({ id: a.id, externalId: null })), ready, new Map(), { now, afterDeploy, errors, label: LABEL });
}

export async function taskActionsDeploys(now: Date, deadline: number, errors: string[], afterDeploy: AfterDeploy = parseAfterDeploy(null)): Promise<number> {
  let written = 0;
  const evs: (NewEvent | null)[] = [];
  const read: App[] = [];
  try {
    const apps = await appsToRead();
    if (!apps.length) return 0;
    const t = await githubReadToken();
    if ("error" in t) {
      errors.push(`${LABEL}: ${t.error}`);
      return 0;
    }
    const sliceEnd = Date.now() + STEP_MS;
    let transientInARow = 0;
    for (const [i, app] of apps.entries()) {
      const left = deadline - Date.now();
      if (left < MIN_LEFT_MS) {
        const n = apps.length - i;
        errors.push(`${LABEL}: ${n} app${n === 1 ? "" : "s"} skipped, time budget used`);
        break;
      }
      // The slice is used: the rest are read first on the next run (oldest read first), no error.
      const sliceLeft = sliceEnd - Date.now();
      if (sliceLeft < MIN_SLICE_LEFT_MS) break;
      try {
        const r = await readApp(app, t.token, now, { timeoutMs: Math.min(5_000, left - 1_000, sliceLeft) }, errors, evs);
        written += r.written;
        if (r.outcome === "read") read.push(app);
        if (r.outcome === "stop") break; // rate limit: every other call would fail too
        transientInARow = r.transient ? transientInARow + 1 : 0;
        if (transientInARow >= MAX_TRANSIENT_IN_A_ROW) {
          const n = apps.length - i - 1;
          if (n) errors.push(`${LABEL}: GitHub didn't answer twice in a row; ${n} app${n === 1 ? "" : "s"} wait for the next run.`);
          break;
        }
      } catch (e) {
        errors.push(`${LABEL}/${app.fullName}: ${safeError(e)}`);
      }
    }
    await recordEvents(evs.splice(0));
    await currentFlags(read, now, afterDeploy, errors);
  } catch (e) {
    errors.push(`${LABEL}: ${safeError(e)}`);
  } finally {
    // Events of rows already written are kept even when a later step threw.
    if (evs.length) await recordEvents(evs).catch((e: unknown) => errors.push(`${LABEL}: events not saved: ${safeError(e)}`));
  }
  return written;
}

// Watchbell 1.9 (B): one app's runs, read ~10 s after Start deploy (deploy-actions.ts, in after()) so the new run shows
// without waiting for the collector. Only an app that already has its deploy workflow; never the workflow list. Answers
// its error lines (no token in them); never throws.
export async function refreshAppDeploys(appId: string, now: Date = new Date()): Promise<string[]> {
  const errors: string[] = [];
  const evs: (NewEvent | null)[] = [];
  try {
    const [app] = await appsToRead(appId);
    if (!app || !str(app.meta.deployWorkflow)) return errors;
    const t = await githubReadToken();
    if ("error" in t) {
      errors.push(`${LABEL}: ${t.error}`);
      return errors;
    }
    const r = await readApp(app, t.token, now, { timeoutMs: 5_000 }, errors, evs);
    await recordEvents(evs.splice(0));
    if (r.outcome === "read") {
      const [setting] = await db().select({ value: settings.value }).from(settings).where(eq(settings.key, AFTER_DEPLOY_SETTING)).limit(1);
      await currentFlags([app], now, parseAfterDeploy(setting?.value ?? null), errors);
    }
  } catch (e) {
    errors.push(`${LABEL}: ${safeError(e)}`);
  } finally {
    if (evs.length) await recordEvents(evs).catch((e: unknown) => errors.push(`${LABEL}: events not saved: ${safeError(e)}`));
  }
  return errors;
}
