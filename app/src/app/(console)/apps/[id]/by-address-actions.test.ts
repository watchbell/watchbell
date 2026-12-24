import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "@/lib/action";
import type { Role } from "@/lib/roles";

const APP = "11111111-1111-4111-8111-111111111111";
const REPO = "22222222-2222-4222-8222-222222222222";
const RANK: Record<Role, number> = { viewer: 0, operator: 1, owner: 2 };
const h = vi.hoisted(() => ({ role: "owner" as Role, update: vi.fn(), remove: vi.fn(), view: vi.fn(), limit: vi.fn(), refresh: vi.fn() }));
// The real guard's rule: a member below the action's role is refused.
vi.mock("@/lib/auth", () => ({
  requireActionMember: async (min: Role) => {
    if (RANK[h.role] < RANK[min]) throw new AuthError("forbidden");
    return { id: "m1", userId: "u1", email: "x@example.com", role: h.role };
  },
}));
vi.mock("@/lib/data/manual-apps-db", () => ({ updateAppByAddress: h.update, deleteAppByAddress: h.remove, byAddressView: h.view }));
vi.mock("@/lib/rate-limit-db", () => ({ limit: h.limit }));
vi.mock("next/cache", () => ({ refresh: h.refresh }));

import { editAppByAddress, removeAppByAddress } from "./by-address-actions";

const form = (o: Record<string, string> = {}) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ name: "Kasir", url: "https://kasir.example.id", repoId: REPO, rootDir: "", host: "VPS (own server)", workflow: "deploy.yml", ...o })) f.set(k, v);
  return f;
};

beforeEach(() => {
  vi.resetAllMocks();
  h.role = "owner";
  h.limit.mockResolvedValue({ allowed: true, retryAfter: 0 });
  h.update.mockResolvedValue({ ok: true, message: "Kasir saved." });
  h.remove.mockResolvedValue({ ok: true, name: "Kasir" });
  h.view.mockResolvedValue({ url: "https://kasir.example.id", host: "VPS (own server)", language: null, framework: null, rootDir: null, workflow: null, repo: null });
});

describe("editAppByAddress (Operator+)", () => {
  it("an operator saves name, address, repository, folder, host and deploy workflow", async () => {
    h.role = "operator";
    expect(await editAppByAddress(APP, form())).toEqual({ ok: true, message: "Kasir saved." });
    expect(h.update).toHaveBeenCalledWith(APP, {
      name: "Kasir", url: "https://kasir.example.id", repoId: REPO, rootDir: null, host: "VPS (own server)", workflow: ".github/workflows/deploy.yml",
    }, "u1");
    expect(h.refresh).toHaveBeenCalled();
  });

  it("keeps a full workflow path, and an empty one lets Watchbell pick again", async () => {
    await editAppByAddress(APP, form({ workflow: ".github/workflows/release.yaml" }));
    expect(h.update.mock.calls[0][1].workflow).toBe(".github/workflows/release.yaml");
    await editAppByAddress(APP, form({ workflow: "" }));
    expect(h.update.mock.calls[1][1].workflow).toBeNull();
  });

  it("refuses a viewer", async () => {
    h.role = "viewer";
    expect(await editAppByAddress(APP, form())).toEqual({ ok: false, error: "You don't have permission to do that." });
    expect(h.update).not.toHaveBeenCalled();
  });

  it("names the field that is wrong", async () => {
    const cases: [Record<string, string>, string][] = [
      [{ name: " " }, "name"], [{ url: "http://kasir.example.id" }, "url"], [{ url: "https://127.0.0.1" }, "url"], [{ repoId: "x" }, "repoId"],
      [{ rootDir: "../up" }, "rootDir"], [{ host: "Mars" }, "host"], [{ workflow: "../../x.yml" }, "workflow"], [{ workflow: "deploy.sh" }, "workflow"],
      [{ workflow: ".github/workflows/sub/deploy.yml" }, "workflow"],
    ];
    for (const [o, field] of cases) {
      const r = await editAppByAddress(APP, form(o));
      expect(r.ok, field).toBe(false);
      expect(Object.keys((r as { fieldErrors?: object }).fieldErrors ?? {}), JSON.stringify(o)).toEqual([field]);
    }
    expect(h.update).not.toHaveBeenCalled();
  });

  it("keeps the app's stored host even when Runs on no longer lists it; another unlisted host is refused", async () => {
    h.view.mockResolvedValue({ url: "https://kasir.example.id", host: "VPS", language: null, framework: null, rootDir: null, workflow: null, repo: null });
    expect(await editAppByAddress(APP, form({ host: "VPS" }))).toEqual({ ok: true, message: "Kasir saved." });
    expect(h.update.mock.calls[0][1].host).toBe("VPS");
    const r = await editAppByAddress(APP, form({ host: "Mars" }));
    expect(r).toMatchObject({ ok: false, fieldErrors: { host: "Pick where it runs." } });
  });

  it("a workflow without a repository is refused", async () => {
    const r = await editAppByAddress(APP, form({ repoId: "", workflow: "deploy.yml" }));
    expect(r).toMatchObject({ ok: false, fieldErrors: { workflow: "Link a repository first." } });
  });

  it("refuses a malformed app id and answers the data layer's refusal", async () => {
    expect((await editAppByAddress("x", form())).ok).toBe(false);
    h.update.mockResolvedValue({ ok: false, error: "Already watched as Toko." });
    expect(await editAppByAddress(APP, form())).toEqual({ ok: false, error: "Already watched as Toko." });
  });

  it("is limited by the write quota", async () => {
    h.limit.mockResolvedValue({ allowed: false, retryAfter: 120 });
    expect((await editAppByAddress(APP, form())).ok).toBe(false);
    expect(h.update).not.toHaveBeenCalled();
  });
});

describe("removeAppByAddress (Owner)", () => {
  it("refuses an operator: nothing is deleted", async () => {
    h.role = "operator";
    expect(await removeAppByAddress(APP)).toEqual({ ok: false, error: "You don't have permission to do that." });
    expect(h.remove).not.toHaveBeenCalled();
  });

  it("the owner removes it (the data layer deletes and audits) and lands on Applications", async () => {
    await expect(removeAppByAddress(APP)).rejects.toMatchObject({ digest: expect.stringContaining("/apps") });
    expect(h.remove).toHaveBeenCalledWith(APP, "u1");
  });

  it("answers the refusal for an app that isn't one added by address", async () => {
    h.remove.mockResolvedValue({ ok: false, error: "Only an app added by address can be removed here." });
    expect(await removeAppByAddress(APP)).toEqual({ ok: false, error: "Only an app added by address can be removed here." });
  });

  it("refuses a malformed id", async () => {
    expect((await removeAppByAddress("nope")).ok).toBe(false);
    expect(h.remove).not.toHaveBeenCalled();
  });
});
