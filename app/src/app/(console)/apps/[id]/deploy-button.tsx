"use client";

import { HoverLink } from "@/components/hover-link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useMask } from "@/components/alias";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button, fieldClass } from "@/components/kit";
import type { DeployState } from "@/lib/deploy/dispatch";
import { cn } from "@/lib/utils";
import { readDeployState, startDeploy } from "./deploy-actions";

// The server reads the new run ~10 s after the dispatch (deploy-actions.ts); the page refreshes a little after that.
const SHOW_RUN_AFTER_MS = 12_000;

// "Deploy main of acme/shop with deploy.yml?" — the workflow by its file name, as GitHub lists it.
export function deployConfirm(branch: string, repo: string, workflow: string): string {
  return `Deploy ${branch} of ${repo} with ${workflow.split("/").pop() ?? workflow}?`;
}

// Watchbell 1.9 (B): App page → Deployments → a branch select and Deploy, only when the app's deploy workflow can be
// started from here (deployState). Otherwise the `why` line (no PR-write token with Actions, or GitHub answering 403),
// or nothing.
export function DeployButton({ appId, state }: { appId: string; state: DeployState }) {
  const router = useRouter();
  const mask = useMask();
  const [branch, setBranch] = useState(state.branches[0] ?? "");
  if (!state.canDispatch || !state.workflow || !state.repo || !branch) {
    if (!state.why) return null;
    return (
      <p className="text-[13px] text-ink-soft">
        {state.why} on <HoverLink href="/connections?provider=github_write" className="underline underline-offset-2">Connections</HoverLink>.
      </p>
    );
  }
  const { repo, workflow } = state;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label="Branch to deploy" value={branch} onChange={(e) => setBranch(e.target.value)} className={cn(fieldClass, "w-auto max-w-[220px] py-1 font-mono text-[12.5px]")}>
        {state.branches.map((b) => <option key={b} value={b}>{b}</option>)}
      </select>
      <ConfirmDialog
        trigger={<Button size="sm" variant="primary" disabled={state.running}>Deploy</Button>}
        title={deployConfirm(branch, mask("repo", repo), workflow)}
        body="GitHub Actions runs the workflow on this branch. The new run shows in this list in a few seconds."
        cta="Deploy"
        onConfirm={async () => {
          const r = await startDeploy(appId, branch);
          if (r.ok) setTimeout(() => router.refresh(), SHOW_RUN_AFTER_MS);
          return { ok: r.ok, message: (r.ok ? r.message : r.error) ?? "" };
        }}
      />
      {state.running && <span className="text-[12.5px] text-ink-soft">A run is in progress</span>}
    </div>
  );
}

// Task 9 ruling: deployState makes up to two GitHub reads, so it is asked for from the browser, once, when this panel
// first becomes visible (the Deployments tab shown), never while the app page renders or refreshes. `initial`: a
// state already known (it is then not read again).
export function LazyDeployButton({ appId, initial = null }: { appId: string; initial?: DeployState | null }) {
  const [state, setState] = useState<DeployState | null>(initial);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const asked = useRef(initial !== null);
  useEffect(() => {
    const el = box.current;
    if (!el || asked.current) return;
    const read = () => {
      if (asked.current) return;
      asked.current = true;
      readDeployState(appId)
        .then((r) => (r.ok && r.data ? setState(r.data) : setFailed(true)))
        .catch(() => setFailed(true));
    };
    // A hidden tab panel has no box, so it never intersects until the tab is shown.
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect();
        read();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [appId]);
  if (state) return <DeployButton appId={appId} state={state} />;
  return (
    <div ref={box} aria-live="polite" className="min-h-px text-[12.5px] text-ink-faint">
      {failed ? "Couldn't tell whether this workflow can be started from here. Reload the page to try again." : null}
    </div>
  );
}
