import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "@/lib/data/fake-db";
import type { GhRun } from "@/lib/providers/github";

const h = vi.hoisted(() => ({
  current: null as null | { db: () => unknown },
  write: { id: "acc-w", token: "ghp_WRITE1" } as { id: string; token: string } | null | "unreadable",
  read: { token: "ghp_READ1", accountId: "acc-r" } as { token: string; accountId: string } | { error: string },
  fileText: vi.fn(), runs: vi.fn(), workflowState: vi.fn(), dispatch: vi.fn(),
}));
vi.mock("@/db/client", () => ({ db: () => (h.current as { db: () => unknown }).db() }));
vi.mock("@/lib/data/deps-pr", () => ({ writeAccount: async () => h.write }));
vi.mock("@/lib/data/deps-db", () => ({ githubReadToken: async () => h.read }));
vi.mock("@/lib/providers/github", async (orig) => ({
  ...(await orig<typeof import("@/lib/providers/github")>()),
  fileText: (...a: unknown[]) => h.fileText(...a), workflowRuns: (...a: unknown[]) => h.runs(...a),
}));
vi.mock("@/lib/providers/github-write", async (orig) => ({
  ...(await orig<typeof import("@/lib/providers/github-write")>()),
  workflowState: (...a: unknown[]) => h.workflowState(...a), dispatchWorkflow: (...a: unknown[]) => h.dispatch(...a),
}));

import { DEPLOY_WHY, deployState, hasDispatchTrigger, startAppDeploy } from "./dispatch";

const APP = "11111111-1111-4111-8111-111111111111";
const appRow = (meta: Record<string, unknown> = { deployWorkflow: ".github/workflows/deploy.yml" }) => ({ name: "shop", meta, fullName: "acme/shop", defaultBranch: "main" });
const run = (o: Partial<GhRun>): GhRun => ({
  id: 1, status: "completed", conclusion: "success", event: "push", head_branch: "main", head_sha: "a".repeat(40), display_title: "Ship it",
  html_url: "https://github.com/acme/shop/actions/runs/1", created_at: "2026-12-15T10:25:00Z", updated_at: "2026-12-15T10:28:00Z", ...o,
});
const YAML = "name: Deploy\non:\n  push:\n    branches: [main]\n  workflow_dispatch:\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n";

beforeEach(() => {
  h.write = { id: "acc-w", token: "ghp_WRITE1" };
  h.read = { token: "ghp_READ1", accountId: "acc-r" };
  h.fileText.mockReset().mockResolvedValue({ ok: true, data: YAML });
  h.runs.mockReset().mockResolvedValue({ ok: true, data: [run({})] });
  h.workflowState.mockReset().mockResolvedValue({ ok: true, data: "active" });
  h.dispatch.mockReset().mockResolvedValue({ ok: true, data: true });
});
afterEach(() => vi.unstubAllEnvs());

describe("hasDispatchTrigger", () => {
  it("ignores comments", () => {
    expect(hasDispatchTrigger("# workflow_dispatch")).toBe(false);
    expect(hasDispatchTrigger("on:\n  push:\n    # workflow_dispatch:\n")).toBe(false);
    expect(hasDispatchTrigger("on:\n  push:\n# workflow_dispatch:\njobs: {}\n")).toBe(false);
    expect(hasDispatchTrigger("on: push # workflow_dispatch")).toBe(false);
  });
  it("finds workflow_dispatch under on:, in block, list and flow form", () => {
    expect(hasDispatchTrigger("on:\n  push:\n  workflow_dispatch:")).toBe(true);
    expect(hasDispatchTrigger("on: [push, workflow_dispatch]")).toBe(true);
    expect(hasDispatchTrigger("on: workflow_dispatch")).toBe(true);
    expect(hasDispatchTrigger("on: 'workflow_dispatch'")).toBe(true);
    expect(hasDispatchTrigger("on:\n  - push\n  - workflow_dispatch\n")).toBe(true);
    expect(hasDispatchTrigger("\"on\":\n  workflow_dispatch:\n    inputs:\n      env:\n        type: string\n")).toBe(true);
    expect(hasDispatchTrigger("on: { push: { branches: [main] }, workflow_dispatch: {} }")).toBe(true);
    expect(hasDispatchTrigger("on:\r\n  push:\r\n  workflow_dispatch:\r\n")).toBe(true);
    expect(hasDispatchTrigger(YAML)).toBe(true);
  });
  it("doesn't count it anywhere else, or in strings", () => {
    expect(hasDispatchTrigger("on:\n  push:\njobs:\n  a:\n    steps:\n      - run: echo \"workflow_dispatch\"\n")).toBe(false);
    expect(hasDispatchTrigger("on:\n  push:\n    branches: [\"workflow_dispatch\"]\n")).toBe(false);
    expect(hasDispatchTrigger("jobs:\n  workflow_dispatch:\n")).toBe(false);
    expect(hasDispatchTrigger("on: push\nworkflow_dispatch:\n")).toBe(false);
    expect(hasDispatchTrigger("on: [push, \"workflow_dispatch_x\"]")).toBe(false);
    expect(hasDispatchTrigger("")).toBe(false);
  });
});

