"use server";

import { refresh } from "next/cache";
import { after } from "next/server";
import { type ActionResult, runGuarded } from "@/lib/action";
import { requireActionMember } from "@/lib/auth";
import { refreshAppDeploys } from "@/lib/collector/actions-deploys";
import { recordAction } from "@/lib/data/audit-db";
import { type DeployState, deployState, startAppDeploy } from "@/lib/deploy/dispatch";
import { isUuid } from "@/lib/ids";
import { isGitRef } from "@/lib/providers/github";
import { INVALID } from "@/lib/provider-actions";
import { LIMITS, minutesText } from "@/lib/rate-limit";
import { limit } from "@/lib/rate-limit-db";

// The new run is read once this long after GitHub accepted the dispatch, so the owner sees it start (the page allows
// 60 s: maxDuration in page.tsx, which after() runs within).
const REREAD_MS = 10_000;

// Watchbell 1.9 (B): App page → Deployments → Deploy. Operator and owner. Starts the app's deploy workflow on `ref` with
// the PR-write token (lib/deploy/dispatch.ts refuses while a run of it is still queued or in progress), audits
// "Deploy started: <app> <ref>", and reads the app's runs once ~10 s later. Demo: refused, nothing reaches GitHub.
export async function startDeploy(appId: string, ref: string): Promise<ActionResult> {
  return runGuarded("operator", async (member): Promise<ActionResult> => {
    if (!isUuid(appId) || typeof ref !== "string" || !isGitRef(ref)) return { ok: false, error: INVALID };
    const quota = await limit(LIMITS.monitorWrite, member.id);
    if (!quota.allowed) return { ok: false, error: `Too many changes. Try again in ${minutesText(quota.retryAfter)}.` };
    const r = await startAppDeploy(appId, ref);
    if (!r.ok) return { ok: false, error: r.error };
    try {
      await recordAction({ kind: "ok", message: `Deploy started: ${r.app} ${ref}`, resourceId: appId, actorUserId: member.userId });
    } catch {
      console.warn("deploy audit failed");
    }
    after(async () => {
      await new Promise((done) => setTimeout(done, REREAD_MS));
      try {
        const errors = await refreshAppDeploys(appId);
        if (errors.length) console.warn(`deploy re-read: ${errors.length} error line(s)`);
      } catch {
        console.warn("deploy re-read failed");
      }
    });
    refresh();
    return { ok: true, message: `Deploy of ${ref} started. Its run shows here in a few seconds.` };
  }, { requireActionMember }, async () => ({ ok: false, error: "Deploys are off in the demo." }));
}

// Task 9 ruling: the Deployments tab asks for the deploy state (up to two GitHub reads, 4 s each) once it is shown
// (LazyDeployButton), so the app page itself never waits on GitHub. Operator and owner, like Deploy; a read, so no quota
// and no audit. Demo: deployState reads nothing from GitHub there.
export async function readDeployState(appId: string): Promise<ActionResult<DeployState>> {
  return runGuarded<DeployState>("operator", async () => {
    if (!isUuid(appId)) return { ok: false, error: INVALID };
    return { ok: true, data: await deployState(appId) };
  }, { requireActionMember }, "local");
}
