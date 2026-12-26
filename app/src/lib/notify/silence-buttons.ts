import { createHmac, timingSafeEqual } from "node:crypto";
import type { NotifyLang } from "./lang";
import type { BotClient, InlineKeyboard, TelegramCallback, TelegramOwner } from "./telegram-bot";

// Watchbell 1.9.1 (owner 26 Dec: the parse5 notices repeated every 6 hours with no way out but the console): each alert on
// a Telegram notice gets "Silence until resolved". callback_data "s:<alert id>:<mac>" is signed with a key derived from
// OPS_ENCRYPTION_KEY (like the auto-action buttons, other purpose string), so a forged or edited button does nothing.
// The update handler only gets here from the connected chat and the linked owner. Pure apart from its deps.

const MAC_CHARS = 16;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const SILENCE_PREFIX = "s:";
const MAX_BUTTONS = 4;
const TITLE_CHARS = 30;

export const silenceKey = (opsKeyB64: string): Buffer =>
  createHmac("sha256", Buffer.from(opsKeyB64, "base64")).update("watchbell:telegram-silence:v1").digest();

const mac = (key: Buffer, payload: string) => createHmac("sha256", key).update(payload, "utf8").digest("base64url").slice(0, MAC_CHARS);

export function signSilence(key: Buffer, alertId: string): string {
  const payload = `${SILENCE_PREFIX}${alertId}`;
  return `${payload}:${mac(key, payload)}`;
}

// The alert id when `data` is a button this install signed; null otherwise.
export function verifySilence(key: Buffer, data: string): string | null {
  if (typeof data !== "string" || data.length > 64 || !data.startsWith(SILENCE_PREFIX)) return null;
  const cut = data.lastIndexOf(":");
  if (cut <= SILENCE_PREFIX.length) return null;
  const payload = data.slice(0, cut);
  const given = Buffer.from(data.slice(cut + 1), "utf8");
  const want = Buffer.from(mac(key, payload), "utf8");
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  const id = payload.slice(SILENCE_PREFIX.length);
  return UUID.test(id) ? id : null;
}

const TEXT = {
  en: {
    button: (t: string) => `🔕 Silence: ${t}`, done: (t: string) => `🔕 ${t} is silenced until it resolves.`,
    resolved: "That alert has already resolved.", notActive: "This button is no longer active.", failed: "Couldn't silence it. Try again in the console (Alerts).",
  },
  id: {
    button: (t: string) => `🔕 Bisukan: ${t}`, done: (t: string) => `🔕 ${t} dibisukan sampai resolved.`,
    resolved: "Alert itu udah resolved.", notActive: "Tombol ini udah nggak aktif.", failed: "Gagal membisukan. Coba lagi di konsol (Alerts).",
  },
} as const;
// Final review #4: cut by code points, so an emoji is never split (Telegram refuses a broken string).
const cut = (s: string) => { const c = Array.from(s); return c.length > TITLE_CHARS ? `${c.slice(0, TITLE_CHARS - 1).join("")}…` : s; };

// One button per opened or repeated alert in the notice (a resolve needs none), the first four; null when none.
export function silenceKeyboard(key: Buffer, alerts: { id: string; title: string; kind: "open" | "repeat" | "resolve" }[], lang: NotifyLang): InlineKeyboard | null {
  const rows = alerts.filter((a) => a.kind !== "resolve" && UUID.test(a.id)).slice(0, MAX_BUTTONS)
    .map((a) => [{ text: TEXT[lang].button(cut(a.title)), callback_data: signSilence(key, a.id) }]);
  return rows.length ? { inline_keyboard: rows } : null;
}

export type SilenceDeps = {
  key: Buffer;
  silence: (alertId: string, by: string, now: Date) => Promise<{ ruleKey: string; title: string; resourceId: string | null } | null>;
  audit: (e: { kind: "ok"; message: string; detail: string; resourceId: string | null; actorUserId: string }) => Promise<unknown>;
  lang: () => Promise<NotifyLang>;
};

// true when the tap was a silence button (answered here), false to let the next handler (auto-actions) take it.
export function silenceCallback(d: SilenceDeps) {
  return async (q: TelegramCallback, ctx: { client: BotClient; owner: TelegramOwner; now: Date }): Promise<boolean> => {
    if (!q.data.startsWith(SILENCE_PREFIX)) return false;
    const T = TEXT[await d.lang().catch(() => "en" as const)];
    const id = verifySilence(d.key, q.data);
    if (!id) { await ctx.client.answer(q.queryId, T.notActive); return true; }
    try {
      const done = await d.silence(id, ctx.owner.userId, ctx.now);
      if (!done) { await ctx.client.answer(q.queryId, T.resolved); return true; }
      await d.audit({ kind: "ok", message: "Alert silenced until resolved (Telegram)", detail: `${done.ruleKey} · ${done.title}`, resourceId: done.resourceId, actorUserId: ctx.owner.userId })
        .catch(() => console.warn("telegram silence: audit event failed"));
      await ctx.client.answer(q.queryId, T.done(cut(done.title)));
    } catch (e) {
      console.warn("telegram silence: failed:", e instanceof Error ? e.name : "error");
      await ctx.client.answer(q.queryId, T.failed);
    }
    return true;
  };
}
