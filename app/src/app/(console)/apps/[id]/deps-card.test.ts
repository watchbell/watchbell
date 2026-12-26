import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./deps-scan-button", () => ({ DepsScanButton: () => null }));
vi.mock("./transitive-fix-button", () => ({ TransitiveFixButton: () => "[Fix transitive packages in a PR]" }));

import type { AppDepsView } from "@/lib/data/deps-db";
import { transitiveSteps } from "@/lib/deps/transitive-steps";
import { DependenciesCard } from "./deps-card";

const now = new Date("2026-10-24T08:00:00Z");
const repo = { id: "r1", fullName: "me/app" };
const render = (view: AppDepsView, devopsOff = false) =>
  renderToStaticMarkup(h(DependenciesCard, { app: { id: "a1", name: "app" }, view, canAct: true, owner: true, now, devopsOff }));
const view = (scan: AppDepsView["scan"], r: AppDepsView["repo"] = repo): AppDepsView => ({ repo: r, scan, vulns: [], writeConnected: true });

describe("DependenciesCard: 'Not scanned' with the reason, never a false 'None known' (owner 24 Oct)", () => {
  it("a clean successful scan says None known", () => {
    const html = render(view({ scannedAt: now, lockfilePath: "package-lock.json", packageCount: 10, error: null, note: null }));
    expect(html).toContain("None known");
    expect(html).not.toContain("Not scanned");
  });

  it("no lockfile found: Not scanned, not None known", () => {
    const html = render(view({ scannedAt: now, lockfilePath: null, packageCount: 0, error: null, note: "No package.json or lockfile at the repository root." }));
    expect(html).toContain("Not scanned");
    expect(html).toContain("no lockfile or package.json was found");
    expect(html).toContain("No package.json or lockfile at the repository root.");
    expect(html).not.toContain("None known");
  });

  it("a failed first scan shows the error, not None known", () => {
    const html = render(view({ scannedAt: now, lockfilePath: null, packageCount: 0, error: "GitHub answered 502.", note: null }));
    expect(html).toContain("Not scanned");
    expect(html).toContain("GitHub answered 502.");
    expect(html).not.toContain("None known");
  });

  // Review T4c Minor 5: no advisory table under "Not scanned".
  it("doesn't list old advisories under Not scanned", () => {
    const v = { ...view({ scannedAt: now, lockfilePath: null, packageCount: 0, error: "boom", note: null }), vulns: [{ package: "next", installedVersion: "16.0.0", vulnId: "GHSA-x", severity: "high" as const, fixedVersion: "16.0.1", summary: "s", aliases: [], dev: false, direct: true, firstSeenAt: now }] };
    const html = render(v);
    expect(html).toContain("Not scanned");
    expect(html).not.toContain("GHSA-x");
  });

  it("no linked repository", () => {
    const html = render(view(null, null));
    expect(html).toContain("Not scanned");
    expect(html).toContain("no linked repository");
  });

  // 1.2.3 (owner 26 Oct): dev-only advisories are local tooling; they are counted apart and say they don't reach
  // production, so leftovers like drizzle-kit's esbuild don't read as an open production problem.
  const adv = (pkg: string, severity: "high" | "moderate", dev: boolean) =>
    ({ package: pkg, installedVersion: "1.0.0", vulnId: `GHSA-${pkg}`, severity, fixedVersion: null, summary: "s", aliases: [], dev, direct: !dev, firstSeenAt: now });
  const scanned = { scannedAt: now, lockfilePath: "package-lock.json", packageCount: 10, error: null, note: null };

  it("only dev-only advisories: production reads None known, the dev ones are counted apart with no production impact", () => {
    const html = render({ ...view(scanned), vulns: [adv("esbuild", "moderate", true), adv("drizzle-kit", "moderate", true)] });
    expect(html).toContain("In production");
    expect(html).toContain("None known");
    expect(html).toContain("Development tools");
    expect(html).toContain("Local development only, no production impact. Not alerted.");
    expect(html).toContain("dev only, local");
  });

  it("production and dev-only advisories: each row has its own count", () => {
    const html = render({ ...view(scanned), vulns: [adv("zod", "high", false), adv("esbuild", "moderate", true)] });
    expect(html).not.toContain("None known");
    const prodRow = html.split("In production</dt><dd>")[1]?.split("</dd>")[0] ?? "";
    expect(prodRow).toContain(">1</span>");
    expect(prodRow).not.toContain("Local development only");
    expect(html).toContain("Local development only, no production impact.");
  });

  it("no dev-only advisories: no Development tools row", () => {
    const html = render({ ...view(scanned), vulns: [adv("zod", "high", false)] });
    expect(html).toContain("In production");
    expect(html).not.toContain("Development tools");
  });

  it("DevOps off: the reason, and an older scan is marked as paused", () => {
    expect(render(view(null), true)).toContain("DevOps is off");
    const html = render(view({ scannedAt: now, lockfilePath: "package-lock.json", packageCount: 10, error: null, note: null }), true);
    expect(html).toContain("None known");
    expect(html).toContain("Scans pause while DevOps is off");
  });
});