describe("dispatchWorkflow (github-write)", () => {
  function recorder(answer: () => Response) {
    const seen: { url: string; method: string; body: unknown }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      seen.push({ url, method: String(init.method), body: init.body ? JSON.parse(String(init.body)) : null });
      return answer();
    }) as unknown as typeof globalThis.fetch;
    return { fetch, seen };
  }
  it("posts { ref } to the workflow's dispatches, by file name", async () => {
    const { dispatchWorkflow } = await vi.importActual<typeof import("@/lib/providers/github-write")>("@/lib/providers/github-write");
    const r = recorder(() => new Response(null, { status: 204 }));
    expect(await dispatchWorkflow("ghp_WRITE1", "acme/shop", ".github/workflows/deploy.yml", "main", { fetch: r.fetch })).toEqual({ ok: true, data: true });
    expect(r.seen).toEqual([{ url: "https://api.github.com/repos/acme/shop/actions/workflows/deploy.yml/dispatches", method: "POST", body: { ref: "main" } }]);
  });
  it("a 403 answers the why line, without the token; bad input never reaches GitHub", async () => {
    const { dispatchWorkflow } = await vi.importActual<typeof import("@/lib/providers/github-write")>("@/lib/providers/github-write");
    const denied = recorder(() => new Response(JSON.stringify({ message: "Resource not accessible by personal access token" }), { status: 403 }));
    const r = await dispatchWorkflow("ghp_WRITE1", "acme/shop", "deploy.yml", "main", { fetch: denied.fetch });
    expect(r).toMatchObject({ ok: false, kind: "scope", error: DEPLOY_WHY });
    expect(JSON.stringify(r)).not.toContain("ghp_");
    const never = recorder(() => new Response(null, { status: 204 }));
    for (const [repo, file, ref] of [["../x", "deploy.yml", "main"], ["acme/shop", "../deploy.yml", "main"], ["acme/shop", "deploy.sh", "main"], ["acme/shop", "deploy.yml", "a..b"], ["acme/shop", "deploy.yml", ""]]) {
      expect(await dispatchWorkflow("t", repo, file, ref, { fetch: never.fetch })).toMatchObject({ ok: false, kind: "format" });
    }
    expect(never.seen).toEqual([]);
  });
  it("workflowState reads the workflow with the PR-write token; a 403 answers the why line", async () => {
    const { workflowState } = await vi.importActual<typeof import("@/lib/providers/github-write")>("@/lib/providers/github-write");
    const ok = recorder(() => new Response(JSON.stringify({ id: 7, state: "active", path: ".github/workflows/deploy.yml" }), { status: 200 }));
    expect(await workflowState("t", "acme/shop", ".github/workflows/deploy.yml", { fetch: ok.fetch })).toEqual({ ok: true, data: "active" });
    expect(ok.seen[0]).toMatchObject({ url: "https://api.github.com/repos/acme/shop/actions/workflows/deploy.yml", method: "GET" });
    const denied = recorder(() => new Response("{}", { status: 403 }));
    expect(await workflowState("t", "acme/shop", "deploy.yml", { fetch: denied.fetch })).toMatchObject({ ok: false, kind: "scope", error: DEPLOY_WHY });
  });
});

