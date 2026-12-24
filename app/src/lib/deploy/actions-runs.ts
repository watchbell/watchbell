import type { GhRun } from "@/lib/providers/github";
import type { DeploymentState, VercelDeployment } from "@/lib/providers/vercel";

// Watchbell 1.9 (A): the runs of an app's deploy workflow in GitHub Actions, as rows of the deployments table, for apps
// added by address. Pure: lib/collector/actions-deploys.ts reads and writes.

export type RunDeployment = {
  externalId: string; state: DeploymentState; target: "production" | "preview"; branch: string; commitSha: string; commitMessage: string;
  source: "github-actions"; url: string; createdAtProvider: Date;
  // When the run was created, and when it finished successfully (null otherwise): the deployments table's own columns.
  buildingAt: Date; readyAt: Date | null;
};

const COUNTED_EVENTS = new Set(["push", "workflow_dispatch"]);
const FINISHED: Record<string, DeploymentState> = { success: "ready", failure: "error", timed_out: "error", startup_failure: "error", cancelled: "canceled" };

const dateOf = (s: string): Date | null => {
  const d = new Date(s);
  return s && !Number.isNaN(d.getTime()) ? d : null;
};

// queued / in progress → building; success → ready; failure / timed out → error; cancelled → canceled. A finished run
// with another conclusion (skipped, neutral, stale, action_required) isn't a deployment. Only runs started by a push
// or by hand (workflow_dispatch) count: pull-request runs of the same workflow don't deploy.
export function runToDeployment(run: GhRun, repo: string, defaultBranch: string): RunDeployment | null {
  if (!COUNTED_EVENTS.has(run.event)) return null;
  const state: DeploymentState | undefined = run.status === "completed" ? FINISHED[run.conclusion ?? ""] : "building";
  const createdAt = dateOf(run.created_at);
  if (!state || !createdAt) return null;
  return {
    externalId: `gha:${repo}:${run.id}`, state, target: run.head_branch === defaultBranch ? "production" : "preview", branch: run.head_branch,
    commitSha: run.head_sha, commitMessage: run.display_title, source: "github-actions",
    url: run.html_url.startsWith(`https://github.com/${repo}/`) ? run.html_url : `https://github.com/${repo}/actions/runs/${run.id}`,
    createdAtProvider: createdAt, buildingAt: createdAt, readyAt: state === "ready" ? dateOf(run.updated_at) ?? createdAt : null,
  };
}

// The repository's deploy workflow: the one file under .github/workflows whose path or name says "deploy" (any case).
// None or several: null, and the app's Details box asks the owner. GitHub's own dynamic workflows (Pages) don't count.
export function pickDeployWorkflow(list: { path: string; name: string }[]): string | null {
  const hits = list.filter((w) => w.path.startsWith(".github/workflows/") && /deploy/i.test(`${w.path} ${w.name}`));
  return hits.length === 1 ? hits[0].path : null;
}

// deploymentEvent (collector/rules.ts) takes a Vercel deployment. The collector reads these runs every 30 minutes while
// the rules call only the last 10 minutes news, so a run started after the app's previous read counts as just seen.
// On the first read (no previous read) the rule stands: history is not news.
export function eventShape(d: RunDeployment, previousRead: Date | null, now: Date): VercelDeployment {
  const fresh = previousRead !== null && d.createdAtProvider.getTime() > previousRead.getTime();
  return {
    id: d.externalId, projectId: "", state: d.state, rawState: d.state, target: d.target, branch: d.branch || null, sha: d.commitSha || null,
    message: d.commitMessage || null, source: d.source, url: d.url, createdAt: fresh ? now : d.createdAtProvider, buildingAt: d.buildingAt,
    readyAt: fresh ? now : d.readyAt,
  };
}
