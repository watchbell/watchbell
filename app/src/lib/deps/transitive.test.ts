import { describe, expect, it } from "vitest";
import { prDir } from "./auto-policy";
import {
  copiesOf, isTransitivePr, npmLockVersion, transitiveBranch, transitiveOutcome, transitivePrBody, transitiveTargets, transitiveTitle,
  type TransitiveVuln,
} from "./transitive";

// Watchbell 1.8.8 (docs/superpowers/specs/2026-12-04-watchbell-transitive-dependency-fixes-design.md): planning a
// lockfile-only PR for transitive advisories.
const v = (pkg: string, from: string, to: string | null, o: Partial<TransitiveVuln> = {}): TransitiveVuln =>
  ({ package: pkg, installedVersion: from, fixedVersion: to, vulnId: `GHSA-${pkg}-${from}`, severity: "high", dev: false, direct: false, ...o });
const lock = (pkgs: Record<string, string>) =>
  JSON.stringify({ lockfileVersion: 3, packages: { "": {}, ...Object.fromEntries(Object.entries(pkgs).map(([k, ver]) => [k, { version: ver }])) } });

describe("transitive fix planning (1.8.8)", () => {
  it("targets transitive rows with a fix, valid names only, sorted, at most 50", () => {
    expect(transitiveTargets([v("minimatch", "11.0.4", "11.0.7"), v("next", "16.0.0", "16.4.6", { direct: true }), v("glob", "14.0.3", "14.0.6"), v("ws", "8.0.0", null), v("JSONStream", "1.3.1", "1.3.5"), v("bad name", "1.0.0", "1.0.1")]))
      .toEqual({ names: ["JSONStream", "glob", "minimatch"], more: 0 });
    const many = Array.from({ length: 60 }, (_, i) => v(`p${String(i).padStart(2, "0")}`, "1.0.0", "1.0.1"));
    expect(transitiveTargets(many)).toMatchObject({ more: 10 });
    expect(transitiveTargets(many).names).toHaveLength(50);
  });

  it("names the branch from the folder, the base sha and the names", () => {
    const b = transitiveBranch("apps/web", "a".repeat(40), ["glob", "minimatch"]);
    expect(b).toMatch(/^watchpost\/deps-[0-9a-f]{8}$/);
    expect(transitiveBranch("apps/web", "b".repeat(40), ["glob", "minimatch"])).not.toBe(b);
    expect(transitiveBranch(null, "a".repeat(40), ["glob", "minimatch"])).not.toBe(b);
    expect(transitiveBranch("apps/web", "a".repeat(40), ["glob", "minimatch"])).toBe(b);
  });

  it("titles the PR so prDir reads the folder, and recognises it", () => {
    expect(transitiveTitle(3, "apps/web")).toBe("Watchbell: update 3 vulnerable packages in apps/web (transitive)");
    expect(prDir(transitiveTitle(3, "apps/web"))).toBe("apps/web");
    expect(transitiveTitle(1, null)).toBe("Watchbell: update 1 vulnerable packages (transitive)");
    expect(isTransitivePr(transitiveTitle(3, null))).toBe(true);
    expect(isTransitivePr("Watchbell: update 2 vulnerable packages (next, vite)")).toBe(false);
  });

  it("reads every copy of a name, nested ones too, and the lockfile version", () => {
    const text = lock({ "node_modules/minimatch": "3.1.5", "node_modules/glob/node_modules/minimatch": "11.0.4", "node_modules/@scope/x/node_modules/minimatch": "11.0.4", "node_modules/glob": "14.0.3" });
    expect(copiesOf(text, new Set(["minimatch"]))).toEqual(new Map([["minimatch", ["11.0.4", "3.1.5"]]]));
    expect(npmLockVersion(text)).toBe(3);
    expect(npmLockVersion(JSON.stringify({ lockfileVersion: 1, dependencies: {} }))).toBe(1);
    expect(npmLockVersion("not json")).toBeNull();
  });

  it("counts only copies in the advisory's major (Review Focus 1)", () => {
    const vulns = [v("minimatch", "11.0.4", "11.0.7"), v("minimatch", "3.0.4", "3.1.2", { dev: true })];
    const before = new Map([["minimatch", ["11.0.4", "3.0.4"]]]);
    // Final review I1: the 11.x advisory is fixed even though 3.x isn't, so the package is in both lists and a PR opens.
    expect(transitiveOutcome(vulns, before, new Map([["minimatch", ["11.0.10", "3.0.4"]]]))).toEqual({
      fixed: [{ package: "minimatch", before: ["11.0.4", "3.0.4"], after: ["11.0.10", "3.0.4"], vulnIds: ["GHSA-minimatch-11.0.4"], dev: false }],
      open: [{ package: "minimatch", vulnIds: ["GHSA-minimatch-3.0.4"], why: "partly" }],
    });
    expect(transitiveOutcome(vulns, before, new Map([["minimatch", ["11.0.10", "3.1.5"]]])).fixed).toEqual([
      { package: "minimatch", before: ["11.0.4", "3.0.4"], after: ["11.0.10", "3.1.5"], vulnIds: ["GHSA-minimatch-11.0.4", "GHSA-minimatch-3.0.4"], dev: false },
    ]);
  });

  it("says a package that didn't move needs its parent updated, and writes the PR body", () => {
    const o = transitiveOutcome([v("glob", "7.2.3", "9.0.0"), v("cross-spawn", "7.0.6", "7.1.0", { dev: true })],
      new Map([["glob", ["7.2.3"]], ["cross-spawn", ["7.0.6"]]]), new Map([["glob", ["7.2.3"]], ["cross-spawn", ["7.1.2"]]]));
    expect(o.open).toEqual([{ package: "glob", vulnIds: ["GHSA-glob-7.2.3"], why: "parent" }]);
    const body = transitivePrBody(o, "apps/web");
    expect(body).toContain("cross-spawn 7.0.6 → 7.1.2");
    expect(body).toContain("dev only");
    expect(body).toContain("glob · GHSA-glob-7.2.3 · needs its parent updated");
    expect(body).toContain("Lockfile only: package.json is unchanged.");
  });

  it("never counts a copy that moved up but stayed below the fix as fixed (final review C1)", () => {
    expect(transitiveOutcome([v("minimatch", "11.0.4", "11.0.7")], new Map([["minimatch", ["11.0.4"]]]), new Map([["minimatch", ["11.0.5"]]])))
      .toEqual({ fixed: [], open: [{ package: "minimatch", vulnIds: ["GHSA-minimatch-11.0.4"], why: "parent" }] });
    expect(transitiveOutcome([v("glob", "7.2.0", "9.0.0")], new Map([["glob", ["7.2.0"]]]), new Map([["glob", ["7.2.3"]]])))
      .toEqual({ fixed: [], open: [{ package: "glob", vulnIds: ["GHSA-glob-7.2.0"], why: "parent" }] });
    // 0.x: the minor is the line (0.7.5 and 0.8.3 are different lines for npm).
    expect(transitiveOutcome([v("websocket-driver", "0.7.5", "0.7.9")], new Map([["websocket-driver", ["0.7.5"]]]), new Map([["websocket-driver", ["0.7.6"]]])).fixed).toEqual([]);
  });
});

