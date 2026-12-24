import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "@/lib/action";

const APP = "123e4567-e89b-42d3-a456-426614174000";
const REPO = "123e4567-e89b-42d3-a456-426614174001";
const member = { id: "mem-1", userId: "user-1", email: "op@example.com", role: "operator" as const };

const h = vi.hoisted(() => ({
  requireActionMember: vi.fn(), limit: vi.fn(), refresh: vi.fn(), add: vi.fn(), firstCheck: vi.fn(), ws: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ requireActionMember: h.requireActionMember }));
vi.mock("@/lib/rate-limit-db", () => ({ limit: h.limit }));
vi.mock("next/cache", () => ({ refresh: h.refresh }));
vi.mock("@/lib/data/manual-apps-db", () => ({ addAppByAddress: h.add, firstCheck: h.firstCheck }));
vi.mock("@/lib/workspace/current", () => ({ workspaceForEditing: h.ws }));

import { LIMITS } from "@/lib/rate-limit";
import { addApp, checkAddedApp } from "./actions";

const fd = (over: Record<string, string> = {}) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ name: " Kasir ", url: "https://kasir.example.id/", repoId: REPO, rootDir: "", host: "Render", ...over })) f.set(k, v);
  return f;
};
const detected = { lang: "php", framework: "Laravel", health: "/up", found: "composer.json → PHP · Laravel" };

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset();
  h.requireActionMember.mockResolvedValue(member);
  h.limit.mockResolvedValue({ allowed: true, retryAfter: 0 });
  h.ws.mockResolvedValue("ws-1");
  h.add.mockResolvedValue({ ok: true, appId: APP, detected });
  h.firstCheck.mockResolvedValue({ steps: [{ title: "Reach the address", ok: true, detail: "GET https://kasir.example.id/ → Answered 200 in 9 ms." }] });
});

describe("addApp (Hosting › Add an app)", () => {
  it("refuses a viewer", async () => {
    h.requireActionMember.mockRejectedValue(new AuthError("forbidden"));
    expect(await addApp(fd())).toEqual({ ok: false, error: "You don't have permission to do that." });
    expect(h.requireActionMember).toHaveBeenCalledWith("operator");
    expect(h.add).not.toHaveBeenCalled();
  });

  it("an operator adds it with the parsed form, in the workspace being edited", async () => {
    expect(await addApp(fd())).toEqual({ ok: true, message: "Kasir added. Checking it now.", data: { appId: APP, detected } });
    expect(h.add).toHaveBeenCalledWith({ name: "Kasir", url: "https://kasir.example.id/", repoId: REPO, rootDir: null, host: "Render", ws: "ws-1" }, "user-1");
    expect(h.limit).toHaveBeenCalledWith(LIMITS.monitorWrite, "mem-1");
    expect(h.refresh).toHaveBeenCalled();
  });

  it("no repository: repoId and folder are null", async () => {
    await addApp(fd({ repoId: "", rootDir: "apps/web", host: "VPS (own server)" }));
    expect(h.add).toHaveBeenCalledWith(expect.objectContaining({ repoId: null, rootDir: null, host: "VPS (own server)" }), "user-1");
  });

  it("an address that isn't https → Enter an https address.", async () => {
    for (const url of ["kasir.example.id", "http://kasir.example.id", "ftp://kasir.example.id", ""]) {
      expect(await addApp(fd({ url }))).toMatchObject({ ok: false, error: "Enter an https address." });
    }
    expect(await addApp(fd({ url: "https://192.168.1.5" }))).toMatchObject({ ok: false, error: "Use a public https address." });
    expect(h.add).not.toHaveBeenCalled();
  });

  it("checks the name, the folder, the host and the repository id", async () => {
    expect(await addApp(fd({ name: "  " }))).toMatchObject({ ok: false, error: "Name the app." });
    expect(await addApp(fd({ name: "x".repeat(61) }))).toMatchObject({ ok: false, error: "Keep the name to 60 characters." });
    expect(await addApp(fd({ rootDir: "../etc" }))).toMatchObject({ ok: false, error: "Use a folder path like apps/web, or leave it empty." });
    expect(await addApp(fd({ host: "Mars" }))).toMatchObject({ ok: false, error: "Pick where it runs." });
    expect(await addApp(fd({ repoId: "nope" }))).toMatchObject({ ok: false, error: "Something in that request wasn't valid." });
    expect(h.add).not.toHaveBeenCalled();
  });

  it("passes the data layer's refusal on, without a refresh", async () => {
    h.add.mockResolvedValue({ ok: false, error: "Already watched as Kasir." });
    expect(await addApp(fd())).toEqual({ ok: false, error: "Already watched as Kasir." });
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it("is rate limited like other monitor writes", async () => {
    h.limit.mockResolvedValue({ allowed: false, retryAfter: 90 });
    expect(await addApp(fd())).toEqual({ ok: false, error: "Too many changes. Try again in 2 minutes." });
    expect(h.add).not.toHaveBeenCalled();
  });
});

describe("checkAddedApp (the First check)", () => {
  it("runs the five steps for an operator and hands them back", async () => {
    expect(await checkAddedApp(APP)).toEqual({ ok: true, data: { steps: [{ title: "Reach the address", ok: true, detail: "GET https://kasir.example.id/ → Answered 200 in 9 ms." }] } });
    expect(h.firstCheck).toHaveBeenCalledWith(APP, "user-1");
    expect(h.limit).toHaveBeenCalledWith(LIMITS.check, "mem-1");
    expect(h.refresh).toHaveBeenCalled();
  });

  it("refuses a viewer and a bad id", async () => {
    expect(await checkAddedApp("nope")).toEqual({ ok: false, error: "Something in that request wasn't valid." });
    h.requireActionMember.mockRejectedValue(new AuthError("forbidden"));
    expect(await checkAddedApp(APP)).toEqual({ ok: false, error: "You don't have permission to do that." });
    expect(h.firstCheck).not.toHaveBeenCalled();
  });
});