// Watchbell 1.8.8: the transitive fix on the card (owner only).
describe("DependenciesCard: Fix transitive packages in a PR (1.8.8)", () => {
  const scan = { scannedAt: now, lockfilePath: "package-lock.json", packageCount: 734, error: null, note: null };
  const vulns = [{ package: "minimatch", installedVersion: "11.0.4", vulnId: "GHSA-cf2h", severity: "high" as const, fixedVersion: "11.0.7", summary: "s", aliases: [], dev: false, direct: false, firstSeenAt: now }];
  const t = (o: Partial<NonNullable<AppDepsView["transitive"]>> = {}) => ({ ...view(scan), vulns, transitive: { fixable: 1, blocker: null, waiting: false, outcome: null, ...o } });
  const as = (v: AppDepsView, owner: boolean) => renderToStaticMarkup(h(DependenciesCard, { app: { id: "a1", name: "acme-notes" }, view: v, canAct: true, owner, now }));

  it("offers the transitive fix to the owner only, or says why not", () => {
    expect(as(t(), true)).toContain("[Fix transitive packages in a PR]");
    expect(as(t(), false)).not.toContain("Fix transitive packages");
    const blocked = as(t({ blocker: "Only package-lock.json can be fixed this way for now." }), true);
    expect(blocked).toContain("Only package-lock.json can be fixed this way for now.");
    expect(blocked).not.toContain("[Fix transitive packages in a PR]");
    expect(as(t({ fixable: 0 }), true)).not.toContain("Fix transitive packages");
    // 15 Dec 2026: a fix only on another major gets no button; the card says why and where to change it.
    const major = as(t({ fixable: 0, majorOnly: ["minimatch"] }), true).replace(/&#x27;/g, "'").replace(/<!-- -->/g, "");
    expect(major).not.toContain("Fix transitive packages");
    expect(major).toContain("minimatch is fixed only in a new major version, which a lockfile update can't reach (the packages that use it keep their ranges). Update the package that depends on it, or its override in package.json.");
    const pinned = as(t({ fixable: 0, pinned: ["minimatch"] }), true).replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/<!-- -->/g, "");
    expect(pinned).not.toContain("Fix transitive packages");
    expect(pinned).toContain('minimatch is pinned by "overrides" in package.json, so a lockfile update can\'t move it. Change the override there.');
  });

  // 1.9.1 (parse5 7.3.0 → 8.1.1): a fix on another major that goes out through its parents keeps the button and names
  // the parents, instead of "a lockfile update can't reach".
  it("names the parents a fix on another major goes out through, and keeps the button", () => {
    const via = as(t({ fixable: 3, viaParents: [{ package: "parse5", parents: ["hast-util-from-html", "hast-util-raw"] }] }), true).replace(/&#x27;/g, "'").replace(/<!-- -->/g, "");
    expect(via).toContain("parse5 is fixed only in a new major version, so the pull request also updates the packages that use it (hast-util-from-html, hast-util-raw) to releases that can take it.");
    expect(via).toContain("[Fix transitive packages in a PR]");
    expect(via).not.toContain("can't reach");
  });

  it("shows the request waiting, and the last outcome", () => {
    const waiting = as(t({ waiting: true }), true);
    expect(waiting).toContain("Waiting for GitHub Actions to update the lockfile");
    expect(waiting).not.toContain("[Fix transitive packages in a PR]");
    const done = as(t({ outcome: { at: new Date(now.getTime() - 5 * 60_000), text: "Pull request #9 opened: 2 packages fixed.", pr: 9 } }), true);
    expect(done).toContain("Pull request #9 opened: 2 packages fixed.");
    expect(done).toContain("5 min ago");
  });
});

// Watchbell 1.8.9: the run's steps replace the waiting and outcome lines.
describe("DependenciesCard: transitive fix progress (1.8.9)", () => {
  const scan = { scannedAt: now, lockfilePath: "package-lock.json", packageCount: 734, error: null, note: null };
  const vulns = [{ package: "minimatch", installedVersion: "11.0.4", vulnId: "GHSA-cf2h", severity: "high" as const, fixedVersion: "11.0.7", summary: "s", aliases: [], dev: false, direct: false, firstSeenAt: now }];
  const base = { pr: null, outcome: null, actionsRepo: "acme/acme-actions", repoFullName: "acme/acme-notes", now };
  const running = transitiveSteps({ ...base, pending: { at: new Date(now.getTime() - 60_000).toISOString(), names: ["minimatch"] } });
  const stopped = transitiveSteps({ ...base, pending: null, outcome: { at: new Date(now.getTime() - 60_000), kind: "no-push", text: "GitHub Actions didn't push a change." } });
  const as = (o: Partial<NonNullable<AppDepsView["transitive"]>>, owner = true) => renderToStaticMarkup(h(DependenciesCard, {
    app: { id: "a1", name: "acme-notes" }, view: { ...view(scan), vulns, transitive: { fixable: 1, blocker: null, waiting: false, outcome: null, ...o } }, canAct: true, owner, now,
  }));

  it("a running fix shows its steps and no button, and no old waiting line", () => {
    const html = as({ progress: running, running: true, waiting: true });
    expect(html).toContain('aria-label="Transitive fix progress"');
    expect(html).toContain("Step 2 of 8 · GitHub Actions updates the lockfile");
    expect(html).toContain("https://github.com/acme/acme-actions/actions");
    expect(html).not.toContain("[Fix transitive packages in a PR]");
    expect(html).not.toContain("Waiting for GitHub Actions to update the lockfile");
  });

  it("a stopped fix shows where it stopped, and the button again", () => {
    const html = as({ progress: stopped, running: false, outcome: { at: now, text: "GitHub Actions didn't push a change." } });
    expect(html).toContain("Stopped at GitHub Actions updates the lockfile");
    expect(html).toContain("[Fix transitive packages in a PR]");
    expect(html.match(/GitHub Actions didn&#x27;t push a change\./g)?.length).toBe(1);
  });

  it("a finished fix still shows for its day when nothing is left to fix; never to a non-owner", () => {
    expect(as({ fixable: 0, progress: stopped, running: false })).toContain("Stopped at GitHub Actions updates the lockfile");
    expect(as({ progress: running, running: true }, false)).not.toContain("Transitive fix progress");
  });
});

describe("DependenciesCard: transitive fix, deferred minors (1.8.9)", () => {
  const scan = { scannedAt: now, lockfilePath: "package-lock.json", packageCount: 734, error: null, note: null };
  const vulns = [{ package: "minimatch", installedVersion: "11.0.4", vulnId: "GHSA-cf2h", severity: "high" as const, fixedVersion: "11.0.7", summary: "s", aliases: [], dev: false, direct: false, firstSeenAt: now }];
  const base = { outcome: null, actionsRepo: "acme/acme-actions", repoFullName: "acme/acme-notes", now };
  const prRow = { number: 9, branch: "watchpost/deps-0a1b2c3d", packages: ["minimatch"], stageText: null, openedAt: now, previewReadyAt: now, finishedAt: now };
  const running = transitiveSteps({ ...base, pr: null, pending: { at: new Date(now.getTime() - 60_000).toISOString(), names: ["minimatch"] } });
  const ready = transitiveSteps({ ...base, pending: null, pr: { ...prRow, stage: "ready-manual" } });
  const closed = transitiveSteps({ ...base, pending: null, pr: { ...prRow, stage: "closed" } });
  const as = (o: Partial<NonNullable<AppDepsView["transitive"]>>) => renderToStaticMarkup(h(DependenciesCard, {
    app: { id: "a1", name: "acme-notes" }, view: { ...view(scan), vulns, transitive: { fixable: 1, blocker: null, waiting: false, outcome: null, ...o } }, canAct: true, owner: true, now,
  }));

  it("M2: no button while the fix's PR is still open; says what to do instead", () => {
    const html = as({ progress: ready, running: false, openPr: 9 });
    expect(html).not.toContain("[Fix transitive packages in a PR]");
    expect(html).toContain("Merge or close PR #9 on GitHub before asking again.");
  });

  it("M3: the blocker still shows while a request waits (e.g. the PR-write token was removed)", () => {
    const html = as({ progress: running, running: true, waiting: true, blocker: "A GitHub PR-write token is needed." });
    expect(html).toContain("A GitHub PR-write token is needed.");
    expect(html).not.toContain("[Fix transitive packages in a PR]");
  });

  it("M5, M7, M4: one headline, a real list, a yellow bar for a yellow stop", () => {
    const html = as({ progress: running, running: true });
    const text = html.replace(/<[^>]+>/g, "");
    expect(text).toContain("Transitive fix · Step 2 of 8 · GitHub Actions updates the lockfile");
    expect(html).not.toContain("Fix in progress");
    expect(html).toContain('role="list"');
    expect(as({ progress: ready, running: false, openPr: 9 }).replace(/<[^>]+>/g, "")).toContain("Transitive fix · Ready to merge");
    expect(as({ progress: closed, running: false })).toMatch(/class="block h-full bg-warn"/);
  });
});


describe("DependenciesCard: transitive fix, 1.8.8 deferred minor M2 (1.8.10)", () => {
  const scan = { scannedAt: now, lockfilePath: "package-lock.json", packageCount: 734, error: null, note: null };
  const vulns = [{ package: "minimatch", installedVersion: "11.0.4", vulnId: "GHSA-cf2h", severity: "high" as const, fixedVersion: "11.0.7", summary: "s", aliases: [], dev: false, direct: false, firstSeenAt: now }];
  const running = transitiveSteps({ outcome: null, actionsRepo: "acme/acme-actions", repoFullName: "acme/acme-notes", now, pr: null, pending: { at: new Date(now.getTime() - 60_000).toISOString(), names: ["minimatch"] } });
  const as = (o: { canAct?: boolean; devopsOff?: boolean; t?: Partial<NonNullable<AppDepsView["transitive"]>> }) => renderToStaticMarkup(h(DependenciesCard, {
    app: { id: "a1", name: "acme-notes" }, view: { ...view(scan), vulns, transitive: { fixable: 1, blocker: null, waiting: false, outcome: null, ...o.t } },
    canAct: o.canAct ?? true, owner: true, now, devopsOff: o.devopsOff ?? false,
  }));

  it("M2: no fix button for a gone app; a run's steps still show", () => {
    expect(as({ canAct: false })).not.toContain("[Fix transitive packages in a PR]");
    const html = as({ canAct: false, t: { progress: running, running: true } });
    expect(html).toContain('aria-label="Transitive fix progress"');
  });

  it("M2: DevOps off says why instead of the button", () => {
    const html = as({ devopsOff: true });
    expect(html).not.toContain("[Fix transitive packages in a PR]");
    expect(html).toContain("DevOps is off (Manage › Sections): turn it on to fix transitive packages.");
  });
});

// Watchbell 1.9: other ecosystems are listed with their source and ecosystem; fix buttons stay npm-only.
describe("DependenciesCard: other ecosystems (1.9)", () => {
  const scanned = { scannedAt: now, lockfilePath: "package.json", packageCount: 3, error: null, note: null };
  const guzzle = { package: "guzzlehttp/guzzle", installedVersion: "7.0.0", vulnId: "GHSA-guzz", severity: "high" as const, fixedVersion: "7.4.5", summary: "Guzzle leaks", aliases: [], dev: false, direct: true, firstSeenAt: now, ecosystem: "Packagist" as const };

  it("a Packagist advisory shows OSV.dev · Packagist, no fix button, and names the later step", () => {
    const html = render({ ...view(scanned), vulns: [guzzle] });
    expect(html).toContain("guzzlehttp/guzzle");
    expect(html).toContain("OSV.dev · Packagist");
    expect(html).toContain("Fix PRs for Packagist come in a later step.");
    expect(html).not.toContain("a fixed version");
  });

  it("npm rows keep their fix line and show no ecosystem chip; several ecosystems are named once", () => {
    const next = { ...guzzle, package: "next", vulnId: "GHSA-next", ecosystem: "npm" as const };
    const req = { ...guzzle, package: "requests", vulnId: "GHSA-req", ecosystem: "PyPI" as const };
    const html = render({ ...view(scanned), vulns: [next, guzzle, req, { ...guzzle, vulnId: "GHSA-guzz-2" }] });
    expect(html).toContain("1 direct package has a fixed version.");
    expect(html).not.toContain("OSV.dev · npm");
    expect(html).toContain("Fix PRs for Packagist and PyPI come in a later step.");
  });

  it("a pom.xml scan says approximate", () => {
    const note = "The versions come from pom.xml (approximate: packages that come through other packages aren't known without running Maven).";
    const html = render(view({ scannedAt: now, lockfilePath: "pom.xml", packageCount: 4, error: null, note }));
    expect(html).toContain("approximate");
    expect(html).toContain("versions come from pom.xml");
  });
});
