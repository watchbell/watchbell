import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const readDeployState = vi.hoisted(() => vi.fn());
vi.mock("./deploy-actions", () => ({ startDeploy: vi.fn(), readDeployState }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/confirm-dialog", () => ({
  ConfirmDialog: ({ title, trigger }: { title: string; trigger: ReactNode }) => h("div", { "data-confirm": title }, trigger),
}));

import { AliasProvider } from "@/components/alias";
import type { DeployState } from "@/lib/deploy/dispatch";
import { EMPTY_BOOK } from "@/lib/view/display-name";
import { DEPLOY_WHY } from "@/lib/providers/github-write";
import { DeployButton, deployConfirm, LazyDeployButton } from "./deploy-button";

const state: DeployState = { workflow: ".github/workflows/deploy.yml", canDispatch: true, why: null, running: false, repo: "acme/shop", branches: ["main", "feature/x"] };
const render = (o: Partial<DeployState> = {}) => renderToStaticMarkup(h(DeployButton, { appId: "a1", state: { ...state, ...o } }));

describe("deployConfirm", () => {
  it("names the branch, the repository and the workflow file", () => {
    expect(deployConfirm("main", "acme/shop", ".github/workflows/deploy.yml")).toBe("Deploy main of acme/shop with deploy.yml?");
  });
});

describe("DeployButton", () => {
  it("renders only when canDispatch: a branch select (default branch first) and the confirm", () => {
    const html = render();
    expect(html).toContain("Deploy main of acme/shop with deploy.yml?");
    expect(html).toContain(">Deploy</button>");
    expect(html).toMatch(/<select[^>]*aria-label="Branch to deploy"/);
    expect(html.indexOf(">main</option>")).toBeLessThan(html.indexOf(">feature/x</option>"));
  });
  it("screenshot mode hides the repository in the confirm", () => {
    const html = renderToStaticMarkup(h(AliasProvider, { book: EMPTY_BOOK, shot: true, children: h(DeployButton, { appId: "a1", state }) }));
    expect(html).toContain("Deploy main of owner/");
    expect(html).not.toContain("acme/shop");
    expect(html).not.toContain("acme");
  });
  it("shows the why line, with a link to Connections, instead of the button", () => {
    const html = render({ canDispatch: false, why: DEPLOY_WHY });
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<select");
    expect(html).toContain("To deploy from Watchbell, give the PR-write token Actions: Read and write");
    expect(html).toContain('href="/connections?provider=github_write"');
  });
  it("renders nothing when it can't dispatch and there is nothing to say", () => {
    expect(render({ canDispatch: false, why: null })).toBe("");
  });
  it("while a run is queued or in progress the button waits", () => {
    const html = render({ running: true });
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain("A run is in progress");
  });
});

// Task 9 ruling: deployState (up to two GitHub reads) runs only when the Deployments tab is shown, never while the app
// page renders. The panel asks for it from the browser once it is visible.
describe("LazyDeployButton", () => {
  it("renders only an empty placeholder and reads nothing while the page renders", () => {
    const html = renderToStaticMarkup(h(LazyDeployButton, { appId: "a1" }));
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<select");
    expect(html.replace(/<[^>]+>/g, "")).toBe("");
    expect(readDeployState).not.toHaveBeenCalled();
  });
  it("once read, shows the permission line when the workflow can't be started from here", () => {
    const html = renderToStaticMarkup(h(LazyDeployButton, { appId: "a1", initial: { ...state, canDispatch: false, why: DEPLOY_WHY } }));
    expect(html).toContain("To deploy from Watchbell, give the PR-write token Actions: Read and write");
    expect(html).not.toContain("<button");
  });
  it("once read, shows the branch select and Deploy when it can", () => {
    expect(renderToStaticMarkup(h(LazyDeployButton, { appId: "a1", initial: state }))).toContain(">Deploy</button>");
  });
});
