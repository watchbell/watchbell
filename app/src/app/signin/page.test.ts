import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  mode: vi.fn(() => "selfhost"),
  ownerExists: vi.fn(async () => false),
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

vi.mock("next/navigation", () => ({ redirect: m.redirect }));
vi.mock("@/lib/mode", () => ({ mode: m.mode, isDemo: () => m.mode() === "demo", usesLocalAuth: () => m.mode() !== "cloud" }));
vi.mock("@/lib/local-auth/setup", () => ({ ownerExists: m.ownerExists }));
vi.mock("@/lib/data/branding-db", () => ({ publicBrand: { get: async () => ({ name: null, poweredBy: false, hasLogo: false, logoVersion: 0 }) } }));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ NEXT_PUBLIC_TURNSTILE_SITE_KEY: "" }) }));
vi.mock("./actions", () => ({ signInWithPassword: vi.fn(), sendSignInLink: vi.fn(), signInDemo: vi.fn() }));
vi.mock("./demo-form", () => ({ DemoSignInForm: () => null }));

// A fresh module per test: the page remembers an owner it has seen.
let SignInPage: (typeof import("./page"))["default"];
const open = () => SignInPage({ searchParams: Promise.resolve({}) });

// 1.9 (OpenShift run, 18 Dec): a self-hosted Watchbell without an owner sends whoever opens it to /setup. Before, only
// `watchbell start` opened /setup; a container (watchbell run) showed a sign-in form nobody could use yet.
describe("sign-in page before the first owner", () => {
  beforeEach(async () => {
    vi.resetModules();
    SignInPage = (await import("./page")).default;
    m.mode.mockReturnValue("selfhost");
    m.ownerExists.mockResolvedValue(false);
    m.redirect.mockClear();
  });

  it("self-host with no owner goes to /setup", async () => {
    await expect(open()).rejects.toThrow("NEXT_REDIRECT /setup");
    expect(m.redirect).toHaveBeenCalledWith("/setup");
  });

  it("self-host with an owner shows the sign-in form", async () => {
    m.ownerExists.mockResolvedValue(true);
    await expect(open()).resolves.toBeTruthy();
    expect(m.redirect).not.toHaveBeenCalled();
  });

  it("stops asking the database once an owner exists (a public page: no read per request)", async () => {
    m.ownerExists.mockResolvedValue(true);
    m.ownerExists.mockClear();
    await open();
    await open();
    await open();
    expect(m.ownerExists).toHaveBeenCalledTimes(1);
  });

  it("cloud and the demo never look for an owner", async () => {
    for (const mode of ["cloud", "demo"]) {
      m.mode.mockReturnValue(mode);
      m.ownerExists.mockClear();
      await expect(open()).resolves.toBeTruthy();
      expect(m.ownerExists).not.toHaveBeenCalled();
    }
    expect(m.redirect).not.toHaveBeenCalled();
  });
});
