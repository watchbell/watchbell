import { describe, expect, it } from "vitest";
import type { Dep } from "../lockfile";

const byName = (d: Dep[]) => [...d].sort((a, b) => (a.name < b.name ? -1 : 1));
import { parseGoMod } from "./go";

describe("parseGoMod", () => {
  it("reads block and single-line requires, indirect comments included", () => {
    const r = parseGoMod(`module example.com/app

go 1.21

require (
\tgolang.org/x/net v0.17.0 // indirect
\tgithub.com/pkg/errors v0.9.1
)

require github.com/stretchr/testify v1.8.4
`)!;
    expect(byName(r.deps)).toEqual([
      { name: "github.com/pkg/errors", version: "v0.9.1", dev: false, ecosystem: "Go" },
      { name: "github.com/stretchr/testify", version: "v1.8.4", dev: false, ecosystem: "Go" },
      { name: "golang.org/x/net", version: "v0.17.0", dev: false, ecosystem: "Go" },
    ]);
  });

  it("go.mod pseudo-versions and local replaces", () => {
    const r = parseGoMod(`module m
require (
  example.com/a v1.0.0
  example.com/b v0.0.0-20240101120000-abcdef123456
  example.com/c v1.2.0
)
replace example.com/a => ../a
replace (
  example.com/c v1.2.0 => ./vendor/c
)
`)!;
    expect(r.deps.map((d) => d.name)).toEqual(["example.com/b"]);
    expect(r.deps[0].version).toBe("v0.0.0-20240101120000-abcdef123456");
    expect(r.skipped).toBe(0);
  });

  it("returns null without a module line", () => {
    expect(parseGoMod("hello")).toBeNull();
  });
});
