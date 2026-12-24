import "server-only";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { appRepos, deployments, githubRepos, resources } from "@/db/schema";
import { githubReadToken } from "@/lib/data/deps-db";
import { writeAccount } from "@/lib/data/deps-pr";
import { isDemo } from "@/lib/mode";
import { fileText, isGitRef, workflowFile, workflowRuns } from "@/lib/providers/github";
import { DEPLOY_WHY, dispatchWorkflow, workflowState } from "@/lib/providers/github-write";

export { DEPLOY_WHY };

// Watchbell 1.9 (B): start an app's deploy workflow from its Deployments tab. The button is offered only when the
// workflow (resources.meta.deployWorkflow, picked in Task 8) has a workflow_dispatch trigger and the PR-write token may
// use Actions on the repository; otherwise the tab shows DEPLOY_WHY (token missing or GitHub answering 403) or nothing.
// GitHub reads here use the read-only token (the workflow file's text, the busy check's runs). The one GET with the
// PR-write token is workflowState: its 403 is how Watchbell learns the token has no Actions permission, which only that
// token can answer. Never in demo mode.

const OPTS = { timeoutMs: 4_000 };
const MAX_WORKFLOW_BYTES = 256 * 1024;
// A GitHub-hosted job stops after 6 hours: a stored run still "building" after that is a row the collector stopped
// seeing (it reads the newest 20 runs), not a running deploy.
const RUN_MAX_MS = 6 * 60 * 60 * 1000;
const MAX_BRANCHES = 10;
const WD = "workflow_dispatch";

export type DeployState = {
  workflow: string | null; canDispatch: boolean; why: string | null; running: boolean;
  // For the button: the repository and the branches to offer (default branch first, then the branches of stored runs).
  repo: string | null; branches: string[];
};

// ---- hasDispatchTrigger: a small reader for the one key it needs, so no YAML parser is added ----

// A plain scalar may hold ' or " (don't), so a quote only opens a string where a YAML value can start.
function stripComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (quote === '"' && c === "\\") i++;
      else if (c === quote) {
        if (quote === "'" && line[i + 1] === "'") i++;
        else quote = null;
      }
      continue;
    }
    const prev = line.slice(0, i).trimEnd().slice(-1);
    if ((c === '"' || c === "'") && (prev === "" || ":[{,-?".includes(prev))) quote = c;
    else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

const unquote = (s: string): string => {
  const t = s.trim();
  return t.length >= 2 && (t[0] === '"' || t[0] === "'") && t[t.length - 1] === t[0] ? t.slice(1, -1) : t;
};

// Splits a flow collection's inside at its top-level commas (not inside nested [] / {} or quotes).
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out;
}

// The key of a mapping entry ("push: {…}" → push) or the item of a sequence (workflow_dispatch).
const entryName = (item: string): string => {
  const m = /^\s*("[^"]*"|'[^']*'|[^:]*?)\s*(?::(?:\s|$)|$)/.exec(item);
  return unquote(m ? m[1] : item);
};

const balanced = (s: string): boolean => {
  let depth = 0;
  for (const c of s.replace(/"[^"]*"|'[^']*'/g, "")) {
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
  }
  return depth <= 0;
};

const ON_KEY = /^(?:on|"on"|'on'|true)[ \t]*:(?:[ \t]+(.*))?$/;
const indentOf = (line: string): number => line.length - line.trimStart().length;

// True only for a workflow_dispatch key (or item) directly under the workflow's top-level `on:`, in any of the forms
// GitHub accepts: `on: workflow_dispatch`, `on: [push, workflow_dispatch]`, `on: { workflow_dispatch: {} }`, a block
// mapping or a block list. Comments and strings elsewhere don't count.
export function hasDispatchTrigger(workflowYaml: string): boolean {
  const lines = workflowYaml.split(/\r?\n/).map((l) => stripComment(l).trimEnd());
  const at = lines.findIndex((l) => ON_KEY.test(l));
  if (at < 0) return false;
  const rest = (ON_KEY.exec(lines[at])?.[1] ?? "").trim();
  if (rest) {
    if (rest[0] !== "[" && rest[0] !== "{") return unquote(rest) === WD;
    let flow = rest;
    for (let j = at + 1; j < lines.length && !balanced(flow); j++) flow += ` ${lines[j].trim()}`;
    const close = flow.lastIndexOf(rest[0] === "[" ? "]" : "}");
    return splitTop(flow.slice(1, close < 0 ? undefined : close)).some((item) => entryName(item) === WD);
  }
  let childIndent: number | null = null;
  for (let j = at + 1; j < lines.length; j++) {
    const line = lines[j];
    if (!line.trim()) continue;
    const indent = indentOf(line);
    // A block list may sit at the key's own column ("on:\n- push"); any other line at column 0 ends the block.
    if (childIndent === null) {
      if (indent === 0 && !line.startsWith("-")) return false;
      childIndent = indent;
    }
    if (indent < childIndent || (indent === 0 && !line.startsWith("-"))) return false;
    if (indent > childIndent) continue;
    const item = line.trimStart();
    if (item.startsWith("- ") || item === "-") {
      if (unquote(item.slice(1)) === WD) return true;
    } else if (entryName(item) === WD) return true;
  }
  return false;
}

