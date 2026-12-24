import { readFileSync } from "node:fs";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deployments, resources } from "@/db/schema";
import { fakeDb, payloadOf } from "@/lib/data/fake-db";
import type { GhRun } from "@/lib/providers/github";

const h = vi.hoisted(() => ({
  current: null as null | { db: () => unknown },
  token: { token: "ghp_SECRET1", accountId: "acc" } as { token: string; accountId: string } | { error: string },
  runs: vi.fn(), list: vi.fn(), events: vi.fn(), flags: vi.fn(),
}));
vi.mock("@/db/client", () => ({ db: () => (h.current as { db: () => unknown }).db() }));
vi.mock("next/cache", () => ({ revalidateTag: vi.fn(), updateTag: vi.fn() }));
vi.mock("@/lib/data/deps-db", () => ({ githubReadToken: async () => h.token }));
vi.mock("@/lib/data/events-write", () => ({ recordEvents: (...a: unknown[]) => h.events(...a) }));
vi.mock("./run", () => ({ updateCurrentFlags: (...a: unknown[]) => h.flags(...a) }));
vi.mock("@/lib/providers/github", async (orig) => ({
  ...(await orig<typeof import("@/lib/providers/github")>()),
  workflowRuns: (...a: unknown[]) => h.runs(...a), listWorkflows: (...a: unknown[]) => h.list(...a),
}));

import { refreshAppDeploys, taskActionsDeploys } from "./actions-deploys";

const dialect = new PgDialect();
const render = (q: unknown) => dialect.sqlToQuery(q as Parameters<PgDialect["sqlToQuery"]>[0]);

const APP = "11111111-1111-4111-8111-111111111111";
const now = new Date("2026-12-15T10:30:00Z");
const later = () => Date.now() + 60_000;
const app = (meta: Record<string, unknown>) => ({ id: APP, meta: { url: "https://shop.example.com", ...meta }, fullName: "acme/shop", defaultBranch: "main" });
const run = (o: Partial<GhRun>): GhRun => ({
  id: 1, status: "completed", conclusion: "success", event: "push", head_branch: "main", head_sha: "abcdef1234567890abcdef1234567890abcdef12",
  display_title: "Ship it", html_url: "https://github.com/acme/shop/actions/runs/1", created_at: "2026-12-15T10:25:00Z", updated_at: "2026-12-15T10:28:00Z", ...o,
});

beforeEach(() => {
  h.token = { token: "ghp_SECRET1", accountId: "acc" };
  h.runs.mockReset();
  h.list.mockReset();
  h.events.mockReset().mockResolvedValue(undefined);
  h.flags.mockReset().mockResolvedValue(undefined);
});

