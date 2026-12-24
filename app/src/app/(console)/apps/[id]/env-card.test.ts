import { describe, expect, it, vi } from "vitest";

vi.mock("./env-actions", () => ({ envCheckAction: vi.fn() }));

import { envExampleNote, envFindingText } from "./env-card";

describe("envFindingText", () => {
  it("says what each finding means, in plain words", () => {
    expect(envFindingText({ kind: "missing-production", key: "RESEND_API_KEY" })).toBe("RESEND_API_KEY is in .env.example but not set for Production");
    expect(envFindingText({ kind: "preview-only", key: "BETA" })).toBe("BETA is set for Preview or Development only");
    expect(envFindingText({ kind: "public-secret", key: "NEXT_PUBLIC_X_SECRET" })).toBe("NEXT_PUBLIC_X_SECRET is sent to the browser (NEXT_PUBLIC_) but its name looks secret");
    expect(envFindingText({ kind: "not-in-example", key: "OLD_ID" })).toBe("OLD_ID is set for Production but not listed in .env.example");
  });
});

describe("envExampleNote", () => {
  it("names GitHub when it isn't connected, instead of a bare couldn't be read", () => {
    expect(envExampleNote("no-github")).toBe("GitHub isn't connected, or its token can't be read, so .env.example wasn't compared.");
    expect(envExampleNote("unreadable")).toBe("The repository's .env.example couldn't be read.");
  });
});

// Watchbell 1.9 (spec §3): an app added by address has no Vercel project, so Environment says it needs host sync and
// offers nothing that would call Vercel.
describe("EnvHostSyncCard", () => {
  it("says the host needs syncing and has no Check now", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { envCheckAction } = await import("./env-actions");
    const { EnvHostSyncCard } = await import("./env-card");
    const html = renderToStaticMarkup(createElement(EnvHostSyncCard, { host: "Render" }));
    expect(html).toContain("needs host sync");
    expect(html).toContain("Watchbell can&#x27;t read env on Render yet.");
    expect(html).not.toContain("Check now");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Vercel");
    expect(envCheckAction).not.toHaveBeenCalled();
  });

  it("names no host when none is known", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { EnvHostSyncCard } = await import("./env-card");
    expect(renderToStaticMarkup(createElement(EnvHostSyncCard, { host: null }))).toContain("Watchbell can&#x27;t read env on this host yet.");
  });
});
