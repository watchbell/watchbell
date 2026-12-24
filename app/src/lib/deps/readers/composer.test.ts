import { describe, expect, it } from "vitest";
import type { Dep } from "../lockfile";

const byName = (d: Dep[]) => [...d].sort((a, b) => (a.name < b.name ? -1 : 1));
import { parseComposerLock } from "./composer";

const lock = JSON.stringify({
  packages: [{ name: "guzzlehttp/psr7", version: "2.4.4" }, { name: "symfony/console", version: "v6.4.1" }, { name: "acme/dev-thing", version: "dev-main" }],
  "packages-dev": [{ name: "phpunit/phpunit", version: "10.0.0" }],
});

describe("parseComposerLock", () => {
  it("reads packages and packages-dev, strips a leading v, skips dev branches", () => {
    const r = parseComposerLock(lock)!;
    expect(byName(r.deps)).toEqual([
      { name: "guzzlehttp/psr7", version: "2.4.4", dev: false, ecosystem: "Packagist" },
      { name: "phpunit/phpunit", version: "10.0.0", dev: true, ecosystem: "Packagist" },
      { name: "symfony/console", version: "6.4.1", dev: false, ecosystem: "Packagist" },
    ]);
    expect(r.skipped).toBe(1);
  });
  it("returns null for junk", () => {
    expect(parseComposerLock("nope")).toBeNull();
    expect(parseComposerLock("{}")).toBeNull();
  });
});