// ---- reads ----

type AppRow = { name: string; meta: Record<string, unknown>; fullName: string; defaultBranch: string | null };

async function loadApp(appId: string): Promise<AppRow | null> {
  const [r] = await db().select({ name: resources.name, meta: resources.meta, fullName: githubRepos.fullName, defaultBranch: githubRepos.defaultBranch })
    .from(resources)
    .innerJoin(appRepos, eq(appRepos.appId, resources.id))
    .innerJoin(githubRepos, and(eq(githubRepos.id, appRepos.repoId), isNull(githubRepos.goneAt)))
    .where(and(eq(resources.id, appId), eq(resources.kind, "app"), isNull(resources.goneAt)))
    .limit(1);
  return r ? { ...r, meta: (r.meta ?? {}) as Record<string, unknown> } : null;
}

const workflowOf = (meta: Record<string, unknown>): string | null => {
  const w = meta.deployWorkflow;
  return typeof w === "string" && workflowFile(w) ? w : null;
};

const isLive = (state: string, createdAt: Date | null, now: number): boolean =>
  state === "building" && createdAt !== null && now - createdAt.getTime() < RUN_MAX_MS;

export async function deployState(appId: string): Promise<DeployState> {
  const app = await loadApp(appId);
  if (!app) return { workflow: null, canDispatch: false, why: null, running: false, repo: null, branches: [] };
  const recent = await db().select({ branch: deployments.branch, state: deployments.state, createdAt: deployments.createdAtProvider }).from(deployments)
    .where(and(eq(deployments.resourceId, appId), eq(deployments.source, "github-actions")))
    .orderBy(desc(deployments.createdAtProvider))
    .limit(20);
  const now = Date.now();
  const running = recent.some((r) => isLive(r.state, r.createdAt, now));
  const branches = [...new Set([app.defaultBranch, ...recent.map((r) => r.branch)].filter((b): b is string => !!b && isGitRef(b)))].slice(0, MAX_BRANCHES);
  const base = { workflow: workflowOf(app.meta), running, repo: app.fullName, branches };
  if (!base.workflow) return { ...base, canDispatch: false, why: null };
  // The demo shows the button; startDeploy answers that deploys are off there.
  if (isDemo()) return { ...base, canDispatch: true, why: null };

  const w = await writeAccount();
  if (!w || w === "unreadable") return { ...base, canDispatch: false, why: DEPLOY_WHY };
  const read = await githubReadToken();
  // Without the read-only token the file isn't read (never with the PR-write token), so no button.
  const [state, file] = await Promise.all([
    workflowState(w.token, app.fullName, base.workflow, OPTS),
    "error" in read ? null : fileText(read.token, app.fullName, base.workflow, app.defaultBranch ?? "HEAD", MAX_WORKFLOW_BYTES, OPTS),
  ]);
  if (!state.ok) return { ...base, canDispatch: false, why: state.kind === "scope" ? DEPLOY_WHY : null };
  const trigger = !!file?.ok && file.data !== null && hasDispatchTrigger(file.data);
  return { ...base, canDispatch: state.data === "active" && trigger, why: null };
}

// ---- the dispatch (startDeploy in app/(console)/apps/[id]/deploy-actions.ts) ----

async function storedRunning(appId: string): Promise<boolean> {
  const rows = await db().select({ id: deployments.externalId }).from(deployments)
    .where(and(
      eq(deployments.resourceId, appId), eq(deployments.source, "github-actions"), eq(deployments.state, "building"),
      gt(deployments.createdAtProvider, new Date(Date.now() - RUN_MAX_MS)),
    ))
    .limit(1);
  return rows.length > 0;
}

export type StartedDeploy = { ok: true; app: string; repo: string; workflow: string } | { ok: false; error: string };

// Refuses while a run of the workflow is queued or in progress. That is decided from one fresh read of the workflow's
// newest runs with the read-only token; when that token isn't connected or the read fails, the stored state decides (a
// GitHub Actions row of the app still "building"). The PR-write token only dispatches.
export async function startAppDeploy(appId: string, ref: string): Promise<StartedDeploy> {
  if (!isGitRef(ref)) return { ok: false, error: "That isn't a branch name." };
  const app = await loadApp(appId);
  if (!app) return { ok: false, error: "This app isn't linked to a repository." };
  const workflow = workflowOf(app.meta);
  if (!workflow) return { ok: false, error: "Pick the app's deploy workflow first." };
  const name = workflowFile(workflow) ?? workflow;
  const w = await writeAccount();
  if (!w || w === "unreadable") return { ok: false, error: `${DEPLOY_WHY}.` };
  const read = await githubReadToken();
  const runs = "error" in read ? null : await workflowRuns(read.token, app.fullName, workflow, OPTS);
  const busy = runs?.ok ? runs.data.some((r) => r.status !== "completed") : await storedRunning(appId);
  if (busy) return { ok: false, error: `A run of ${name} is still queued or in progress. Start the next deploy when it finishes.` };
  const d = await dispatchWorkflow(w.token, app.fullName, workflow, ref, OPTS);
  if (!d.ok) return { ok: false, error: d.kind === "scope" ? `${DEPLOY_WHY}.` : d.error };
  return { ok: true, app: app.name, repo: app.fullName, workflow: name };
}
