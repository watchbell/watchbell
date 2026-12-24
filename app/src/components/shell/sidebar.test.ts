import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/overview", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("@/app/(console)/workspaces/actions", () => ({ switchWorkspace: vi.fn() }));

import { Sidebar } from "./sidebar";

const NOW = Date.UTC(2026, 11, 25, 12);
const render = (released: Record<string, string>) => renderToStaticMarkup(h(Sidebar, {
  role: "owner", ext: { nav: [], palette: [] }, released,
  collector: { lastRunAt: null, now: NOW }, alerts: null, mobileOpen: true, onNavigate: () => {},
}));
const row = (out: string, href: string) => out.match(new RegExp(`<a[^>]*href="${href}"[^>]*>.*?</a>`))?.[0] ?? "";

describe("Sidebar NEW / UPDATED tags", () => {
  it("tags Add an app as NEW and Applications as UPDATED inside the 30-day window", () => {
    const out = render({ "1.9": "2026-12-20" });
    expect(row(out, "/apps/add")).toContain(">NEW<");
    expect(row(out, "/apps/add")).toContain("(new)");
    expect(row(out, "/apps")).toContain(">UPDATED<");
    expect(row(out, "/apps")).toContain("(updated)");
    expect(row(out, "/overview")).not.toMatch(/NEW|UPDATED/);
  });
  it("shows no tag once the window has passed or when there is no release date", () => {
    expect(render({ "1.9": "2026-10-01" })).not.toMatch(/>NEW<|>UPDATED</);
    expect(render({})).not.toMatch(/>NEW<|>UPDATED</);
  });
});
