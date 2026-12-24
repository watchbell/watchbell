import { describe, expect, it } from "vitest";
import type { Dep } from "../lockfile";

const byName = (d: Dep[]) => [...d].sort((a, b) => (a.name < b.name ? -1 : 1));
import { parseGradleLock, parsePom } from "./java";

describe("java readers", () => {
  it("gradle.lockfile: group:artifact:version=configs, test-only is dev", () => {
    const r = parseGradleLock(`# comment
org.yaml:snakeyaml:1.33=runtimeClasspath,compileClasspath
junit:junit:4.13.2=testCompileClasspath,testRuntimeClasspath
empty=annotationProcessor
`)!;
    expect(byName(r.deps)).toEqual([
      { name: "junit:junit", version: "4.13.2", dev: true, ecosystem: "Maven" },
      { name: "org.yaml:snakeyaml", version: "1.33", dev: false, ecosystem: "Maven" },
    ]);
  });

  it("pom.xml: properties resolved, test scope is dev, comments ignored", () => {
    const r = parsePom(`<project>
  <properties><snakeyaml.version>1.33</snakeyaml.version></properties>
  <dependencies>
    <!-- <dependency><groupId>x</groupId><artifactId>y</artifactId><version>9.9.9</version></dependency> -->
    <dependency>
      <groupId>org.yaml</groupId>
      <artifactId>snakeyaml</artifactId>
      <version>\${snakeyaml.version}</version>
    </dependency>
    <dependency>
      <groupId>junit</groupId><artifactId>junit</artifactId><version>4.13.2</version><scope>test</scope>
    </dependency>
  </dependencies>
</project>`)!;
    expect(byName(r.deps)).toEqual([
      { name: "junit:junit", version: "4.13.2", dev: true, ecosystem: "Maven" },
      { name: "org.yaml:snakeyaml", version: "1.33", dev: false, ecosystem: "Maven" },
    ]);
    expect(r.skipped).toBe(0);
  });

  it("pom.xml without versions: skipped and counted, no throw", () => {
    const r = parsePom(`<project><dependencies>
      <dependency><groupId>a</groupId><artifactId>b</artifactId></dependency>
      <dependency><groupId>c</groupId><artifactId>d</artifactId><version>\${missing}</version></dependency>
    </dependencies></project>`)!;
    expect(r.deps).toEqual([]);
    expect(r.skipped).toBe(2);
  });

  it("pom.xml: null when it is not a pom", () => {
    expect(parsePom("hello")).toBeNull();
  });
});
