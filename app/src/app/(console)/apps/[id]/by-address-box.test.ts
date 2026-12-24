import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./by-address-actions", () => ({ editAppByAddress: vi.fn(), removeAppByAddress: vi.fn() }));
vi.mock("@/components/confirm-dialog", () => ({
  ConfirmDialog: ({ title, body, trigger }: { title: string; body: string; trigger: ReactNode }) => h("div", { "data-confirm": title, "data-body": body }, trigger),
}));

import { AliasProvider } from "@/components/alias";
import type { ByAddressView } from "@/lib/data/manual-apps-db";
import { EMPTY_BOOK } from "@/lib/view/display-name";
import { ByAddressBox } from "./by-address-box";

const view: ByAddressView = {
  url: "https://kasir.example.id", host: "Render", language: "php", framework: "Laravel", rootDir: null, workflow: ".github/workflows/deploy.yml",
  repo: { id: "r1", fullName: "acme/kasir" },
};
const render = (o: { view?: Partial<ByAddressView>; canEdit?: boolean; owner?: boolean } = {}) => renderToStaticMarkup(h(ByAddressBox, {
  app: { id: "a1", name: "Kasir" }, view: { ...view, ...o.view }, repos: [{ id: "r1", fullName: "acme/kasir" }], hosts: ["VPS (own server)", "Render"],
  canEdit: o.canEdit ?? true, owner: o.owner ?? false,
}));

// Watchbell 1.9 (spec §2 last bullet): Details › Added by address.
describe("ByAddressBox", () => {
  it("shows what Watchbell knows about the app", () => {
    const html = render();
    expect(html).toContain("Added by address");
    expect(html).toContain("https://kasir.example.id");
    expect(html).toContain("Render");
    expect(html).toContain("PHP · Laravel");
    expect(html).toContain("acme/kasir");
    expect(html).toContain("the repository root");
    expect(html).toContain("deploy.yml");
  });

  it("screenshot mode hides the app's name, address and repository", () => {
    const html = renderToStaticMarkup(h(AliasProvider, { book: EMPTY_BOOK, shot: true, children: h(ByAddressBox, {
      app: { id: "a1", name: "Kasir" }, view, repos: [], hosts: ["Render"], canEdit: false, owner: true,
    }) }));
    expect(html).toContain("Added by address");
    expect(html).not.toContain("kasir.example.id");
    expect(html).not.toContain("acme/kasir");
    expect(html).not.toContain("Remove Kasir?");
  });

  it("an operator gets Edit but not Remove", () => {
    const html = render({ canEdit: true, owner: false });
    expect(html).toContain(">Edit</button>");
    expect(html).not.toContain("Remove");
  });

  it("the owner gets Remove behind a confirm that says the monitors go with it", () => {
    const html = render({ owner: true });
    expect(html).toContain('data-confirm="Remove Kasir?"');
    expect(html).toContain("Its monitors with their history");
  });

  it("a viewer gets neither", () => {
    const html = render({ canEdit: false, owner: false });
    expect(html).not.toContain("<button");
  });

  it("no deploy workflow picked: says how one is picked", () => {
    expect(render({ view: { workflow: null } })).toContain("Not picked yet.");
  });

  it("no repository: no folder or workflow lines", () => {
    const html = render({ view: { repo: null, language: null, framework: null, workflow: null } });
    expect(html).toContain("Link a repository to tell it");
    expect(html).not.toContain("Deploy workflow");
  });
});
