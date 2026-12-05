import { describe, expect, it } from "vitest";
import { STEP_TITLES, transitiveSteps, type StepsInput, type StepsPr } from "./transitive-steps";

const now = new Date("2026-12-04T13:00:00Z");
const base: StepsInput = { pending: null, pr: null, outcome: null, actionsRepo: "acme/acme-actions", repoFullName: "acme/acme-notes", now };
const pr = (o: Partial<StepsPr> = {}): StepsPr => ({
  number: 14, branch: "watchpost/deps-556297ee", packages: ["cross-spawn", "glob", "minimatch"], stage: "checks", stageText: "PR #14: waiting for CI",
  openedAt: new Date("2026-12-04T12:55:00Z"), previewReadyAt: null, finishedAt: null, ...o,
});
const states = (i: StepsInput) => transitiveSteps(i)?.steps.map((s) => s.state);
const pending = { at: "2026-12-04T12:52:00Z", names: ["cross-spawn", "glob", "minimatch"] };

describe("transitiveSteps", () => {
  it("has the eight titles in order", () => {
    const p = transitiveSteps({ ...base, pending });
    expect(p?.steps.map((s) => s.title)).toEqual([
      "Asked GitHub Actions", "GitHub Actions updates the lockfile", "Lockfile pushed", "Pull request opened",
      "Checks", "Vercel preview", "Smoke test", "Ready to merge",
    ]);
    expect(p?.steps.map((s) => s.title)).toEqual(Object.values(STEP_TITLES));
  });

  it("a pending request: step 1 done, step 2 running, with the runs link", () => {
    const p = transitiveSteps({ ...base, pending });
    expect(p?.state).toBe("running");
    expect(states({ ...base, pending })).toEqual(["done", "now", "todo", "todo", "todo", "todo", "todo", "todo"]);
    expect(p?.steps[0].detail).toBe("3 packages: cross-spawn, glob, minimatch");
    expect(p?.steps[0].at?.toISOString()).toBe("2026-12-04T12:52:00.000Z");
    expect(p?.steps[1].link).toEqual({ href: "https://github.com/acme/acme-actions/actions", label: "Runs in acme/acme-actions" });
    expect(p?.headline).toBe("Step 2 of 8 · GitHub Actions updates the lockfile");
    expect(p?.done).toBe(1);
  });

  it("names at most three packages", () => {
    const p = transitiveSteps({ ...base, pending: { at: pending.at, names: ["a", "b", "c", "d", "e"] } });
    expect(p?.steps[0].detail).toBe("5 packages: a, b, c…");
    expect(transitiveSteps({ ...base, pending: { at: pending.at, names: ["a"] } })?.steps[0].detail).toBe("1 package: a");
  });

  it("a new request beats an older finished PR", () => {
    const p = transitiveSteps({ ...base, pending, pr: pr({ stage: "merged", finishedAt: new Date("2026-12-04T10:00:00Z") }) });
    expect(p?.state).toBe("running");
    expect(p?.steps.map((s) => s.state)).toEqual(["done", "now", "todo", "todo", "todo", "todo", "todo", "todo"]);
  });

  it("no actions repository: no runs link", () => {
    expect(transitiveSteps({ ...base, actionsRepo: null, pending })?.steps[1].link).toBeNull();
  });

  it("an unparseable pending time is ignored", () => {
    expect(transitiveSteps({ ...base, pending: { at: "x", names: ["a"] } })).toBeNull();
  });

  it("nothing at all shows nothing", () => {
    expect(transitiveSteps(base)).toBeNull();
  });

  it("Actions didn't push: step 2 red with the outcome text and the runs link", () => {
    const text = "GitHub Actions didn't push a change (nothing to update, or the run failed: see the actions repository's runs).";
    const p = transitiveSteps({ ...base, outcome: { at: new Date("2026-12-04T12:40:00Z"), text, kind: "no-push" } });
    expect(p?.state).toBe("stopped");
    expect(states({ ...base, outcome: { at: new Date("2026-12-04T12:40:00Z"), text, kind: "no-push" } })).toEqual(["done", "failed", "todo", "todo", "todo", "todo", "todo", "todo"]);
    expect(p?.steps[1].detail).toBe(text);
    expect(p?.steps[1].link?.href).toBe("https://github.com/acme/acme-actions/actions");
    expect(p?.headline).toBe("Stopped at GitHub Actions updates the lockfile");
  });

  it("an outcome without a kind (written by 1.8.8) stops at step 2", () => {
    expect(states({ ...base, outcome: { at: new Date("2026-12-04T12:40:00Z"), text: "old" } })?.[1]).toBe("failed");
  });

  it("an expired request stops at step 2", () => {
    expect(states({ ...base, outcome: { at: new Date("2026-12-04T12:40:00Z"), text: "x", kind: "expired" } })?.[1]).toBe("failed");
  });

  it("GitHub refused the PR: step 4 red, 1–3 done", () => {
    expect(states({ ...base, outcome: { at: new Date("2026-12-04T12:40:00Z"), text: "GitHub refused the pull request: x", kind: "refused" } }))
      .toEqual(["done", "done", "done", "failed", "todo", "todo", "todo", "todo"]);
  });

  it("nothing to change: step 3 yellow", () => {
    const p = transitiveSteps({ ...base, outcome: { at: new Date("2026-12-04T12:40:00Z"), text: "Nothing to change: …", kind: "nothing" } });
    expect(p?.state).toBe("nothing");
    expect(p?.headline).toBe("Nothing to change");
    expect(p?.steps.map((s) => s.state)).toEqual(["done", "done", "soft", "todo", "todo", "todo", "todo", "todo"]);
  });

  it("an outcome older than a day shows nothing", () => {
    expect(transitiveSteps({ ...base, outcome: { at: new Date("2026-12-02T12:00:00Z"), text: "x", kind: "no-push" } })).toBeNull();
  });

  it("an outcome older than the newest PR loses to the PR", () => {
    const p = transitiveSteps({ ...base, outcome: { at: new Date("2026-12-04T12:00:00Z"), text: "x", kind: "no-push" }, pr: pr() });
    expect(p?.state).toBe("running");
    expect(p?.steps[4].state).toBe("now");
  });

  it("a stop newer than the PR wins", () => {
    const p = transitiveSteps({ ...base, outcome: { at: new Date("2026-12-04T12:58:00Z"), text: "x", kind: "no-push" }, pr: pr({ stage: "merged", finishedAt: new Date("2026-12-04T12:57:00Z") }) });
    expect(p?.state).toBe("stopped");
  });

  it("an opened outcome shows the PR", () => {
    const p = transitiveSteps({ ...base, outcome: { at: new Date("2026-12-04T12:55:00Z"), text: "Pull request #14 opened", pr: 14, kind: "opened" }, pr: pr() });
    expect(p?.steps[4].state).toBe("now");
  });

  it("the PR in checks: 1–4 done, checks running, PR details", () => {
    const p = transitiveSteps({ ...base, pr: pr() });
    expect(p?.steps.map((s) => s.state)).toEqual(["done", "done", "done", "done", "now", "todo", "todo", "todo"]);
    expect(p?.steps[2].detail).toBe("watchpost/deps-556297ee");
    expect(p?.steps[3].detail).toBe("#14 · 3 packages fixed");
    expect(p?.steps[3].at?.toISOString()).toBe("2026-12-04T12:55:00.000Z");
    expect(p?.steps[3].link).toEqual({ href: "https://github.com/acme/acme-notes/pull/14", label: "Open PR" });
    expect(p?.headline).toBe("Step 5 of 8 · Checks");
  });

  it("preview and smoke stages", () => {
    expect(states({ ...base, pr: pr({ stage: "preview" }) })).toEqual(["done", "done", "done", "done", "done", "now", "todo", "todo"]);
    const ready = new Date("2026-12-04T12:58:00Z");
    const p = transitiveSteps({ ...base, pr: pr({ stage: "smoke", previewReadyAt: ready }) });
    expect(p?.steps.map((s) => s.state)).toEqual(["done", "done", "done", "done", "done", "done", "now", "todo"]);
    expect(p?.steps[5].at).toEqual(ready);
  });

  it("ready to merge: step 8 waits for the owner, with the merge link", () => {
    const p = transitiveSteps({ ...base, pr: pr({ stage: "ready-manual", finishedAt: new Date("2026-12-04T12:59:00Z") }) });
    expect(p?.state).toBe("ready");
    expect(p?.headline).toBe("Ready to merge");
    expect(p?.steps.map((s) => s.state)).toEqual(["done", "done", "done", "done", "done", "done", "done", "now"]);
    expect(p?.steps[7].detail).toBe("Watchbell never merges a transitive fix. Merge it on GitHub.");
    expect(p?.steps[7].link).toEqual({ href: "https://github.com/acme/acme-notes/pull/14", label: "Merge on GitHub" });
  });

  it("merged: all done", () => {
    const p = transitiveSteps({ ...base, pr: pr({ stage: "merged", finishedAt: new Date("2026-12-04T12:59:00Z") }) });
    expect(p?.state).toBe("merged");
    expect(p?.headline).toBe("Merged");
    expect(p?.done).toBe(8);
  });

  it("a smoke failure turns step 7 red with the reason", () => {
    const p = transitiveSteps({ ...base, pr: pr({ stage: "failed", stageText: "PR #14: needs a look ⚠️ — preview smoke test failed: / answered 500", finishedAt: now }) });
    expect(p?.state).toBe("stopped");
    expect(p?.steps.map((s) => s.state)).toEqual(["done", "done", "done", "done", "done", "done", "failed", "todo"]);
    expect(p?.steps[6].detail).toBe("preview smoke test failed: / answered 500");
    expect(p?.headline).toBe("Stopped at Smoke test");
  });

  it("a preview failure turns step 6 red; CI and timeouts on checks turn step 5 red", () => {
    expect(states({ ...base, pr: pr({ stage: "failed", stageText: "PR #14: needs a look ⚠️ — Vercel preview failed", finishedAt: now }) })?.[5]).toBe("failed");
    expect(states({ ...base, pr: pr({ stage: "timeout", stageText: "PR #14: needs a look ⚠️ — preview not ready within 45 minutes", finishedAt: now }) })?.[5]).toBe("failed");
    expect(states({ ...base, pr: pr({ stage: "failed", stageText: "PR #14: needs a look ⚠️ — CI failed", finishedAt: now }) })?.[4]).toBe("failed");
    expect(states({ ...base, pr: pr({ stage: "failed", stageText: null, finishedAt: now }) })?.[4]).toBe("failed");
  });

  it("closed on GitHub: yellow on the step it was at", () => {
    const p = transitiveSteps({ ...base, pr: pr({ stage: "closed", finishedAt: now }) });
    expect(p?.steps[4]).toMatchObject({ state: "soft", detail: "Closed on GitHub" });
    expect(states({ ...base, pr: pr({ stage: "closed", previewReadyAt: now, finishedAt: now }) })?.[6]).toBe("soft");
  });

  it("a merged PR from two days ago shows nothing; an open one from two days ago still shows", () => {
    const old = new Date("2026-12-02T10:00:00Z");
    expect(transitiveSteps({ ...base, pr: pr({ stage: "merged", openedAt: old, finishedAt: old }) })).toBeNull();
    expect(transitiveSteps({ ...base, pr: pr({ stage: "checks", openedAt: old }) })?.state).toBe("running");
  });
});

