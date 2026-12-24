import { createElement as h, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./app-menu", () => ({ AppMenu: () => "[menu]" }));
vi.mock("@/components/hover-link", () => ({ HoverLink: ({ href, children }: { href: string; children: unknown }) => h("a", { href }, children as never) }));

import type { AppSummary } from "@/lib/data/apps-db";
import { appListRows } from "./app-table";

const now = new Date("2026-12-15T05:00:00Z");
const base: AppSummary = {
  id: "a1", name: "kasir", gone: false, state: "ok", stateSince: null, domain: "kasir.example.id", framework: null, productionBranch: null, createdAt: null,
  teamName: null, teamSlug: null, repo: null, repoType: null, functionRegions: [], domainLines: { primary: null, others: [] } as unknown as AppSummary["domainLines"],
  monitors: [], lastDeploy: null, uptime30: null, response: { hourly: [], p95: null, p50: null }, days: new Map(), security: null, database: null, dbPaused: false,
  pageViews: null, pageViewsNote: null, byAddress: false, language: null, host: null,
};
const render = (a: Partial<AppSummary>) => {
  const [r] = appListRows([{ ...base, ...a }], { compact: false, canAct: false, now, book: { apps: {}, dbs: {} } as never });
  return { html: renderToStaticMarkup(h(Fragment, null, r.row)), text: r.text };
};

// Watchbell 1.9 (mockup "Applications"): an app added by address shows its language and the yellow "added by URL" chip.
describe("Applications list: apps added by address", () => {
  it("shows the language, the host and the added by URL chip", () => {
    const { html, text } = render({ byAddress: true, language: "php", framework: "Laravel", host: "Render" });
    expect(html).toContain("added by URL");
    expect(html).toContain("PHP · Laravel");
    expect(html).toContain("Render");
    // The filter finds it by its language and the chip.
    expect(text).toContain("PHP");
    expect(text).toContain("added by URL");
  });

  it("an app added by address with no repository has no language line but keeps the chip", () => {
    const { html } = render({ byAddress: true, language: null, host: "VPS (own server)" });
    expect(html).toContain("added by URL");
    expect(html).toContain("VPS (own server)");
    expect(html).not.toContain("PHP");
  });

  it("a synced Vercel app shows neither", () => {
    const { html } = render({ byAddress: false, framework: "nextjs" });
    expect(html).not.toContain("added by URL");
  });
});
