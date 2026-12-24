import { describe, expect, it } from "vitest";
import { tomlPackages } from "./toml-packages";

describe("tomlPackages", () => {
  it("reads [[package]] tables with string keys and ends a table at the next header", () => {
    const text = `# comment
version = 3

[[package]]
name = "h2"
version = "0.3.20"
source = "registry+https://github.com/rust-lang/crates.io-index"
dependencies = [
 "bytes",
]

[package.dependencies]
foo = "1"

[[package]]
name = "app"   # trailing
version = '0.1.0'

[metadata]
name = "not-a-package"
`;
    expect(tomlPackages(text)).toEqual([
      { name: "h2", version: "0.3.20", extra: { source: "registry+https://github.com/rust-lang/crates.io-index", dependencies: '[ "bytes", ]' } },
      { name: "app", version: "0.1.0", extra: {} },
    ]);
  });

  it("keeps inline tables and arrays as raw text and survives CRLF", () => {
    const text = '[[package]]\r\nname = "x"\r\nversion = "1.0.0"\r\nsource = { registry = "https://pypi.org/simple" }\r\ngroups = ["dev"]\r\n';
    const [p] = tomlPackages(text);
    expect(p.extra.source).toContain("registry");
    expect(p.extra.groups).toContain("dev");
  });

  it("skips tables without a name or version, and returns [] for junk", () => {
    expect(tomlPackages('[[package]]\nname = "a"\n')).toEqual([]);
    expect(tomlPackages("not toml at all {{{")).toEqual([]);
  });

  it("brackets inside quoted strings do not swallow later packages; runaway arrays are capped", () => {
    const text = '[[package]]\nname = "a"\nversion = "1"\ndescription = "x ["\n\n[[package]]\nname = "b"\nversion = "2"\n';
    expect(tomlPackages(text).map((p) => p.name)).toEqual(["a", "b"]);
    const open = '[[package]]\nname = "a"\nversion = "1"\nlist = [\n' + '"x",\n'.repeat(500) + '[[package]]\nname = "b"\nversion = "2"\n';
    expect(tomlPackages(open).length).toBeGreaterThanOrEqual(1);
  });
});
