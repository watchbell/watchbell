import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "@/lib/action";

const APP = "11111111-1111-4111-8111-111111111111";
const member = { id: "mem-1", userId: "user-1", email: "op@example.com", role: "operator" as const };
const h = vi.hoisted(() => ({
  requireActionMember: vi.fn(), startAppDeploy: vi.fn(), deployState: vi.fn(), refreshAppDeploys: vi.fn(), recordAction: vi.fn(), limit: vi.fn(), after: vi.fn(), refresh: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ requireActionMember: h.requireActionMember }));
vi.mock("@/lib/deploy/dispatch", () => ({ startAppDeploy: h.startAppDeploy, deployState: h.deployState }));
vi.mock("@/lib/collector/actions-deploys", () => ({ refreshAppDeploys: h.refreshAppDeploys }));
vi.mock("@/lib/data/audit-db", () => ({ recordAction: h.recordAction }));
vi.mock("@/lib/rate-limit-db", () => ({ limit: h.limit }));
vi.mock("next/server", () => ({ after: h.after }));
vi.mock("next/cache", () => ({ refresh: h.refresh }));

import { readDeployState, startDeploy } from "./deploy-actions";

beforeEach(() => {
  vi.resetAllMocks();
  h.requireActionMember.mockResolvedValue(member);
  h.limit.mockResolvedValue({ allowed: true, retryAfter: 0 });
  h.recordAction.mockResolvedValue(undefined);
  h.refreshAppDeploys.mockResolvedValue([]);
  h.startAppDeploy.mockResolvedValue({ ok: true, app: "shop", repo: "acme/shop", workflow: "deploy.yml" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("startDeploy (Operator+)", () => {
  it("refuses a viewer before anything reaches GitHub", async () => {
    h.requireActionMember.mockRejectedValue(new AuthError("forbidden"));
    expect(await startDeploy(APP, "main")).toEqual({ ok: false, error: "You don't have permission to do that." });
    expect(h.requireActionMember).toHaveBeenCalledWith("operator");
    expect(h.startAppDeploy).not.toHaveBeenCalled();
    expect(h.after).not.toHaveBeenCalled();
  });

  it("refuses a malformed app id or branch", async () => {
    for (const [id, ref] of [["x", "main"], [APP, "a..b"], [APP, ""], [APP, 5 as unknown as string]]) {
      expect((await startDeploy(id, ref)).ok).toBe(false);
    }
    expect(h.startAppDeploy).not.toHaveBeenCalled();
  });

  it("refuses while a run is still queued or in progress: no audit, no re-read", async () => {
    h.startAppDeploy.mockResolvedValue({ ok: false, error: "A run of deploy.yml is still queued or in progress. Start the next deploy when it finishes." });
    expect(await startDeploy(APP, "main")).toEqual({ ok: false, error: "A run of deploy.yml is still queued or in progress. Start the next deploy when it finishes." });
    expect(h.recordAction).not.toHaveBeenCalled();
    expect(h.after).not.toHaveBeenCalled();
  });

  it("starts the deploy, audits it and reads the app's runs once ~10 s later", async () => {
    const r = await startDeploy(APP, "main");
    expect(r).toEqual({ ok: true, message: "Deploy of main started. Its run shows here in a few seconds." });
    expect(h.startAppDeploy).toHaveBeenCalledWith(APP, "main");
    expect(h.recordAction).toHaveBeenCalledWith({ kind: "ok", message: "Deploy started: shop main", resourceId: APP, actorUserId: "user-1" });
    expect(h.after).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    const job = (h.after.mock.calls[0][0] as () => Promise<void>)();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(h.refreshAppDeploys).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    await job;
    expect(h.refreshAppDeploys).toHaveBeenCalledTimes(1);
    expect(h.refreshAppDeploys).toHaveBeenCalledWith(APP);
  });

  it("a failed re-read stays quiet (logged without detail)", async () => {
    await startDeploy(APP, "main");
    h.refreshAppDeploys.mockRejectedValue(new Error("db down ghp_SECRET"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.useFakeTimers();
    const job = (h.after.mock.calls[0][0] as () => Promise<void>)();
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(job).resolves.toBeUndefined();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("ghp_");
    warn.mockRestore();
  });

  it("an audit that can't be written doesn't undo the started deploy", async () => {
    h.recordAction.mockRejectedValue(new Error("x"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await startDeploy(APP, "main")).ok).toBe(true);
    warn.mockRestore();
  });

  it("is limited by the write quota", async () => {
    h.limit.mockResolvedValue({ allowed: false, retryAfter: 120 });
    const r = await startDeploy(APP, "main");
    expect(r.ok).toBe(false);
    expect(h.startAppDeploy).not.toHaveBeenCalled();
  });

  it("is off in the demo: nothing reaches GitHub", async () => {
    vi.stubEnv("WATCHBELL_MODE", "demo");
    expect(await startDeploy(APP, "main")).toEqual({ ok: false, error: "Deploys are off in the demo." });
    expect(h.startAppDeploy).not.toHaveBeenCalled();
  });
});

// Task 9 ruling: the Deployments tab asks for the deploy state when it is shown (LazyDeployButton), not the page render.
describe("readDeployState (Operator+)", () => {
  const ds = { workflow: ".github/workflows/deploy.yml", canDispatch: false, why: "x", running: false, repo: "acme/shop", branches: ["main"] };
  it("answers the app's deploy state", async () => {
    h.deployState.mockResolvedValue(ds);
    expect(await readDeployState(APP)).toEqual({ ok: true, data: ds });
    expect(h.deployState).toHaveBeenCalledWith(APP);
    expect(h.recordAction).not.toHaveBeenCalled();
  });
  it("refuses a viewer and a malformed id before any GitHub read", async () => {
    expect((await readDeployState("x")).ok).toBe(false);
    h.requireActionMember.mockRejectedValue(new AuthError("forbidden"));
    expect(await readDeployState(APP)).toEqual({ ok: false, error: "You don't have permission to do that." });
    expect(h.deployState).not.toHaveBeenCalled();
  });
  it("runs in the demo too (deployState reads nothing from GitHub there)", async () => {
    vi.stubEnv("WATCHBELL_MODE", "demo");
    h.deployState.mockResolvedValue(ds);
    expect((await readDeployState(APP)).ok).toBe(true);
  });
});
