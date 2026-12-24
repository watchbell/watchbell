import { createElement as h, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./deploy-row-actions", () => ({ DeployRowActions: ({ actions }: { actions: string[] }) => `[vercel actions: ${actions.join(",")}]` }));
vi.mock("@/components/hover-link", () => ({ HoverLink: ({ href, children }: { href: string; children: unknown }) => h("a", { href }, children as never) }));

import type { DeploymentRow } from "@/lib/data/deployments-db";
import { deploymentRows } from "./deployment-rows";

const now = new Date("2026-12-15T05:00:00Z");
const at = new Date("2026-12-15T03:00:00Z");
const row = (o: Partial<DeploymentRow>): DeploymentRow => ({
  id: "d1", externalId: "dpl_1", state: "ready", target: "production", branch: "main", commitSha: "a1b2c3d4e5", commitMessage: "fix: receipt tax", url: "shop-abc.vercel.app",
  createdAt: at, buildingAt: at, readyAt: at, isCurrent: true, isPreviousProduction: false, appId: "app-1", appName: "shop", source: null, ...o,
});
const html = (list: DeploymentRow[]) => deploymentRows(list, { canAct: true, now }).map((r) => renderToStaticMarkup(h(Fragment, null, r.row)));

// Task 8 ruling: a GitHub Actions run of an app added by address is no Vercel deployment, so it never offers Redeploy,
// Promote, Roll back or any other Vercel action; it links to its run on GitHub instead.
describe("deploymentRows and GitHub Actions runs", () => {
  const gha = row({
    id: "d2", externalId: "gha:acme/kasir:42", appId: "app-2", appName: "kasir", source: "github-actions", url: "https://github.com/acme/kasir/actions/runs/42",
  });

  it("a GitHub Actions row has no Vercel actions and links to its run", () => {
    const [out] = html([gha]);
    expect(out).not.toContain("[vercel actions");
    expect(out).toContain('href="https://github.com/acme/kasir/actions/runs/42"');
    expect(out).toContain("GitHub Actions");
  });

  it("a Vercel row next to it keeps its actions, and the run doesn't count as one of its app's deployments", () => {
    const [vercel, run] = html([row({}), { ...gha, isCurrent: true }]);
    expect(vercel).toContain("[vercel actions:");
    expect(run).not.toContain("[vercel actions");
  });

  it("a run whose stored url isn't on github.com gets no link", () => {
    const [out] = html([{ ...gha, url: "https://evil.example/x" }]);
    expect(out).not.toContain("evil.example");
    expect(out).not.toContain("[vercel actions");
  });

  it("viewers get no controls on either kind of row", () => {
    const out = deploymentRows([row({}), gha], { canAct: false, now }).map((r) => renderToStaticMarkup(h(Fragment, null, r.row)));
    expect(out.join("")).not.toContain("[vercel actions");
  });
});
