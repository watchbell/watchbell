import { describe, expect, it, vi } from "vitest";
import { silenceCallback, silenceKey, silenceKeyboard, signSilence, verifySilence } from "./silence-buttons";

// Watchbell 1.9.1 (owner 26 Dec): a "Silence until resolved" button per alert on the Telegram notice, so a repeat can be
// stopped without opening the console.
const key = silenceKey(Buffer.alloc(32, 4).toString("base64"));
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("silence callback data", () => {
  it("signs s:<alert id>:<mac> within Telegram's 64 bytes and verifies only its own", () => {
    const data = signSilence(key, A);
    expect(data).toMatch(/^s:[0-9a-f-]{36}:[A-Za-z0-9_-]{16}$/);
    expect(data.length).toBeLessThanOrEqual(64);
    expect(verifySilence(key, data)).toBe(A);
    expect(verifySilence(silenceKey(Buffer.alloc(32, 5).toString("base64")), data)).toBeNull();
    expect(verifySilence(key, data.replace(A, B))).toBeNull();
    expect(verifySilence(key, "s:not-a-uuid:AAAAAAAAAAAAAAAA")).toBeNull();
    expect(verifySilence(key, "p:" + data.slice(2))).toBeNull();
    expect(verifySilence(key, "x".repeat(80))).toBeNull();
  });
});

describe("silenceKeyboard", () => {
  it("one button per open or repeated alert, at most 4, titles cut to fit; none for resolves", () => {
    const kb = silenceKeyboard(key, [
      { id: A, title: "acme-shop", kind: "repeat" }, { id: B, title: "a".repeat(60), kind: "open" },
      { id: "33333333-3333-4333-8333-333333333333", title: "done", kind: "resolve" },
    ], "en");
    expect(kb?.inline_keyboard.map((r) => r.map((b) => b.text))).toEqual([["🔕 Silence: acme-shop"], [`🔕 Silence: ${"a".repeat(29)}…`]]);
    expect(kb?.inline_keyboard[0][0]).toMatchObject({ callback_data: signSilence(key, A) });
    expect(silenceKeyboard(key, [{ id: A, title: "x", kind: "open" }], "id")?.inline_keyboard[0][0].text).toBe("🔕 Bisukan: x");
    const many = Array.from({ length: 6 }, (_, i) => ({ id: `${i}1111111-1111-4111-8111-111111111111`, title: `app-${i}`, kind: "repeat" as const }));
    expect(silenceKeyboard(key, many, "en")?.inline_keyboard).toHaveLength(4);
    expect(silenceKeyboard(key, [{ id: A, title: "x", kind: "resolve" }], "en")).toBeNull();
    // Final review #4: never cut a character (an emoji) in half.
    const emoji = silenceKeyboard(key, [{ id: A, title: `${"a".repeat(28)}🔥🔥🔥`, kind: "open" }], "en")!.inline_keyboard[0][0].text;
    expect(emoji).toBe(`🔕 Silence: ${"a".repeat(28)}🔥…`);
    expect(emoji.isWellFormed()).toBe(true);
  });
});

describe("silenceCallback", () => {
  const client = () => ({ answer: vi.fn().mockResolvedValue(undefined), send: vi.fn(), editKeyboard: vi.fn(), editText: vi.fn() });
  const owner = { memberId: "m1", userId: "u1" };
  const now = new Date("2026-12-26T09:00:00Z");
  const q = (data: string) => ({ queryId: "q1", data, chatId: "-100", messageId: 7 });

  it("silences the alert until it resolves, audits it, and answers in the notice language", async () => {
    const silence = vi.fn().mockResolvedValue({ ruleKey: "VulnerableDependency", title: "acme-shop", resourceId: "r1" });
    const audit = vi.fn().mockResolvedValue(undefined);
    const c = client();
    const handled = await silenceCallback({ key, silence, audit, lang: async () => "id" })(q(signSilence(key, A)), { client: c as never, owner, now });
    expect(handled).toBe(true);
    expect(silence).toHaveBeenCalledWith(A, "u1", now);
    expect(audit).toHaveBeenCalledWith({ kind: "ok", message: "Alert silenced until resolved (Telegram)", detail: "VulnerableDependency · acme-shop", resourceId: "r1", actorUserId: "u1" });
    expect(c.answer).toHaveBeenCalledWith("q1", "🔕 acme-shop dibisukan sampai resolved.");
  });

  it("says when the alert already resolved, refuses a forged button, and leaves other buttons to the next handler", async () => {
    const silence = vi.fn().mockResolvedValue(null);
    const c = client();
    const h = silenceCallback({ key, silence, audit: vi.fn(), lang: async () => "en" });
    expect(await h(q(signSilence(key, A)), { client: c as never, owner, now })).toBe(true);
    expect(c.answer).toHaveBeenLastCalledWith("q1", "That alert has already resolved.");
    expect(await h(q(`s:${A}:AAAAAAAAAAAAAAAA`), { client: c as never, owner, now })).toBe(true);
    expect(c.answer).toHaveBeenLastCalledWith("q1", "This button is no longer active.");
    expect(silence).toHaveBeenCalledTimes(1);
    expect(await h(q("p:whatever"), { client: c as never, owner, now })).toBe(false);
  });
});
