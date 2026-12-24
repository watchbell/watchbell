import { describe, expect, it } from "vitest";
import { type Advisory, BATCH_MAX, batchBodies, cveOf, cvss3Score, findings, fixedFor, parseAdvisory, parseBatch, scoreSeverity, severityOf } from "./osv";
import type { Dep } from "./lockfile";

const affected = (name: string, events: object[]) => [{ package: { name, ecosystem: "npm" }, ranges: [{ type: "SEMVER", events }] }];

describe("querybatch", () => {
  it("splits into batches of 1,000 npm queries", () => {
    const deps: Dep[] = Array.from({ length: BATCH_MAX + 1 }, (_, i) => ({ name: `p${i}`, version: "1.0.0", dev: false, ecosystem: "npm" }));
    const b = batchBodies(deps);
    expect(b).toHaveLength(2);
    expect(b[0].queries).toHaveLength(BATCH_MAX);
    expect(b[1].queries).toEqual([{ package: { name: `p${BATCH_MAX}`, ecosystem: "npm" }, version: "1.0.0" }]);
  });

  it("reads the ids per query in order; a wrong shape or count → null", () => {
    expect(parseBatch({ results: [{ vulns: [{ id: "GHSA-aaaa-bbbb-cccc", modified: "x" }] }, {}] }, 2)).toEqual([["GHSA-aaaa-bbbb-cccc"], []]);
    expect(parseBatch({ results: [{}] }, 2)).toBeNull();
    expect(parseBatch({}, 0)).toBeNull();
    expect(parseBatch({ results: [{ vulns: [{ id: "../x" }] }] }, 1)).toEqual([[]]);
  });
});

