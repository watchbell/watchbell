"use server";

import { refresh } from "next/cache";
import { type ActionResult, type GuardMember, runGuarded } from "@/lib/action";
import type { DetectedLang } from "@/lib/apps/by-address";
import { parseAppForm } from "@/lib/apps/app-form";
import { requireActionMember } from "@/lib/auth";
import { addAppByAddress, type CheckStep, firstCheck } from "@/lib/data/manual-apps-db";
import { isUuid } from "@/lib/ids";
import { LIMITS, minutesText } from "@/lib/rate-limit";
import { limit } from "@/lib/rate-limit-db";
import { workspaceForEditing } from "@/lib/workspace/current";

// Watchbell 1.9 (spec §2): Hosting › Add an app. Operators and the owner. Only the console's own rows change (the app,
// its monitors, the repository link) plus GitHub reads with the read-only token, so the demo runs it on the visitor's
// own database ("local"); its outbound reads are skipped there.
const deps = { requireActionMember };
const INVALID = "Something in that request wasn't valid.";

// Console-row writes: 60 per member per 10 minutes, like monitor writes.
async function quota(member: GuardMember, kind: "monitorWrite" | "check"): Promise<{ ok: false; error: string } | null> {
  const q = await limit(LIMITS[kind], member.id);
  if (q.allowed) return null;
  return { ok: false, error: `Too many ${kind === "check" ? "checks" : "changes"}. Try again in ${minutesText(q.retryAfter)}.` };
}

export async function addApp(form: FormData): Promise<ActionResult<{ appId: string; detected: DetectedLang }>> {
  return runGuarded("operator", async (member): Promise<ActionResult<{ appId: string; detected: DetectedLang }>> => {
    const p = parseAppForm(form);
    if (!p.ok) return { ok: false, error: p.error, fieldErrors: { [p.field]: p.error } };
    const block = await quota(member, "monitorWrite");
    if (block) return block;
    const r = await addAppByAddress({ ...p.value, ws: await workspaceForEditing() }, member.userId);
    if (!r.ok) return { ok: false, error: r.error };
    refresh();
    return { ok: true, message: `${p.value.name} added. Checking it now.`, data: { appId: r.appId, detected: r.detected } };
  }, deps, "local");
}

// The First check, run by the page right after addApp answers.
export async function checkAddedApp(appId: string): Promise<ActionResult<{ steps: CheckStep[] }>> {
  return runGuarded("operator", async (member): Promise<ActionResult<{ steps: CheckStep[] }>> => {
    if (!isUuid(appId)) return { ok: false, error: INVALID };
    const block = await quota(member, "check");
    if (block) return block;
    const r = await firstCheck(appId, member.userId);
    refresh();
    return { ok: true, data: { steps: r.steps } };
  }, deps, "local");
}
