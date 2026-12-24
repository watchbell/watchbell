import { describe, expect, it, vi } from "vitest";
import { type GhRun, listWorkflows, workflowRuns } from "@/lib/providers/github";
import { eventShape, pickDeployWorkflow, runToDeployment } from "./actions-runs";

// Watchbell 1.9 (A): the deploy workflow's runs in GitHub Actions become rows of the deployments table.
const REPO = "acme/shop";
const run = (o: Partial<GhRun> = {}): GhRun => ({
  id: 9001, status: "completed", conclusion: "success", event: "push", head_branch: "main", head_sha: "abcdef1234567890abcdef1234567890abcdef12",
  display_title: "Fix the cart", html_url: "https://github.com/acme/shop/actions/runs/9001", created_at: "2026-12-15T10:00:00Z", updated_at: "2026-12-15T10:04:00Z", ...o,
});

describe("runToDeployment", () => {
  it.each([
    ["queued", null, "building"],
    ["in_progress", null, "building"],
    ["completed", "success", "ready"],
    ["completed", "failure", "error"],
    ["completed", "timed_out", "error"],
    ["completed", "cancelled", "canceled"],
  ] as const)("status %s / conclusion %s → %s", (status, conclusion, state) => {
    expect(runToDeployment(run({ status, conclusion }), REPO, "main")?.state).toBe(state);
  });

  it("maps the run's fields", () => {
    expect(runToDeployment(run(), REPO, "main")).toEqual({
      externalId: "gha:acme/shop:9001", state: "ready", target: "production", branch: "main", commitSha: "abcdef1234567890abcdef1234567890abcdef12",
      commitMessage: "Fix the cart", source: "github-actions", url: "https://github.com/acme/shop/actions/runs/9001",
      createdAtProvider: new Date("2026-12-15T10:00:00Z"), buildingAt: new Date("2026-12-15T10:00:00Z"), readyAt: new Date("2026-12-15T10:04:00Z"),
    });
  });

  it("only push and workflow_dispatch runs count", () => {
    expect(runToDeployment(run({ event: "pull_request" }), REPO, "main")).toBeNull();
    expect(runToDeployment(run({ event: "schedule" }), REPO, "main")).toBeNull();
    expect(runToDeployment(run({ event: "workflow_dispatch" }), REPO, "main")).not.toBeNull();
  });

  it("default branch → production, any other → preview", () => {
    expect(runToDeployment(run({ head_branch: "main" }), REPO, "main")?.target).toBe("production");
    expect(runToDeployment(run({ head_branch: "feature/x" }), REPO, "main")?.target).toBe("preview");
  });

  it("a run that isn't finished or didn't succeed has no ready time", () => {
    expect(runToDeployment(run({ status: "in_progress", conclusion: null }), REPO, "main")?.readyAt).toBeNull();
    expect(runToDeployment(run({ conclusion: "failure" }), REPO, "main")?.readyAt).toBeNull();
  });

  it("a link that isn't GitHub's is replaced by the run's own page", () => {
    expect(runToDeployment(run({ html_url: "javascript:alert(1)" }), REPO, "main")?.url).toBe("https://github.com/acme/shop/actions/runs/9001");
  });

  it("skipped runs and runs without a valid time are not deployments", () => {
    expect(runToDeployment(run({ conclusion: "skipped" }), REPO, "main")).toBeNull();
    expect(runToDeployment(run({ created_at: "not a date" }), REPO, "main")).toBeNull();
  });
});