describe("transitiveSteps, final review fixes (1.8.9)", () => {
  const stop = (reason: string, o: Partial<StepsPr> = {}) => transitiveSteps({ ...base, pr: pr({ stage: "failed", stageText: `PR #14: needs a look ⚠️ — ${reason}`, finishedAt: now, ...o }) });
  const red = (p: ReturnType<typeof transitiveSteps>) => p?.steps.find((s) => s.state === "failed")?.key;

  it("I1: each real watcher reason turns its own step red", () => {
    expect(red(stop("Vercel canceled the preview (an Ignored Build Step that skips previews does this), so the update wasn't smoke-tested; check it and merge by hand"))).toBe("preview");
    expect(red(stop("preview not ready within 45 minutes"))).toBe("preview");
    expect(red(stop("Vercel preview failed"))).toBe("preview");
    expect(red(stop("preview smoke test failed: / answered 500"))).toBe("smoke");
    expect(red(stop("preview smoke test not finished within 45 minutes"))).toBe("smoke");
    expect(red(stop("the PR's base changed to preview"))).toBe("checks");
    expect(red(stop("CI failed"))).toBe("checks");
    expect(red(stop("conflicts with the main branch"))).toBe("checks");
    expect(red(stop("CI not finished within 45 minutes"))).toBe("checks");
  });

  it("I1: a stop after everything passed (production can't be confirmed) is red on Ready to merge, not on Checks", () => {
    const p = stop("Vercel didn't say which deployment is live for 45 minutes, so Watchbell can't confirm what production is built from. Check it, then merge yourself", { previewReadyAt: now });
    expect(red(p)).toBe("ready");
    expect(p?.steps.slice(0, 7).every((s) => s.state === "done")).toBe(true);
    expect(red(stop("something new", { previewReadyAt: null }))).toBe("checks");
  });

  it("I2: a newer request's stop wins over a PR the watcher marked closed later", () => {
    const p = transitiveSteps({
      ...base,
      pr: pr({ stage: "closed", openedAt: new Date("2026-12-04T11:00:00Z"), finishedAt: new Date("2026-12-04T12:08:00Z") }),
      outcome: { at: new Date("2026-12-04T12:06:00Z"), kind: "nothing", text: "Nothing to change" },
    });
    expect(p?.state).toBe("nothing");
  });

  it("re-graded minor 1: an open PR beats a later outcome (a late push of an older request)", () => {
    const p = transitiveSteps({ ...base, pr: pr({ stage: "checks" }), outcome: { at: new Date("2026-12-04T12:59:00Z"), kind: "no-push", text: "GitHub Actions pushed after the wait; Watchbell deleted the branch." } });
    expect(p?.state).toBe("running");
    expect(p?.steps[4].state).toBe("now");
  });
});

describe("transitiveSteps, deferred minors (1.8.9)", () => {
  it("M8: the running step shows the watcher's reason when it has one", () => {
    const p = transitiveSteps({ ...base, pr: pr({ stage: "checks", stageText: "PR #14: waiting for CI — new commit on the PR branch, checking again" }) });
    expect(p?.steps[4].detail).toBe("new commit on the PR branch, checking again");
    expect(transitiveSteps({ ...base, pr: pr() })?.steps[4].detail).toBeNull();
  });
});
