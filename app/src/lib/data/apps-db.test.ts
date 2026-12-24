import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "./fake-db";

const h = vi.hoisted(() => ({ current: null as null | { db: () => unknown }, linked: vi.fn(), windows: vi.fn() }));
vi.mock("@/db/client", () => ({ db: () => (h.current as { db: () => unknown }).db() }));
vi.mock("./databases-db", () => ({ linkedDatabases: h.linked }));
vi.mock("./maintenance-db", () => ({ listRawWindows: h.windows }));

import { listApps } from "./apps-db";

const NOW = new Date("2026-12-15T05:00:00Z");
const row = (id: string, name: string, meta: Record<string, unknown>, accProvider: string | null) => ({
  r: { id, name, goneAt: null, meta }, s: null, sec: null, accStatus: "ok", accProvider,
});

beforeEach(() => {
  h.linked.mockReset();
  h.linked.mockResolvedValue(new Map());
  h.windows.mockReset();
  h.windows.mockResolvedValue([]);
  h.current = null;
});

// Watchbell 1.9 (spec §3): the Applications list and the app page tell an app added by address from a synced one.
describe("listApps and apps added by address", () => {
  it("marks an app under the built-in account as added by address, with its language and host", async () => {
    h.current = fakeDb([[
      row("a1", "kasir", { url: "https://kasir.example.id", host: "Render", language: "php", framework: "Laravel" }, "manual"),
      row("a2", "orbit-blog", { teamId: "team_a", framework: "nextjs" }, "vercel"),
    ]]);
    const [kasir, orbit] = await listApps(NOW);
    expect([kasir.byAddress, kasir.language, kasir.host]).toEqual([true, "php", "Render"]);
    expect([orbit.byAddress, orbit.language, orbit.host]).toEqual([false, null, null]);
  });

  it("an app added by address without a known language or host says so with null", async () => {
    h.current = fakeDb([[row("a1", "kurir", { url: "https://kurir.example.id", language: null, host: "" }, "manual")]]);
    const [a] = await listApps(NOW);
    expect([a.byAddress, a.language, a.host]).toEqual([true, null, null]);
  });
});