describe("taskActionsDeploys", () => {
  it("writes the runs and a Deployment failed / Deployment canceled event; pull-request runs don't count", async () => {
    h.runs.mockResolvedValue({ ok: true, data: [
      run({ id: 3, conclusion: "failure" }),
      run({ id: 2, conclusion: "cancelled", head_branch: "feature/x" }),
      run({ id: 1, event: "pull_request" }),
    ] });
    const ready = [{ resourceId: APP, id: "gha:acme/shop:0", createdAt: new Date("2026-12-14T10:00:00Z") }];
    const f = fakeDb([[app({ deployWorkflow: ".github/workflows/deploy.yml" })], [], ready]);
    h.current = f;
    const errors: string[] = [];
    expect(await taskActionsDeploys(now, later(), errors)).toBe(2);
    expect(errors).toEqual([]);
    expect(h.runs).toHaveBeenCalledWith("ghp_SECRET1", "acme/shop", ".github/workflows/deploy.yml", expect.anything());
    const rows = f.writes.filter((w) => w.table === deployments).map((w) => payloadOf(w.calls));
    expect(rows).toEqual([
      expect.objectContaining({ resourceId: APP, externalId: "gha:acme/shop:3", state: "error", target: "production", source: "github-actions" }),
      expect.objectContaining({ resourceId: APP, externalId: "gha:acme/shop:2", state: "canceled", target: "preview", branch: "feature/x" }),
    ]);
    const evs = (h.events.mock.calls.flatMap((c) => c[0] as unknown[])).filter(Boolean);
    expect(evs).toEqual([
      expect.objectContaining({ resourceId: APP, type: "deployment", kind: "fail", message: "Deployment failed" }),
      expect.objectContaining({ resourceId: APP, type: "deployment", kind: "off", message: "Deployment canceled" }),
    ]);
    // is_current: the newest READY production row of the app, through the Vercel task's own flag update.
    expect(h.flags).toHaveBeenCalledWith([{ id: APP, externalId: null }], ready, new Map(), expect.objectContaining({ now }));
    // when the app was read, for oldest-read-first
    const meta = f.writes.find((w) => w.table === resources)!;
    expect(JSON.stringify(render(payloadOf(meta.calls)!.meta).params)).toContain("deployReadAt");
  });

  it("an unchanged run is not written again and gives no event", async () => {
    h.runs.mockResolvedValue({ ok: true, data: [run({ id: 5 })] });
    const stored = {
      externalId: "gha:acme/shop:5", state: "ready", target: "production", branch: "main", commitSha: "abcdef1234567890abcdef1234567890abcdef12", commitMessage: "Ship it",
      source: "github-actions", url: "https://github.com/acme/shop/actions/runs/1", buildingAt: new Date("2026-12-15T10:25:00Z"), readyAt: new Date("2026-12-15T10:28:00Z"),
    };
    const f = fakeDb([[app({ deployWorkflow: "deploy.yml" })], [stored], []]);
    h.current = f;
    expect(await taskActionsDeploys(now, later(), [])).toBe(0);
    expect(f.writes.filter((w) => w.table === deployments)).toHaveLength(0);
    expect((h.events.mock.calls.flatMap((c) => c[0] as unknown[])).filter(Boolean)).toEqual([]);
  });

  it("a stored workflow GitHub answers 404 for is cleared; old rows are kept and there is no event", async () => {
    h.runs.mockResolvedValue({ ok: false, kind: "missing", status: 404, error: "GitHub doesn't show this to the token (404)." });
    const f = fakeDb([[app({ deployWorkflow: ".github/workflows/old-deploy.yml" })], []]);
    h.current = f;
    const errors: string[] = [];
    await taskActionsDeploys(now, later(), errors);
    expect(f.writes.filter((w) => w.kind === "delete" || w.table === deployments)).toHaveLength(0);
    const meta = render(payloadOf(f.writes.find((w) => w.table === resources)!.calls)!.meta);
    expect(meta.sql).toContain("- 'deployWorkflow'");
    expect((h.events.mock.calls.flatMap((c) => c[0] as unknown[])).filter(Boolean)).toEqual([]);
    expect(h.flags).not.toHaveBeenCalled();
  });

  it("an app without a deploy workflow gets one picked and stored; its runs are read on the next run (one GitHub call per app)", async () => {
    h.list.mockResolvedValue({ ok: true, data: [{ path: ".github/workflows/ci.yml", name: "CI" }, { path: ".github/workflows/deploy.yml", name: "Deploy" }] });
    const f = fakeDb([[app({})]]);
    h.current = f;
    await taskActionsDeploys(now, later(), []);
    expect(h.list).toHaveBeenCalledWith("ghp_SECRET1", "acme/shop", expect.anything());
    expect(h.runs).not.toHaveBeenCalled();
    const meta = render(payloadOf(f.writes.find((w) => w.table === resources)!.calls)!.meta);
    expect(JSON.stringify(meta.params)).toContain(".github/workflows/deploy.yml");
  });

  it("reads apps added by address with a repository, oldest read first", async () => {
    const f = fakeDb([[]]);
    h.current = f;
    expect(await taskActionsDeploys(now, later(), [])).toBe(0);
    const q = f.queries[0];
    const order = render(q.find((c) => c.method === "orderBy")!.args[0]).sql;
    expect(order).toContain("deployReadAt");
    expect(order).toContain("nulls first");
    expect(q.filter((c) => c.method === "innerJoin")).toHaveLength(3);
  });

  it("stops before the deadline with an error line, and without GitHub calls", async () => {
    h.current = fakeDb([[app({ deployWorkflow: "deploy.yml" })]]);
    const errors: string[] = [];
    await taskActionsDeploys(now, Date.now() - 1, errors);
    expect(h.runs).not.toHaveBeenCalled();
    expect(errors).toEqual([expect.stringMatching(/^actions-deploys: 1 apps? skipped, time budget used/)]);
  });

  it("GitHub timing out on every call: the step stops after two in a row, within its own slice, and leaves the run's budget to later tasks", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const apps = Array.from({ length: 10 }, (_, i) => ({ ...app({ deployWorkflow: "deploy.yml" }), id: `app-${i}`, fullName: `acme/app${i}` }));
      // Each call takes its whole timeout, then GitHub "didn't answer".
      h.runs.mockImplementation(async (_t: string, _r: string, _w: string, opts: { timeoutMs: number }) => {
        vi.setSystemTime(Date.now() + opts.timeoutMs);
        return { ok: false, kind: "transient", error: "GitHub didn't answer within 5 seconds." };
      });
      h.current = fakeDb([apps]);
      const start = Date.now();
      const deadline = start + 20_000; // the collector's whole 20 s budget
      const errors: string[] = [];
      await taskActionsDeploys(now, deadline, errors);
      expect(h.runs).toHaveBeenCalledTimes(2);
      expect(Date.now() - start).toBeLessThanOrEqual(6_000); // its own slice, not the run's budget
      expect(deadline - Date.now()).toBeGreaterThanOrEqual(14_000); // left for the later tasks
      expect(errors.at(-1)).toMatch(/^actions-deploys: GitHub didn't answer twice in a row; 8 apps wait for the next run\.$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a slow but answering GitHub: the step ends at its slice even with apps left (oldest read first, no error line)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const apps = Array.from({ length: 10 }, (_, i) => ({ ...app({ deployWorkflow: "deploy.yml" }), id: `app-${i}`, fullName: `acme/app${i}` }));
      h.runs.mockImplementation(async () => {
        vi.setSystemTime(Date.now() + 2_000);
        return { ok: true, data: [] };
      });
      h.current = fakeDb([apps, [], [], [], [], [], [], [], [], [], [], []]);
      const start = Date.now();
      const errors: string[] = [];
      await taskActionsDeploys(now, start + 20_000, errors);
      expect(h.runs.mock.calls.length).toBeLessThan(10);
      expect(h.runs.mock.calls[0][1]).toBe("acme/app0");
      expect(Date.now() - start).toBeLessThanOrEqual(6_000);
      expect(errors).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("no GitHub token: one error line, nothing read", async () => {
    h.token = { error: "GitHub isn't connected." };
    h.current = fakeDb([[app({ deployWorkflow: "deploy.yml" })]]);
    const errors: string[] = [];
    expect(await taskActionsDeploys(now, later(), errors)).toBe(0);
    expect(errors).toEqual(["actions-deploys: GitHub isn't connected."]);
    expect(h.runs).not.toHaveBeenCalled();
  });

  it("another failure is an error line naming the repository, never the token", async () => {
    h.runs.mockResolvedValue({ ok: false, kind: "scope", status: 403, error: "This token can't read that (403)." });
    h.current = fakeDb([[app({ deployWorkflow: "deploy.yml" })], []]);
    const errors: string[] = [];
    await taskActionsDeploys(now, later(), errors);
    expect(errors).toEqual(["actions-deploys/acme/shop: This token can't read that (403)."]);
    expect(errors.join()).not.toContain("ghp_SECRET1");
  });

  it("runCollector reads them in the vercel task, after taskVercel and also when it threw", () => {
    const src = readFileSync(new URL("./run.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    const at = src.indexOf('if (task === "vercel") {');
    const block = src.slice(at, src.indexOf("\n      }\n", at));
    expect(at).toBeGreaterThan(0);
    expect(block).toMatch(/try \{\s*await taskVercel\([^;]*;\s*\} finally \{[\s\S]*await taskActionsDeploys\(new Date\(\), workDeadline, errors, parseAfterDeploy\(afterDeploy\)\);/);
  });
});

describe("refreshAppDeploys (Task 9: one app, ~10 s after a deploy was started)", () => {
  it("reads only that app's runs and writes them like the collector does", async () => {
    h.runs.mockResolvedValue({ ok: true, data: [run({ id: 8, status: "queued", conclusion: null, event: "workflow_dispatch" })] });
    const f = fakeDb([[app({ deployWorkflow: ".github/workflows/deploy.yml" })], [], [{ value: null }], []]);
    h.current = f;
    expect(await refreshAppDeploys(APP, now)).toEqual([]);
    expect(h.runs).toHaveBeenCalledTimes(1);
    expect(h.list).not.toHaveBeenCalled();
    const where = render(f.queries[0].find((c) => c.method === "where")!.args[0]);
    expect(where.params).toContain(APP);
    const rows = f.writes.filter((w) => w.table === deployments).map((w) => payloadOf(w.calls));
    expect(rows).toEqual([expect.objectContaining({ resourceId: APP, externalId: "gha:acme/shop:8", state: "building" })]);
    expect(h.flags).toHaveBeenCalledWith([{ id: APP, externalId: null }], [], new Map(), expect.objectContaining({ now }));
  });

  it("an app without a deploy workflow, or gone, isn't read", async () => {
    h.current = fakeDb([[app({})]]);
    await refreshAppDeploys(APP, now);
    h.current = fakeDb([[]]);
    await refreshAppDeploys(APP, now);
    expect(h.runs).not.toHaveBeenCalled();
    expect(h.list).not.toHaveBeenCalled();
  });

  it("answers its error lines, never the token", async () => {
    h.runs.mockResolvedValue({ ok: false, kind: "transient", error: "Couldn't reach GitHub." });
    h.current = fakeDb([[app({ deployWorkflow: "deploy.yml" })]]);
    const errors = await refreshAppDeploys(APP, now);
    expect(errors).toEqual(["actions-deploys/acme/shop: Couldn't reach GitHub."]);
    expect(errors.join()).not.toContain("ghp_SECRET1");
  });
});
