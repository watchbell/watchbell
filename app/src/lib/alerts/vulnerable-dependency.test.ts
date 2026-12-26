import { describe, expect, it } from "vitest";
import type { RuleConfig } from "./catalog";
import { evaluate } from "./evaluate";
import type { DepFact, Facts } from "./facts";
import { openSeverity, planAlerts } from "./lifecycle";

const now = new Date("2026-10-16T03:00:00Z");
const APP = "22222222-2222-4222-8222-222222222222";
const rule: RuleConfig = { key: "VulnerableDependency", severity: "warning", threshold: null, enabled: true, channels: ["telegram"] };
const v = (o: Partial<DepFact["vulns"][number]> = {}): DepFact["vulns"][number] => ({ package: "next", installedVersion: "15.0.0", fixedVersion: "15.2.3", severity: "high", summary: "", dev: false, ...o });
const facts = (deps: DepFact[] | null): Facts => ({
  now, lastMinuteRunAt: now, monitors: [], apps: [{ id: APP, name: "acme-shop", latestProduction: null }], accounts: [], dbs: null, domains: null, dns: null, links: [], deps,
});
const ctx = { now, collectorStale: false, mutedApps: new Map<string, string>(), incidents: new Map<string, string>(), maintenance: new Set<string>() };

describe("VulnerableDependency", () => {
  // 1.9.1 (owner 26 Dec): when nothing in the alert can be applied yet (no fixed version, or the last transitive fix left
  // the package open), it says so and repeats once a day instead of every 6 hours.
  it("waiting advisories only: says nothing can be applied yet and repeats once a day", () => {
    const one = (deps: DepFact["vulns"]) => evaluate(facts([{ appId: APP, error: null, vulns: deps }]), [rule]).observations[0];
    const waiting = one([v({ package: "parse5", installedVersion: "7.3.0", fixedVersion: "8.1.1", waiting: true }), v({ package: "x", severity: "critical", dev: true })]);
    expect(waiting).toMatchObject({ status: "firing", repeatMs: 86_400_000 });
    expect(waiting.message).toBe("1 vulnerable package (1 high): parse5 7.3.0 → 8.1.1. Nothing to apply yet, so Watchbell repeats this once a day.");
    const mixed = one([v({ package: "parse5", installedVersion: "7.3.0", fixedVersion: "8.1.1", waiting: true }), v()]);
    expect(mixed.repeatMs).toBeUndefined();
    expect(mixed.message).not.toContain("Nothing to apply yet");
    // Long lists keep the whole sentence inside 300 characters.
    const many = one(Array.from({ length: 12 }, (_, i) => v({ package: `package-with-a-long-name-${i}`, waiting: true })));
    expect(many.message.length).toBeLessThanOrEqual(300);
    expect(many.message.endsWith(" Nothing to apply yet, so Watchbell repeats this once a day.")).toBe(true);
  });

  it("isn't evaluated before any scan", () => {
    expect(evaluate(facts(null), [rule]).evaluated.has("VulnerableDependency")).toBe(false);
  });

  it("one alert per app: warning for high, critical (asked) for critical or RCE; ok below; unknown after a failed scan", () => {
    const one = (deps: DepFact["vulns"], error: string | null = null) => evaluate(facts([{ appId: APP, error, vulns: deps }]), [rule]).observations;
    expect(one([v(), v({ package: "lodash", installedVersion: "4.17.20", fixedVersion: "4.17.21" })])).toEqual([expect.objectContaining({
      rule: "VulnerableDependency", subject: APP, resourceId: APP, title: "acme-shop", status: "firing",
      message: "2 vulnerable packages (2 high): lodash 4.17.20 → 4.17.21, next 15.0.0 → 15.2.3.",
    })]);
    expect(one([v()])[0].severity).toBeUndefined();
    expect(one([v({ severity: "critical" })])[0]).toMatchObject({ status: "firing", severity: "critical" });
    expect(one([v({ severity: "moderate", summary: "Remote code execution via x" })])[0]).toMatchObject({ status: "firing", severity: "critical" });
    expect(one([v({ severity: "moderate" }), v({ severity: "critical", dev: true })])[0].status).toBe("ok");
    expect(one([v()], "OSV.dev answered HTTP 503")[0].status).toBe("unknown");
  });

  // Watchbell 1.2.1 (owner 1a): Moderate is treated like High on a direct production dependency.
  it("a moderate advisory on a direct production dependency fires at warning; a dev or transitive one never does", () => {
    const one = (deps: DepFact["vulns"]) => evaluate(facts([{ appId: APP, error: null, vulns: deps }]), [rule]).observations[0];
    const fired = one([v({ package: "axios", installedVersion: "1.6.0", fixedVersion: "1.6.8", severity: "moderate", direct: true })]);
    expect(fired).toMatchObject({ status: "firing", message: "1 vulnerable package (1 moderate): axios 1.6.0 → 1.6.8." });
    expect(fired.severity).toBeUndefined(); // the rule's own warning, like high
    expect(one([v({ severity: "moderate", direct: true, dev: true })])).toMatchObject({ status: "ok", message: "acme-shop has no moderate, high or critical dependency advisories." });
    expect(one([v({ severity: "moderate", direct: false })]).status).toBe("ok");
    expect(one([v({ severity: "low", direct: true }), v({ severity: "unknown", direct: true })]).status).toBe("ok");
  });

  it("an app that isn't watched gets no observation", () => {
    expect(evaluate(facts([{ appId: "33333333-3333-4333-8333-333333333333", error: null, vulns: [v()] }]), [rule]).observations).toEqual([]);
  });

  it("critical raises only the default warning; the owner's own severity is kept", () => {
    expect(openSeverity("warning", "critical")).toBe("critical");
    expect(openSeverity("info", "critical")).toBe("info");
    expect(openSeverity("warning", undefined)).toBe("warning");
    const { observations, evaluated } = evaluate(facts([{ appId: APP, error: null, vulns: [v({ severity: "critical" })] }]), [rule]);
    expect(planAlerts([], observations, evaluated, [rule], ctx).open).toEqual([expect.objectContaining({ ruleKey: "VulnerableDependency", severity: "critical", pending: "open" })]);
    expect(planAlerts([], observations, evaluated, [{ ...rule, severity: "info" }], ctx).open[0].severity).toBe("info");
  });
});
