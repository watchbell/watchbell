// Lockfile updates through GitHub Actions (owner 16 Oct: the VM goes away by ~31 Dec and there's no card for a new one).
// After Watchbell opens an update PR, it sends a repository_dispatch to the owner's small "actions" repository; the
// workflow there checks out the PR branch, runs `npm install --package-lock-only --ignore-scripts` and pushes the new
// package-lock.json back to the branch. The merge watcher sees the new head and checks again. Pure.

import { isPackageName } from "./lockfile";

export const ACTIONS_REPO_SETTING = "deps.lockfileActions";
export const LOCKFILE_EVENT = "watchpost-lockfile";
// Watchbell 1.8.8: the transitive fix (docs/superpowers/specs/2026-12-04-watchbell-transitive-dependency-fixes-design.md).
export const FIX_EVENT = "watchpost-lockfile-fix";
// How long the watcher treats a dispatched lockfile update as still on its way (a failed CI meanwhile waits).
export const ACTIONS_WAIT_MS = 10 * 60_000;

const REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const BRANCH = /^watchpost\/deps-[0-9a-f]{8}$/;
const LOCK_PATH = /^(?:[A-Za-z0-9._-]+\/){0,4}package-lock\.json$/;

export const isActionsRepo = (v: unknown): v is string => typeof v === "string" && REPO.test(v) && !v.includes("..");

export type ActionsSetting = { repo: string | null };
export function parseActionsSetting(raw: unknown): ActionsSetting {
  const repo = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { repo?: unknown }).repo : null;
  return { repo: isActionsRepo(repo) ? repo : null };
}

export type LockfilePayload = { repo: string; branch: string; lockfile: string; pr: number };

// The client_payload the workflow receives; null when anything isn't exactly what the workflow accepts (it checks the
// same rules again before touching a repository).
export function lockfilePayload(o: { repo: string; branch: string; lockfilePath: string | null; prNumber: number }): LockfilePayload | null {
  const lockfile = o.lockfilePath ?? "package-lock.json";
  if (!isActionsRepo(o.repo) || !BRANCH.test(o.branch) || !LOCK_PATH.test(lockfile) || lockfile.includes("..")) return null;
  if (!Number.isInteger(o.prNumber) || o.prNumber < 1) return null;
  return { repo: o.repo, branch: o.branch, lockfile, pr: o.prNumber };
}

// At most this many package names a request (the workflow checks the same).
export const FIX_MAX_NAMES = 50;
export type FixPayload = { repo: string; base: string; sha: string; branch: string; lockfile: string; packages: string };
const BASE = /^[A-Za-z0-9._/-]{1,100}$/;
const SHA = /^[0-9a-f]{40}$/;

// The transitive fix's client_payload (6 keys, under GitHub's 10); null unless every value is one the workflow's own
// checks accept too. The names come as one space-separated string, each a valid npm name (isPackageName).
export function fixPayload(o: { repo: string; base: string; sha: string; branch: string; lockfilePath: string | null; names: string[] }): FixPayload | null {
  const lockfile = o.lockfilePath ?? "package-lock.json";
  if (!isActionsRepo(o.repo) || !BRANCH.test(o.branch) || !LOCK_PATH.test(lockfile) || lockfile.includes("..")) return null;
  if (!BASE.test(o.base) || o.base.includes("..") || o.base.startsWith("-") || o.base.startsWith("/") || !SHA.test(o.sha)) return null;
  // Final review M4: a name starting with "-" would be read by npm as a flag.
  if (!o.names.length || o.names.length > FIX_MAX_NAMES || !o.names.every((n) => isPackageName(n) && !n.startsWith("-"))) return null;
  return { repo: o.repo, base: o.base, sha: o.sha, branch: o.branch, lockfile, packages: o.names.join(" ") };
}

