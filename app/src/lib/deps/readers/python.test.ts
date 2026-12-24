import { describe, expect, it } from "vitest";
import { parsePipfileLock, parsePoetryLock, parseRequirements, parseUvLock } from "./python";

describe("python readers", () => {
  it("poetry.lock: category dev marks dev", () => {
    const r = parsePoetryLock(`[[package]]
name = "Jinja2"
version = "3.1.2"
category = "dev"
optional = false

[[package]]
name = "requests"
version = "2.31.0"
category = "main"

[metadata]
lock-version = "2.0"
`)!;
    expect(r.deps).toEqual([
      { name: "jinja2", version: "3.1.2", dev: true, ecosystem: "PyPI" },
      { name: "requests", version: "2.31.0", dev: false, ecosystem: "PyPI" },
    ]);
  });

  it("uv.lock: registry packages kept, the editable project skipped", () => {
    const r = parseUvLock(`version = 1
[[package]]
name = "idna"
version = "3.4"
source = { registry = "https://pypi.org/simple" }

[[package]]
name = "myapp"
version = "0.1.0"
source = { editable = "." }
`)!;
    expect(r.deps).toEqual([{ name: "idna", version: "3.4", dev: false, ecosystem: "PyPI" }]);
    expect(r.skipped).toBe(1);
  });

  it("Pipfile.lock: default and develop", () => {
    const r = parsePipfileLock(JSON.stringify({
      default: { flask: { version: "==2.3.0" }, local: { path: "." } },
      develop: { pytest: { version: "==7.4.0" } },
    }))!;
    expect(r.deps).toEqual([
      { name: "flask", version: "2.3.0", dev: false, ecosystem: "PyPI" },
      { name: "pytest", version: "7.4.0", dev: true, ecosystem: "PyPI" },
    ]);
    expect(r.skipped).toBe(1);
  });

  it("requirements.txt: pinned kept, ranges skipped and counted", () => {
    const text = `# deps
jinja2==3.1.2 ; python_version > "3"
fastapi>=0.1
-r other.txt
--index-url https://x
requests[security]==2.31.0 \\
    --hash=sha256:abc
`;
    const r = parseRequirements(text);
    expect(r.deps).toEqual([
      { name: "jinja2", version: "3.1.2", dev: false, ecosystem: "PyPI" },
      { name: "requests", version: "2.31.0", dev: false, ecosystem: "PyPI" },
    ]);
    expect(r.skipped).toBe(1);
  });

  it("requirements.txt: many --flags on one line parse fast (no regex blow-up)", () => {
    const line = "a==1 " + "--a".repeat(30) + " z";
    const t0 = performance.now();
    parseRequirements(line);
    expect(performance.now() - t0).toBeLessThan(50);
  });

  it("poetry.lock: an unbalanced [ inside a description keeps later packages", () => {
    const r = parsePoetryLock(`[[package]]
name = "a"
version = "1.0.0"
description = "Parse [x"

[[package]]
name = "b"
version = "2.0.0"
description = "Brace {"

[[package]]
name = "c"
version = "3.0.0"
`)!;
    expect(r.deps.map((d) => d.name)).toEqual(["a", "b", "c"]);
  });
});
