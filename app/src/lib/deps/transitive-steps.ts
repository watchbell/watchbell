import { OPEN_STAGES, type PrStage } from "@/lib/deps/pr-watch";

// Watchbell 1.8.9 (owner 4 Dec): the transitive fix's progress on the Dependencies card, from what Watchbell already
// stores: the pending request, the app's newest transitive PR row and the last outcome. No GitHub call, no new token
// permission, so step 2 can't tell a failed Actions run from nothing to update (the text says both). Pure.

export type StepKey = "asked" | "actions" | "pushed" | "pr" | "checks" | "preview" | "smoke" | "ready";
export type StepState = "done" | "now" | "todo" | "failed" | "soft";
export type ProgressStep = { key: StepKey; title: string; state: StepState; detail: string | null; at: Date | null; link: { href: string; label: string } | null };
export type ProgressState = "running" | "ready" | "merged" | "stopped" | "nothing";
export type TransitiveProgress = { state: ProgressState; headline: string; done: number; steps: ProgressStep[] };
export type OutcomeKind = "opened" | "no-push" | "expired" | "refused" | "nothing";
export type StepsPr = {
  number: number; branch: string; packages: string[]; stage: PrStage; stageText: string | null;
  openedAt: Date; previewReadyAt: Date | null; finishedAt: Date | null;
};
export type StepsInput = {
  pending: { at: string; names: string[] } | null;
  pr: StepsPr | null;
  outcome: { at: Date; text: string; pr?: number; kind?: OutcomeKind } | null;
  actionsRepo: string | null; repoFullName: string; now: Date;
};

export const STEP_TITLES: Record<StepKey, string> = {
  asked: "Asked GitHub Actions",
  actions: "GitHub Actions updates the lockfile",
  pushed: "Lockfile pushed",
  pr: "Pull request opened",
  checks: "Checks",
  preview: "Vercel preview",
  smoke: "Smoke test",
  ready: "Ready to merge",
};
const KEYS = Object.keys(STEP_TITLES) as StepKey[];
const SHOWN_MS = 86_400_000;
const READY_TEXT = "Watchbell never merges a transitive fix. Merge it on GitHub.";