// The workflow the owner adds as .github/workflows/watchbell-lockfile.yml in the actions repository. Every input comes
// in through env variables (never ${{ }} inside a script) and is checked against the same patterns as above.
// 1.8.8: a second job, fix, for the transitive fix; each job runs only for its own event, and fix has a concurrency group
// per repository (one shared group keeps a single pending run and cancels the older one).
export const WORKFLOW_YAML = `name: Watchbell lockfile
on:
  repository_dispatch:
    types: [${LOCKFILE_EVENT}, ${FIX_EVENT}]
permissions:
  contents: read
jobs:
  lockfile:
    if: github.event.action == '${LOCKFILE_EVENT}'
    concurrency:
      group: watchpost-lockfile
      cancel-in-progress: false
    runs-on: ubuntu-latest
    timeout-minutes: 10
    env:
      REPO: \${{ github.event.client_payload.repo }}
      BRANCH: \${{ github.event.client_payload.branch }}
      LOCKFILE: \${{ github.event.client_payload.lockfile }}
    steps:
      - name: Check the request
        run: |
          [[ "$REPO" =~ ^[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}$ ]] || { echo "bad repo"; exit 1; }
          [[ "$BRANCH" =~ ^watchpost/deps-[0-9a-f]{8}$ ]] || { echo "bad branch"; exit 1; }
          [[ "$LOCKFILE" =~ ^([A-Za-z0-9._-]+/){0,4}package-lock\\.json$ && "$LOCKFILE" != *..* ]] || { echo "bad lockfile path"; exit 1; }
      - uses: actions/checkout@v5
        with:
          repository: \${{ env.REPO }}
          ref: \${{ env.BRANCH }}
          token: \${{ secrets.WATCHBELL_PR_TOKEN }}
          persist-credentials: true
      - uses: actions/setup-node@v5
        with:
          node-version: 24
      - name: Update the lockfile (no install scripts)
        run: |
          dir=$(dirname "$LOCKFILE")
          cd "$dir"
          npm install --package-lock-only --ignore-scripts --no-audit --no-fund
      - name: Push it to the PR branch
        run: |
          if git diff --quiet -- "$LOCKFILE"; then echo "lockfile already up to date"; exit 0; fi
          git config user.name "watchbell[bot]"
          git config user.email "watchbell-bot@users.noreply.github.com"
          git add -- "$LOCKFILE"
          git commit -m "chore(deps): update package-lock.json (Watchbell)"
          git push origin "HEAD:$BRANCH"
  fix:
    if: github.event.action == '${FIX_EVENT}'
    concurrency:
      group: watchpost-lockfile-fix-\${{ github.event.client_payload.repo }}
      cancel-in-progress: false
    runs-on: ubuntu-latest
    timeout-minutes: 10
    env:
      REPO: \${{ github.event.client_payload.repo }}
      BASE: \${{ github.event.client_payload.base }}
      SHA: \${{ github.event.client_payload.sha }}
      BRANCH: \${{ github.event.client_payload.branch }}
      LOCKFILE: \${{ github.event.client_payload.lockfile }}
      PACKAGES: \${{ github.event.client_payload.packages }}
    steps:
      - name: Check the request
        run: |
          [[ "$REPO" =~ ^[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}$ ]] || { echo "bad repo"; exit 1; }
          [[ "$BASE" =~ ^[A-Za-z0-9._/-]{1,100}$ && "$BASE" != *..* && "$BASE" != -* && "$BASE" != /* ]] || { echo "bad base"; exit 1; }
          [[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "bad sha"; exit 1; }
          [[ "$BRANCH" =~ ^watchpost/deps-[0-9a-f]{8}$ ]] || { echo "bad branch"; exit 1; }
          [[ "$LOCKFILE" =~ ^([A-Za-z0-9._-]+/){0,4}package-lock\\.json$ && "$LOCKFILE" != *..* ]] || { echo "bad lockfile path"; exit 1; }
          count=0
          for p in $PACKAGES; do
            [[ "$p" =~ ^(@[A-Za-z0-9][A-Za-z0-9._~-]*/)?[A-Za-z0-9._~-]+$ ]] || { echo "bad package name"; exit 1; }
            [[ "$p" != -* ]] || { echo "bad package name"; exit 1; }
            count=$((count + 1))
          done
          [[ $count -ge 1 && $count -le 50 ]] || { echo "bad package count"; exit 1; }
      - uses: actions/checkout@v5
        with:
          repository: \${{ env.REPO }}
          ref: \${{ env.SHA }}
          token: \${{ secrets.WATCHBELL_PR_TOKEN }}
          persist-credentials: true
      - uses: actions/setup-node@v5
        with:
          node-version: 24
      - name: Update the transitive packages (no install scripts)
        run: |
          cd "$(dirname "$LOCKFILE")"
          npm update --package-lock-only --ignore-scripts --no-audit --no-fund -- $PACKAGES
      - name: Push a new branch if the lockfile changed
        run: |
          if git diff --quiet -- "$LOCKFILE"; then echo "nothing to change"; exit 0; fi
          git config user.name "watchbell[bot]"
          git config user.email "watchbell-bot@users.noreply.github.com"
          git add -- "$LOCKFILE"
          git commit -m "chore(deps): update package-lock.json (Watchbell)"
          git push --force-with-lease="refs/heads/$BRANCH:" origin "HEAD:refs/heads/$BRANCH"
`;