describe("pickDeployWorkflow", () => {
  const wf = (path: string, name: string) => ({ path, name });
  it("picks the one workflow whose file name or name says deploy", () => {
    expect(pickDeployWorkflow([wf(".github/workflows/ci.yml", "CI"), wf(".github/workflows/release.yml", "Deploy to Fly")])).toBe(".github/workflows/release.yml");
    expect(pickDeployWorkflow([wf(".github/workflows/DEPLOY.yml", "Ship"), wf(".github/workflows/ci.yml", "CI")])).toBe(".github/workflows/DEPLOY.yml");
  });
  it("none → null", () => {
    expect(pickDeployWorkflow([wf(".github/workflows/ci.yml", "CI")])).toBeNull();
    expect(pickDeployWorkflow([])).toBeNull();
  });
  it("two → null (the owner picks)", () => {
    expect(pickDeployWorkflow([wf(".github/workflows/deploy.yml", "Deploy"), wf(".github/workflows/ci.yml", "CI and deploy preview")])).toBeNull();
  });
  it("GitHub's own dynamic workflows (Pages) don't count", () => {
    expect(pickDeployWorkflow([wf("dynamic/pages/pages-build-deployment", "pages-build-deployment"), wf(".github/workflows/deploy.yml", "Deploy")])).toBe(".github/workflows/deploy.yml");
  });
});

describe("eventShape", () => {
  const now = new Date("2026-12-15T10:30:00Z");
  const d = runToDeployment(run({ conclusion: "failure" }), REPO, "main")!;
  it("gives deploymentEvent the run in the Vercel deployment's shape", () => {
    expect(eventShape(d, null, now)).toMatchObject({ id: "gha:acme/shop:9001", state: "error", branch: "main", sha: d.commitSha, createdAt: d.createdAtProvider, readyAt: null });
  });
  it("a run started after the app's previous read is news, however long ago it finished", () => {
    expect(eventShape(d, new Date("2026-12-15T09:59:00Z"), now)).toMatchObject({ createdAt: now, readyAt: now });
    expect(eventShape(d, new Date("2026-12-15T10:01:00Z"), now)).toMatchObject({ createdAt: d.createdAtProvider });
  });
});

describe("workflowRuns / listWorkflows (GitHub, fetch injected)", () => {
  const answer = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
  it("reads the deploy workflow's 20 newest runs by its file name", async () => {
    const f = answer({ total_count: 1, workflow_runs: [run()] });
    const r = await workflowRuns("tok", REPO, ".github/workflows/deploy.yml", { fetch: f as unknown as typeof fetch });
    expect(r).toEqual({ ok: true, data: [run()] });
    expect(String((f.mock.calls[0] as unknown[])[0])).toBe("https://api.github.com/repos/acme/shop/actions/workflows/deploy.yml/runs?per_page=20");
  });
  it("a workflow GitHub doesn't have is `missing`", async () => {
    const r = await workflowRuns("tok", REPO, ".github/workflows/deploy.yml", { fetch: answer({ message: "Not Found" }, 404) as unknown as typeof fetch });
    expect(r).toMatchObject({ ok: false, kind: "missing" });
  });
  it("refuses a file or repository name it can't put in a URL, without calling GitHub", async () => {
    const f = answer({});
    expect(await workflowRuns("tok", REPO, ".github/workflows/../x.yml", { fetch: f as unknown as typeof fetch })).toMatchObject({ ok: false, kind: "format" });
    expect(await workflowRuns("tok", "not a repo", "deploy.yml", { fetch: f as unknown as typeof fetch })).toMatchObject({ ok: false, kind: "format" });
    expect(f).not.toHaveBeenCalled();
  });
  it("an answer in another shape is a format failure, never an empty list", async () => {
    expect(await workflowRuns("tok", REPO, "deploy.yml", { fetch: answer({ nope: 1 }) as unknown as typeof fetch })).toMatchObject({ ok: false, kind: "format" });
  });
  it("lists the repository's workflows", async () => {
    const f = answer({ total_count: 2, workflows: [{ id: 1, name: "CI", path: ".github/workflows/ci.yml", state: "active" }, { id: 2, name: "Deploy", path: ".github/workflows/deploy.yml", state: "active" }] });
    const r = await listWorkflows("tok", REPO, { fetch: f as unknown as typeof fetch });
    expect(r).toEqual({ ok: true, data: [{ path: ".github/workflows/ci.yml", name: "CI" }, { path: ".github/workflows/deploy.yml", name: "Deploy" }] });
    expect(String((f.mock.calls[0] as unknown[])[0])).toBe("https://api.github.com/repos/acme/shop/actions/workflows?per_page=100");
  });
});