const valid = (d: Date | null | undefined): d is Date => d instanceof Date && Number.isFinite(d.getTime());
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const named = (names: string[]) => `${plural(names.length, "package")}: ${names.slice(0, 3).join(", ")}${names.length > 3 ? "…" : ""}`;
// "PR #14: needs a look ⚠️ — CI failed" → "CI failed".
const reasonOf = (stageText: string | null) => (stageText?.includes(" — ") ? stageText.slice(stageText.indexOf(" — ") + 3) : stageText);
// Final review I1: the watcher's own reason texts (pr-watch.ts watchStep), by their start, not by any word in them ("the
// PR's base changed to preview" is a checks stop). Anything else is a stop after everything passed (production can't be
// confirmed, dep-pr-watch-db mergeBlock) when the preview was ready, else Checks.
const STOP_STEP: [RegExp, StepKey][] = [
  [/^preview smoke test /, "smoke"],
  [/^(Vercel preview failed|Vercel canceled the preview|preview not ready)/, "preview"],
  [/^(CI |conflicts |the PR's base changed)/, "checks"],
];
const failedStep = (reason: string | null, previewReady: boolean): StepKey =>
  STOP_STEP.find(([re]) => re.test(reason ?? ""))?.[1] ?? (previewReady ? "ready" : "checks");

// Steps before `at` done, `at` in `state`, the rest still to come.
function line(at: StepKey, state: StepState): ProgressStep[] {
  const i = KEYS.indexOf(at);
  return KEYS.map((key, k) => ({ key, title: STEP_TITLES[key], state: k < i ? "done" : k === i ? state : "todo", detail: null, at: null, link: null }));
}
function finish(state: ProgressState, steps: ProgressStep[], headline?: string): TransitiveProgress {
  const current = steps.find((s) => s.state !== "done" && s.state !== "todo");
  const k = current ? steps.indexOf(current) + 1 : steps.length;
  return {
    state, steps, done: steps.filter((s) => s.state === "done").length,
    headline: headline ?? (state === "running" ? `Step ${k} of ${steps.length} · ${current?.title ?? ""}` : `Stopped at ${current?.title ?? ""}`),
  };
}

export function transitiveSteps(i: StepsInput): TransitiveProgress | null {
  const runs = i.actionsRepo ? { href: `https://github.com/${i.actionsRepo}/actions`, label: `Runs in ${i.actionsRepo}` } : null;
  const prUrl = (n: number) => `https://github.com/${i.repoFullName}/pull/${n}`;
  const fresh = (d: Date) => i.now.getTime() - d.getTime() < SHOWN_MS;

  // 1. A request on its way: it is the run to show, whatever came before it.
  const askedAt = i.pending ? new Date(i.pending.at) : null;
  if (i.pending && valid(askedAt)) {
    const steps = line("actions", "now");
    Object.assign(steps[0], { detail: named(i.pending.names ?? []), at: askedAt });
    steps[1].link = runs;
    return finish("running", steps);
  }

  // 2. A stop newer than the newest PR.
  const o = i.outcome && valid(i.outcome.at) && fresh(i.outcome.at) ? i.outcome : null;
  const pr = i.pr && valid(i.pr.openedAt) && (OPEN_STAGES.includes(i.pr.stage) || fresh(valid(i.pr.finishedAt) ? i.pr.finishedAt : i.pr.openedAt)) ? i.pr : null;
  // Final review I2: against the PR's opening, not its finish (the watcher notes a close minutes late). A request is
  // refused while a Watchbell PR is open, so a stop newer than the opening belongs to a later request, unless the PR is
  // still moving: then the stop is a late push of an older request (re-graded minor 1) and the PR wins.
  const prWins = !!pr && (OPEN_STAGES.includes(pr.stage) || (o ? o.at.getTime() <= pr.openedAt.getTime() : true));
  if (o && o.kind !== "opened" && !prWins) {
    if (o.kind === "nothing") {
      const steps = line("pushed", "soft");
      steps[2].detail = o.text;
      return finish("nothing", steps, "Nothing to change");
    }
    const steps = line(o.kind === "refused" ? "pr" : "actions", "failed");
    const red = steps.find((s) => s.state === "failed")!;
    red.detail = o.text;
    if (red.key === "actions") red.link = runs;
    return finish("stopped", steps);
  }
  if (!pr) return null;

  // 3. The PR and its watcher's stage.
  const opened = (steps: ProgressStep[]) => {
    steps[2].detail = pr.branch;
    Object.assign(steps[3], { detail: `#${pr.number} · ${plural(pr.packages.length, "package")} fixed`, at: pr.openedAt, link: { href: prUrl(pr.number), label: "Open PR" } });
    if (valid(pr.previewReadyAt)) steps[5].at = pr.previewReadyAt;
    return steps;
  };
  switch (pr.stage) {
    case "checks": case "preview": case "smoke": {
      const steps = opened(line(pr.stage, "now"));
      // Deferred minor M8: the watcher's wait reason ("new commit on the PR branch, checking again"), when it gave one.
      if (pr.stageText?.includes(" — ")) steps.find((s) => s.state === "now")!.detail = reasonOf(pr.stageText);
      return finish("running", steps);
    }
    case "merging": case "ready-manual": {
      const steps = opened(line("ready", "now"));
      Object.assign(steps[7], { detail: READY_TEXT, link: { href: prUrl(pr.number), label: "Merge on GitHub" } });
      return finish("ready", steps, "Ready to merge");
    }
    case "merged": {
      const steps = opened(line("ready", "done"));
      steps[7].state = "done";
      return finish("merged", steps, "Merged");
    }
    case "failed": case "timeout": {
      const reason = reasonOf(pr.stageText);
      const steps = opened(line(failedStep(reason, valid(pr.previewReadyAt)), "failed"));
      steps.find((s) => s.state === "failed")!.detail = reason;
      return finish("stopped", steps);
    }
    case "closed": {
      const steps = opened(line(valid(pr.previewReadyAt) ? "smoke" : "checks", "soft"));
      steps.find((s) => s.state === "soft")!.detail = "Closed on GitHub";
      return finish("stopped", steps);
    }
  }
}