describe("severity", () => {
  it("GitHub's label first", () => {
    expect(severityOf({ database_specific: { severity: "CRITICAL" } })).toBe("critical");
    expect(severityOf({ database_specific: { severity: "MODERATE" } })).toBe("moderate");
    expect(severityOf({ database_specific: { severity: "MEDIUM" } })).toBe("moderate");
  });

  it("then a CVSS v3 vector's base score", () => {
    expect(cvss3Score("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H")).toBe(9.8);
    expect(cvss3Score("CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N")).toBe(6.1);
    expect(cvss3Score("CVSS:3.0/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H")).toBe(7.5);
    expect(cvss3Score("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N")).toBe(0);
    expect(cvss3Score("CVSS:4.0/AV:N")).toBeNull();
    expect(cvss3Score("CVSS:3.1/AV:X/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H")).toBeNull();
    expect(severityOf({ severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H" }] })).toBe("critical");
    expect([9, 7, 4, 0.1, 0].map(scoreSeverity)).toEqual(["critical", "high", "moderate", "low", "unknown"]);
  });

  it("a malicious package is critical; nothing readable is unknown", () => {
    expect(severityOf({ id: "MAL-2025-1" })).toBe("critical");
    expect(severityOf({ id: "GHSA-x" })).toBe("unknown");
  });
});

describe("parseAdvisory", () => {
  it("keeps id, CVE aliases, a one-line summary ≤ 200 and the withdrawn flag", () => {
    const a = parseAdvisory({ id: "GHSA-aaaa-bbbb-cccc", aliases: ["CVE-2025-29927", "CVE-2025-29927", "bad alias!"], summary: `  Auth   bypass ${"x".repeat(300)}`, withdrawn: "2025-01-01", affected: [] })!;
    expect(a.aliases).toEqual(["CVE-2025-29927"]);
    expect(a.summary.startsWith("Auth bypass x")).toBe(true);
    expect(a.summary).toHaveLength(200);
    expect(a.withdrawn).toBe(true);
    expect(parseAdvisory({ details: "x" })).toBeNull();
    expect(parseAdvisory({ id: "GHSA-1", details: "First line\nsecond" })?.summary).toBe("First line");
    expect(cveOf(["GHSA-1", "CVE-2024-1"])).toBe("CVE-2024-1");
    expect(cveOf([])).toBeNull();
  });
});

describe("fixedFor", () => {
  it("the lowest fix among the package's ranges that hold the version", () => {
    const aff = [
      ...affected("next", [{ introduced: "0" }, { fixed: "14.2.25" }, { introduced: "15.0.0" }, { fixed: "15.2.3" }]),
      ...affected("next", [{ introduced: "15.0.0" }, { fixed: "15.1.0" }]),
      ...affected("other", [{ introduced: "0" }, { fixed: "1.0.0" }]),
    ];
    expect(fixedFor(aff, "next", "15.0.5")).toBe("15.1.0");
    expect(fixedFor(aff, "next", "14.0.0")).toBe("14.2.25");
    expect(fixedFor(aff, "next", "15.3.0")).toBeNull();
    expect(fixedFor(affected("x", [{ introduced: "0" }, { last_affected: "2.0.0" }]), "x", "1.0.0")).toBeNull();
  });
});

describe("findings", () => {
  it("joins each dependency's ids with the advisories; withdrawn or unread ones are skipped", () => {
    const adv = new Map<string, Advisory>([
      ["GHSA-a", { id: "GHSA-a", aliases: ["CVE-2025-1"], summary: "Bad", severity: "high", withdrawn: false, affected: affected("next", [{ introduced: "0" }, { fixed: "15.2.3" }]) }],
      ["GHSA-w", { id: "GHSA-w", aliases: [], summary: "", severity: "low", withdrawn: true, affected: [] }],
    ]);
    const deps: Dep[] = [{ name: "next", version: "15.0.0", dev: false, ecosystem: "npm" }, { name: "vitest", version: "1.0.0", dev: true, ecosystem: "npm" }];
    expect(findings(deps, [["GHSA-a", "GHSA-w"], ["GHSA-missing"]], adv)).toEqual([
      { package: "next", installedVersion: "15.0.0", vulnId: "GHSA-a", aliases: ["CVE-2025-1"], severity: "high", fixedVersion: "15.2.3", summary: "Bad", dev: false, source: "osv", ecosystem: "npm", file: null },
    ]);
  });
});

// Watchbell 1.9: other ecosystems. Each dependency is queried in its own ecosystem, and an advisory's ranges are read
// only for the package of that ecosystem.
describe("ecosystems", () => {
  it("batchBodies uses each dep's ecosystem", () => {
    const deps: Dep[] = [{ name: "guzzlehttp/guzzle", version: "7.0.0", dev: false, ecosystem: "Packagist" }, { name: "next", version: "15.0.0", dev: false, ecosystem: "npm" }];
    expect(batchBodies(deps)[0].queries).toEqual([
      { package: { name: "guzzlehttp/guzzle", ecosystem: "Packagist" }, version: "7.0.0" },
      { package: { name: "next", ecosystem: "npm" }, version: "15.0.0" },
    ]);
  });

  it("Go versions are queried without go.mod's leading v (OSV's Go ranges have none)", () => {
    const deps: Dep[] = [{ name: "golang.org/x/net", version: "v0.17.0", dev: false, ecosystem: "Go" }];
    expect(batchBodies(deps)[0].queries).toEqual([{ package: { name: "golang.org/x/net", ecosystem: "Go" }, version: "0.17.0" }]);
    const aff = [{ package: { name: "golang.org/x/net", ecosystem: "Go" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "0.23.0" }] }] }];
    expect(fixedFor(aff, "golang.org/x/net", "v0.17.0", "Go")).toBe("0.23.0");
  });

  it("findings does not match an npm advisory to a PyPI package of the same name", () => {
    const aff = [
      { package: { name: "requests", ecosystem: "npm" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "2.5.0" }] }] },
      { package: { name: "requests", ecosystem: "PyPI" }, ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "0" }, { fixed: "2.31.0" }] }] },
    ];
    const adv = new Map<string, Advisory>([["GHSA-r", { id: "GHSA-r", aliases: [], summary: "Leak", severity: "moderate", withdrawn: false, affected: aff }]]);
    const deps: Dep[] = [{ name: "requests", version: "2.0.0", dev: false, ecosystem: "PyPI" }];
    // A stored npm row of the same name, version and advisory is not reused for the PyPI package.
    const known = new Map([["requests@2.0.0|GHSA-r", { package: "requests", installedVersion: "2.0.0", vulnId: "GHSA-r", aliases: [], severity: "low" as const, fixedVersion: "2.5.0", summary: "npm", dev: false, source: "osv" as const }]]);
    expect(findings(deps, [["GHSA-r"]], adv, known, { PyPI: "requirements.txt" })).toEqual([
      { package: "requests", installedVersion: "2.0.0", vulnId: "GHSA-r", aliases: [], severity: "moderate", fixedVersion: "2.31.0", summary: "Leak", dev: false, source: "osv", ecosystem: "PyPI", file: "requirements.txt" },
    ]);
    // Only the npm range: no fix is read for the PyPI package.
    expect(fixedFor([aff[0]], "requests", "2.0.0", "PyPI")).toBeNull();
  });

  it("PyPI names compare the PEP 503 way", () => {
    const aff = [{ package: { name: "Django", ecosystem: "PyPI" }, ranges: [{ type: "ECOSYSTEM", events: [{ introduced: "4.0" }, { fixed: "4.2.1" }] }] }];
    expect(fixedFor(aff, "django", "4.1.0", "PyPI")).toBe("4.2.1");
  });
});
