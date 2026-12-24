import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "@/lib/data/fake-db";

const m = vi.hoisted(() => ({ current: null as null | { db: () => unknown } }));
vi.mock("@/db/client", () => ({ db: () => (m.current as { db: () => unknown }).db() }));
vi.mock("@/lib/auth", () => ({ pageGate: async () => ({ ok: true, member: { role: "owner" } }) }));
vi.mock("../connections/account-dialog", () => ({ AccountDialog: ({ triggerLabel }: { triggerLabel: string }) => h("button", null, triggerLabel) }));
vi.mock("../connections/sync-dialog", () => ({ SyncButton: ({ label }: { label: string }) => h("button", null, label) }));

import WelcomePage from "./page";

// Reads, in order: the providers, the Vercel account, a watched resource, a watched app added by address.
const render = async (results: unknown[][]) => {
  m.current = fakeDb(results);
  return renderToStaticMarkup(await WelcomePage());
};

beforeEach(() => { m.current = null; });

// Watchbell 1.9: an app that isn't on Vercel can be added by its address from the first-run page too.
describe("Welcome", () => {
  it("has an Add an app by its address step linking to /apps/add", async () => {
    const html = await render([[], [], [], []]);
    expect(html).toContain("Add an app by its address");
    expect(html).toContain('href="/apps/add"');
  });

  it("the step is done once a watched app was added by address", async () => {
    const html = await render([[{ p: "manual" }], [], [{ id: "a1" }], [{ id: "a1" }]]);
    const step = html.slice(html.indexOf("Add an app by its address") - 400, html.indexOf("Add an app by its address"));
    expect(step).toContain('aria-label="Done"');
  });
});
