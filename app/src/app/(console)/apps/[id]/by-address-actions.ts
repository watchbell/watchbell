"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { type ActionResult, runGuarded } from "@/lib/action";
import { parseAppForm } from "@/lib/apps/app-form";
import { requireActionMember } from "@/lib/auth";
import { byAddressView, deleteAppByAddress, updateAppByAddress } from "@/lib/data/manual-apps-db";
import { isUuid } from "@/lib/ids";
import { INVALID } from "@/lib/provider-actions";
import { LIMITS, minutesText } from "@/lib/rate-limit";
import { limit } from "@/lib/rate-limit-db";

// Watchbell 1.9 (spec §2 last bullet): the app page's "Added by address" box. Only the console's own rows change (plus
// the read-only GitHub listing when the repository changes, skipped in the demo), so the demo runs both on the visitor's
// own database ("local"). Each data function refuses an app that isn't one added by address.
const deps = { requireActionMember };

// Edit: name, address, repository, folder, runs on and deploy workflow. Operator and owner; the console-row write quota.
export async function editAppByAddress(appId: string, form: FormData): Promise<ActionResult> {
  return runGuarded("operator", async (member): Promise<ActionResult> => {
    if (!isUuid(appId)) return { ok: false, error: INVALID };
    // The stored host stays valid on Edit even when Runs on no longer lists it.
    const current = await byAddressView(appId);
    const p = parseAppForm(form, { workflow: true, currentHost: current?.host ?? null });
    if (!p.ok) return { ok: false, error: p.error, fieldErrors: { [p.field]: p.error } };
    const q = await limit(LIMITS.monitorWrite, member.id);
    if (!q.allowed) return { ok: false, error: `Too many changes. Try again in ${minutesText(q.retryAfter)}.` };
    const r = await updateAppByAddress(appId, { ...p.value, workflow: p.workflow }, member.userId);
    if (!r.ok) return { ok: false, error: r.error };
    refresh();
    return { ok: true, message: r.message };
  }, deps, "local");
}

// Remove: owner only, behind the box's confirm. Deletes the app with its monitors (audited by the data layer), then
// lands on Applications.
export async function removeAppByAddress(appId: string): Promise<ActionResult> {
  return runGuarded("owner", async (member): Promise<ActionResult> => {
    if (!isUuid(appId)) return { ok: false, error: INVALID };
    const r = await deleteAppByAddress(appId, member.userId);
    if (!r.ok) return { ok: false, error: r.error };
    redirect("/apps"); // runGuarded rethrows it for Next.js
  }, deps, "local");
}
