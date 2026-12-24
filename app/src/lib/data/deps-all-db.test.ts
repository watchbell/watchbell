import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "@/lib/data/fake-db";

const h = vi.hoisted(() => ({ current: null as null | { db: () => unknown } }));
vi.mock("@/db/client", () => ({ db: () => (h.current as { db: () => unknown }).db() }));

import { ECOSYSTEMS, ecosystemSummary, openAdvisories, scannedAppCount } from "./deps-all-db";

const row = (over: Partial<Awaited<ReturnType<typeof openAdvisories>>[number]> = {}) => ({
  appId: "a1", app: "shop", package: "next", installed: "15.0.0", fixed: "15.2.3", severity: "critical" as const, ecosystem: "npm" as const, file: "package-lock.json", ...over,
});

beforeEach(() => { h.current = null; });

describe("ecosystemSummary", () => {
  it("lists all six ecosystems, zero when nothing is open", () => {
    expect(ecosystemSummary([])).toEqual(ECOSYSTEMS.map((ecosystem) => ({ ecosystem, apps: 0, open: 0 })));
    expect(ECOSYSTEMS).toEqual(["npm", "Packagist", "Go", "PyPI", "Maven", "crates.io"]);
  });

  it("counts open advisories and distinct apps per ecosystem", () => {
    const s = ecosystemSummary([row(), row({ package: "vite" }), row({ appId: "a2", app: "blog" }), row({ appId: "a3", ecosystem: "Packagist" })]);
    expect(s.find((x) => x.ecosystem === "npm")).toEqual({ ecosystem: "npm", apps: 2, open: 3 });
    expect(s.find((x) => x.ecosystem === "Packagist")).toEqual({ ecosystem: "Packagist", apps: 1, open: 1 });
    expect(s.find((x) => x.ecosystem === "Go")).toEqual({ ecosystem: "Go", apps: 0, open: 0 });
  });
});

describe("openAdvisories", () => {
  it("returns the open rows of watched apps, worst severity first", async () => {
    h.current = fakeDb([[
      { appId: "a1", app: "shop", package: "vite", installed: "5.0.0", fixed: null, severity: "low", ecosystem: "npm", file: null },
      { appId: "a1", app: "shop", package: "next", installed: "15.0.0", fixed: "15.2.3", severity: "critical", ecosystem: "npm", file: "package-lock.json" },
    ]]);
    const rows = await openAdvisories("ws1");
    expect(rows.map((r) => r.package)).toEqual(["next", "vite"]);
  });
});

describe("scannedAppCount", () => {
  it("counts the watched apps whose repository was scanned", async () => {
    h.current = fakeDb([[{ n: 4 }]]);
    expect(await scannedAppCount(null)).toBe(4);
  });
});
