import { describe, expect, it } from "vitest";
import { onVercel } from "./vercel-env";

// 1.8.10: self-host pages loaded /_vercel/insights/script.js, which only exists on Vercel (404 + MIME errors).
describe("onVercel", () => {
  it("is true only when Vercel set VERCEL=1", () => {
    expect(onVercel({})).toBe(false);
    expect(onVercel({ VERCEL: "1" })).toBe(true);
    expect(onVercel({ VERCEL: "0" })).toBe(false);
    expect(onVercel({ VERCEL: "" })).toBe(false);
  });

  // Final review: the self-host package is built by the export script, whose shell may carry VERCEL=1 (a vercel env
  // pull, CI). The mode is set at build and at run time, so a self-host build never loads the script.
  it("is false for a self-host build even when VERCEL=1 leaked into it", () => {
    expect(onVercel({ VERCEL: "1", WATCHBELL_MODE: "selfhost" })).toBe(false);
    expect(onVercel({ VERCEL: "1", WATCHPOST_MODE: "selfhost" })).toBe(false);
    expect(onVercel({ VERCEL: "1", WATCHBELL_MODE: "demo" })).toBe(true);
  });
});