describe("deployState", () => {
  it("can dispatch when the workflow has a workflow_dispatch trigger and the PR-write token can", async () => {
    h.current = fakeDb([[appRow()], [{ branch: "main", state: "ready", createdAt: new Date() }, { branch: "feature/x", state: "ready", createdAt: new Date() }]]);
    expect(await deployState(APP)).toEqual({ workflow: ".github/workflows/deploy.yml", canDispatch: true, why: null, running: false, repo: "acme/shop", branches: ["main", "feature/x"] });
    expect(h.workflowState).toHaveBeenCalledWith("ghp_WRITE1", "acme/shop", ".github/workflows/deploy.yml", expect.anything());
    expect(h.fileText).toHaveBeenCalledWith("ghp_READ1", "acme/shop", ".github/workflows/deploy.yml", "main", expect.any(Number), expect.anything());
  });
  it("without the PR-write token: the why line, no GitHub call", async () => {
    h.write = null;
    h.current = fakeDb([[appRow()], []]);
    expect(await deployState(APP)).toMatchObject({ canDispatch: false, why: DEPLOY_WHY, running: false });
    h.write = "unreadable";
    h.current = fakeDb([[appRow()], []]);
    expect(await deployState(APP)).toMatchObject({ canDispatch: false, why: DEPLOY_WHY });
    expect(h.workflowState).not.toHaveBeenCalled();
  });
  it("GitHub answering 403 gives the why line, no throw", async () => {
    h.workflowState.mockResolvedValue({ ok: false, kind: "scope", status: 403, error: DEPLOY_WHY });
    h.current = fakeDb([[appRow()], []]);
    expect(await deployState(APP)).toMatchObject({ workflow: ".github/workflows/deploy.yml", canDispatch: false, why: DEPLOY_WHY });
  });
  it("no workflow_dispatch trigger, a disabled workflow or an unreadable file: no button, no why line", async () => {
    h.fileText.mockResolvedValue({ ok: true, data: "on:\n  push:\n" });
    h.current = fakeDb([[appRow()], []]);
    expect(await deployState(APP)).toMatchObject({ canDispatch: false, why: null });
    h.fileText.mockResolvedValue({ ok: true, data: YAML });
    h.workflowState.mockResolvedValue({ ok: true, data: "disabled_manually" });
    h.current = fakeDb([[appRow()], []]);
    expect(await deployState(APP)).toMatchObject({ canDispatch: false, why: null });
    h.workflowState.mockResolvedValue({ ok: true, data: "active" });
    h.fileText.mockResolvedValue({ ok: false, kind: "transient", error: "Couldn't reach GitHub." });
    h.current = fakeDb([[appRow()], []]);
    expect(await deployState(APP)).toMatchObject({ canDispatch: false, why: null });
  });
  it("running: a stored GitHub Actions row still building", async () => {
    h.current = fakeDb([[appRow()], [{ branch: "main", state: "building", createdAt: new Date() }]]);
    expect(await deployState(APP)).toMatchObject({ running: true, canDispatch: true });
  });
  it("no workflow or no linked repository: nothing to show, no GitHub call", async () => {
    h.current = fakeDb([[appRow({})], []]);
    expect(await deployState(APP)).toEqual({ workflow: null, canDispatch: false, why: null, running: false, repo: "acme/shop", branches: ["main"] });
    h.current = fakeDb([[]]);
    expect(await deployState(APP)).toEqual({ workflow: null, canDispatch: false, why: null, running: false, repo: null, branches: [] });
    expect(h.workflowState).not.toHaveBeenCalled();
    expect(h.fileText).not.toHaveBeenCalled();
  });
  it("the workflow file is read with the read-only token only; without it, no read and no button (never the PR-write token)", async () => {
    h.read = { error: "GitHub isn't connected." };
    h.current = fakeDb([[appRow()], []]);
    expect(await deployState(APP)).toMatchObject({ canDispatch: false });
    expect(h.fileText).not.toHaveBeenCalled();
    expect(h.fileText.mock.calls.every((c) => c[0] !== "ghp_WRITE1")).toBe(true);
  });
  it("demo mode never reaches GitHub", async () => {
    vi.stubEnv("WATCHBELL_MODE", "demo");
    h.current = fakeDb([[appRow()], []]);
    expect(await deployState(APP)).toMatchObject({ workflow: ".github/workflows/deploy.yml", why: null });
    expect(h.workflowState).not.toHaveBeenCalled();
    expect(h.fileText).not.toHaveBeenCalled();
  });
});

