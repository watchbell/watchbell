import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./deploy-button", () => ({ LazyDeployButton: ({ appId }: { appId: string }) => `[deploy panel ${appId}]` }));
vi.mock("../../deployments/deploy-row-actions", () => ({ DeployRowActions: () => "[vercel actions]" }));
vi.mock("@/components/hover-link", () => ({ HoverLink: ({ href, children }: { href: string; children: unknown }) => h("a", { href }, children as never) }));

import type { DeploymentRow } from "@/lib/data/deployments-db";
import { ActionsDeploysCard } from "./by-address-deploys";

const now = new Date("2026-12-15T05:00:00Z");
const at = new Date("2026-12-15T03:00:00Z");
const run = (o: Partial<DeploymentRow> = {}): DeploymentRow => ({
  id: "d1", externalId: "gha:acme/kasir:42", state: "ready", target: "production", branch: "main", commitSha: "a1b2c3d4e5", commitMessage: "fix: receipt tax",
  url: "https://github.com/acme/kasir/actions/runs/42", createdAt: at, buildingAt: at, readyAt: at, isCurrent: false, isPreviousProduction: false,
  appId: "app-2", appName: "kasir", source: "github-actions", ...o,
});
const render = (o: Partial<Parameters<typeof ActionsDeploysCard>[0]> = {}) => renderToStaticMarkup(h(ActionsDeploysCard, {
  appId: "app-2", rows: [run()], workflow: ".github/workflows/deploy.yml", hasRepo: true, canAct: true, now, ...o,
}));

// Watchbell 1.9 (spec §3–4, mockup app page › Deployments): the runs of the deploy workflow, and the Deploy panel.
describe("ActionsDeploysCard", () => {
  it("lists the runs with a link to each on GitHub, never a Vercel action", () => {
    const html = render();
    expect(html).toContain("GitHub Actions · deploy.yml");
    expect(html).toContain("fix: receipt tax");
    expect(html).toContain('href="https://github.com/acme/kasir/actions/runs/42"');
    expect(html).not.toContain("[vercel actions]");
  });

  it("offers the Deploy panel to operators, loaded lazily (no GitHub read while rendering)", () => {
    expect(render()).toContain("[deploy panel app-2]");
    expect(render({ canAct: false })).not.toContain("[deploy panel");
  });

  it("no runs yet: says where they come from", () => {
    const html = render({ rows: [] });
    expect(html).toContain("No runs of deploy.yml yet.");
  });

  it("no deploy workflow known: says how one is picked, and offers no Deploy", () => {
    const html = render({ rows: [], workflow: null });
    expect(html).toContain("No deploy workflow yet.");
    expect(html).not.toContain("[deploy panel");
  });

  it("no repository: says that deploy history needs one", () => {
    const html = render({ rows: [], workflow: null, hasRepo: false });
    expect(html).toContain("Link a repository to see its deploy runs.");
    expect(html).not.toContain("[deploy panel");
  });
});
