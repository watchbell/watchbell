import { describe, expect, it } from "vitest";
import { FIX_EVENT, fixPayload, isActionsRepo, LOCKFILE_EVENT, lockfilePayload, parseActionsSetting, WORKFLOW_YAML } from "./actions-lockfile";

describe("lockfile via GitHub Actions", () => {
  it("accepts owner/name only", () => {
    expect(isActionsRepo("Acme/watchpost-actions")).toBe(true);
    for (const bad of ["watchpost-actions", "a/b/c", "../x/y", "a/..", "", 5, null]) expect(isActionsRepo(bad)).toBe(false);
    expect(parseActionsSetting({ repo: "Acme/watchpost-actions" })).toEqual({ repo: "Acme/watchpost-actions" });
    expect(parseActionsSetting({ repo: "nope" })).toEqual({ repo: null });
    expect(parseActionsSetting(null)).toEqual({ repo: null });
  });

  it("builds the payload only for Watchpost's own branches and a package-lock.json path", () => {
    const ok = { repo: "Acme/shortly", branch: "watchpost/deps-0a1b2c3d", lockfilePath: "package-lock.json", prNumber: 4 };
    expect(lockfilePayload(ok)).toEqual({ repo: "Acme/shortly", branch: "watchpost/deps-0a1b2c3d", lockfile: "package-lock.json", pr: 4 });
    expect(lockfilePayload({ ...ok, lockfilePath: null })?.lockfile).toBe("package-lock.json");
    expect(lockfilePayload({ ...ok, lockfilePath: "app/package-lock.json" })?.lockfile).toBe("app/package-lock.json");
    expect(lockfilePayload({ ...ok, branch: "main" })).toBeNull();
    expect(lockfilePayload({ ...ok, lockfilePath: "../package-lock.json" })).toBeNull();
    expect(lockfilePayload({ ...ok, lockfilePath: "yarn.lock" })).toBeNull();
    expect(lockfilePayload({ ...ok, prNumber: 0 })).toBeNull();
  });

  it("the workflow listens to the event, reads inputs only through env, and never runs install scripts", () => {
    // 1.8.8: one file, two jobs (the update PRs' lockfile and the transitive fix).
    expect(WORKFLOW_YAML).toContain(`types: [${LOCKFILE_EVENT}, ${FIX_EVENT}]`);
    expect(WORKFLOW_YAML).toContain("--ignore-scripts");
    expect(WORKFLOW_YAML).toContain("permissions:\n  contents: read");
    // ${{ }} only in env/with blocks, never inside a run script
    // 1.8.8: also cut at a job header ("  fix:"), or the first job's last script would run on into the next job's env.
    const runBlocks = WORKFLOW_YAML.split(/\n\s+- (?:name|uses):|\n {2}[a-z]+:\n/).filter((b) => b.includes("run: |"));
    expect(runBlocks.length).toBeGreaterThanOrEqual(6);
    for (const b of runBlocks) expect(b.split("run: |")[1]).not.toContain("${{");
    expect(WORKFLOW_YAML).toContain("^watchpost/deps-[0-9a-f]{8}$");
  });

  // Watchbell 1.8.8: the transitive fix job.
  const ok = { repo: "acme/acme-notes", base: "main", sha: "a".repeat(40), branch: "watchpost/deps-0a1b2c3d", lockfilePath: "package-lock.json", names: ["JSONStream", "@babel/core", "minimatch"] };
  it("builds the fix payload only from values the workflow accepts (Review Focus 4)", () => {
    expect(fixPayload(ok)).toEqual({ repo: "acme/acme-notes", base: "main", sha: "a".repeat(40), branch: "watchpost/deps-0a1b2c3d", lockfile: "package-lock.json", packages: "JSONStream @babel/core minimatch" });
    expect(fixPayload({ ...ok, base: "release/2026-12", lockfilePath: "apps/web/package-lock.json" })).toMatchObject({ base: "release/2026-12", lockfile: "apps/web/package-lock.json" });
    for (const bad of [{ names: ["a b"] }, { names: ["x;rm"] }, { names: ["$(id)"] }, { names: ["--save"] }, { names: ["-g"] }, { names: [] }, { base: "../main" }, { base: "-x" }, { base: "/x" }, { sha: "abc" }, { branch: "main" }, { lockfilePath: "pnpm-lock.yaml" }, { repo: "nope" }])
      expect(fixPayload({ ...ok, ...bad })).toBeNull();
    expect(fixPayload({ ...ok, names: Array.from({ length: 51 }, (_, i) => `p${i}`) })).toBeNull();
  });
  it("adds the fix job: env-only inputs, the same name check, npm update with --ignore-scripts, a push that never overwrites", () => {
    expect(FIX_EVENT).toBe("watchpost-lockfile-fix");
    expect(WORKFLOW_YAML).toContain("if: github.event.action == 'watchpost-lockfile-fix'");
    expect(WORKFLOW_YAML).toContain("if: github.event.action == 'watchpost-lockfile'");
    expect(WORKFLOW_YAML).toContain("group: watchpost-lockfile-fix-${{ github.event.client_payload.repo }}");
    // Final review M4: names after "--", and none may start with "-" (else npm reads it as a flag).
    expect(WORKFLOW_YAML).toContain("npm update --package-lock-only --ignore-scripts --no-audit --no-fund -- $PACKAGES");
    expect(WORKFLOW_YAML).toContain('[[ "$p" != -* ]] || { echo "bad package name"; exit 1; }');
    expect(WORKFLOW_YAML).toContain('git push --force-with-lease="refs/heads/$BRANCH:" origin "HEAD:refs/heads/$BRANCH"');
    expect(WORKFLOW_YAML.match(/git commit -m "chore\(deps\): update package-lock.json \(Watchbell\)"/g)).toHaveLength(2);
    expect(WORKFLOW_YAML).toContain("^(@[A-Za-z0-9][A-Za-z0-9._~-]*/)?[A-Za-z0-9._~-]+$");
    expect(WORKFLOW_YAML).toContain("^[0-9a-f]{40}$");
  });
});
