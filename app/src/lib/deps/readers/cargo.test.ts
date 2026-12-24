import { describe, expect, it } from "vitest";
import { parseCargoLock } from "./cargo";

describe("parseCargoLock", () => {
  it("reads registry crates and skips source-less workspace crates", () => {
    const r = parseCargoLock(`version = 3

[[package]]
name = "h2"
version = "0.3.20"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "abc"

[[package]]
name = "myapp"
version = "0.1.0"
dependencies = ["h2"]
`)!;
    expect(r.deps).toEqual([{ name: "h2", version: "0.3.20", dev: false, ecosystem: "crates.io" }]);
    expect(r.skipped).toBe(1);
  });
  it("returns null for junk", () => {
    expect(parseCargoLock("garbage")).toBeNull();
  });
});
