import { beforeEach, describe, expect, it, vi } from "vitest";
import { dependencyVulns } from "@/db/schema";
import { fakeDb } from "@/lib/data/fake-db";

const h = vi.hoisted(() => ({ current: null as null | { db: () => unknown } }));
vi.mock("@/db/client", () => ({ db: () => (h.current as { db: () => unknown }).db() }));
vi.mock("@/lib/env", () => ({ serverEnv: () => ({ OPS_ENCRYPTION_KEY: Buffer.alloc(32, 4).toString("base64") }) }));

import { appDepsView } from "./deps-db";
import { repoDepsView } from "./repos-db";

const REPO = { id: "33333333-3333-4333-8333-333333333333", fullName: "acme/acme-shop" };
const now = new Date("2026-12-15T08:00:00Z");
const guzzle = { package: "guzzlehttp/guzzle", installedVersion: "7.0.0", vulnId: "GHSA-guzz", severity: "high", fixedVersion: "7.4.5", summary: "s", aliases: [], dev: false, direct: false, firstSeenAt: now, ecosystem: "Packagist" };
// The fields a recorded select asked for (fake-db records them as the "select" call).
const selected = (q: { method: string; args: unknown[] }[]) => q.find((c) => c.method === "select")?.args[0] as Record<string, unknown>;

beforeEach(() => { h.current = null; });

// Watchbell 1.9: the Dependencies card reads each advisory's ecosystem (the OSV.dev · <Eco> chip, the "later step"
// line, npm-only fix counts), so every view built for it selects the column.
describe("the Dependencies card's views keep each advisory's ecosystem (1.9)", () => {
  it("repoDepsView (the repository's Dependencies tab) selects ecosystem and passes it on", async () => {
    const f = fakeDb([[], [guzzle]]);
    h.current = f;
    const v = await repoDepsView(REPO);
    expect(selected(f.queries[1]).ecosystem).toBe(dependencyVulns.ecosystem);
    expect(v.vulns[0]).toMatchObject({ package: "guzzlehttp/guzzle", ecosystem: "Packagist" });
  });

  it("appDepsView (the app page) selects ecosystem too", async () => {
    const f = fakeDb([[REPO], [], [guzzle], [], []]);
    h.current = f;
    const v = await appDepsView("22222222-2222-4222-8222-222222222222");
    const vulnQuery = f.queries.find((q) => "vulnId" in (selected(q) ?? {}))!;
    expect(selected(vulnQuery).ecosystem).toBe(dependencyVulns.ecosystem);
    expect(v.vulns[0]).toMatchObject({ ecosystem: "Packagist" });
  });
});