describe("startAppDeploy", () => {
  it("dispatches the workflow on the branch with the PR-write token", async () => {
    h.current = fakeDb([[appRow()]]);
    expect(await startAppDeploy(APP, "main")).toEqual({ ok: true, app: "shop", repo: "acme/shop", workflow: "deploy.yml" });
    // The busy check reads with the read-only token; the PR-write token only dispatches.
    expect(h.runs).toHaveBeenCalledWith("ghp_READ1", "acme/shop", ".github/workflows/deploy.yml", expect.anything());
    expect(h.dispatch).toHaveBeenCalledWith("ghp_WRITE1", "acme/shop", ".github/workflows/deploy.yml", "main", expect.anything());
  });
  it("without the read-only token the stored runs decide; the PR-write token never reads runs", async () => {
    h.read = { error: "GitHub isn't connected." };
    h.current = fakeDb([[appRow()], [{ id: "gha:acme/shop:9" }]]);
    expect((await startAppDeploy(APP, "main")).ok).toBe(false);
    h.current = fakeDb([[appRow()], []]);
    expect((await startAppDeploy(APP, "main")).ok).toBe(true);
    expect(h.runs).not.toHaveBeenCalled();
  });
  it("refuses while a run of that workflow is queued or in progress", async () => {
    for (const status of ["queued", "in_progress", "waiting", "pending", "requested"]) {
      h.runs.mockResolvedValue({ ok: true, data: [run({ status, conclusion: null })] });
      h.current = fakeDb([[appRow()]]);
      const r = await startAppDeploy(APP, "main");
      expect(r).toEqual({ ok: false, error: "A run of deploy.yml is still queued or in progress. Start the next deploy when it finishes." });
    }
    expect(h.dispatch).not.toHaveBeenCalled();
  });
  it("when the runs can't be read, a stored building row refuses too", async () => {
    h.runs.mockResolvedValue({ ok: false, kind: "transient", error: "Couldn't reach GitHub." });
    h.current = fakeDb([[appRow()], [{ id: "gha:acme/shop:9" }]]);
    expect((await startAppDeploy(APP, "main")).ok).toBe(false);
    expect(h.dispatch).not.toHaveBeenCalled();
    h.current = fakeDb([[appRow()], []]);
    expect((await startAppDeploy(APP, "main")).ok).toBe(true);
  });
  it("without the token, or on a 403: the why line; nothing is dispatched without a workflow", async () => {
    h.write = null;
    h.current = fakeDb([[appRow()]]);
    expect(await startAppDeploy(APP, "main")).toEqual({ ok: false, error: `${DEPLOY_WHY}.` });
    h.write = { id: "acc-w", token: "ghp_WRITE1" };
    // A 403 on the read-only token's run read isn't the PR-write token's permission: the stored runs decide.
    h.runs.mockResolvedValue({ ok: false, kind: "scope", status: 403, error: "This token can't read that (403)." });
    h.current = fakeDb([[appRow()], []]);
    expect((await startAppDeploy(APP, "main")).ok).toBe(true);
    h.dispatch.mockClear();
    h.runs.mockResolvedValue({ ok: true, data: [] });
    h.dispatch.mockResolvedValue({ ok: false, kind: "scope", status: 403, error: DEPLOY_WHY });
    h.current = fakeDb([[appRow()]]);
    expect(await startAppDeploy(APP, "main")).toEqual({ ok: false, error: `${DEPLOY_WHY}.` });
    h.dispatch.mockClear();
    h.current = fakeDb([[appRow({})]]);
    expect((await startAppDeploy(APP, "main")).ok).toBe(false);
    h.current = fakeDb([[]]);
    expect((await startAppDeploy(APP, "main")).ok).toBe(false);
    expect(h.dispatch).not.toHaveBeenCalled();
  });
});

