import { silenceAlert } from "@/lib/data/alerts-db";
import { recordAction } from "@/lib/data/audit-db";
import { telegramTarget } from "@/lib/data/notify-db";
import { linkedOwner, recordSeenChat, redeemLinkCode } from "@/lib/data/telegram-bot-db";
import { extensions } from "@/lib/extensions";
import { serverEnv } from "@/lib/env";
import { notifyEnv } from "./env";
import { readNotifyLang } from "./lang";
import { SILENCE_PREFIX, silenceCallback, silenceKey } from "./silence-buttons";
import { botClient } from "./telegram-bot";
import type { UpdateDeps } from "./telegram-updates";

// The real deps for handleUpdate, shared by the webhook route (cloud) and the long-poll loop (selfhost).
export async function updateDeps(): Promise<UpdateDeps> {
  const token = notifyEnv().telegramToken;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN isn't set");
  return {
    client: botClient(token),
    connectedChat: async () => (await telegramTarget())?.chatId ?? null,
    owner: linkedOwner,
    redeem: redeemLinkCode,
    seen: recordSeenChat,
    onCallback: extensions.telegramCallback ?? null,
    // 1.9.1: "Silence until resolved" on alert notices. Core code, but the buttons only appear where the edition offers the
    // Telegram updates switch and the owner link (Alerts › Notifications); the public edition doesn't show it yet.
    // Built on the first silence tap only, so other taps and installs never touch the key.
    onSilence: (q, ctx) => q.data.startsWith(SILENCE_PREFIX)
      ? silenceCallback({
        key: silenceKey(serverEnv().OPS_ENCRYPTION_KEY),
        silence: (id, by, now) => silenceAlert(id, "resolved", by, now),
        audit: recordAction,
        lang: () => readNotifyLang("telegram"),
      })(q, ctx)
      : Promise.resolve(false),
  };
}
