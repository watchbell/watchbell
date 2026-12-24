import { Card } from "@/components/kit";
import { PlainTable } from "@/components/plain-table";
import { Src } from "@/components/sources";
import type { DeploymentRow } from "@/lib/data/deployments-db";
import { workflowFile } from "@/lib/providers/github";
import { DEPLOY_HEAD, deploymentRows } from "../../deployments/deployment-rows";
import { LazyDeployButton } from "./deploy-button";

// Watchbell 1.9 (spec §3–4, mockup app page › Deployments for an app added by address): the runs of the repository's
// deploy workflow in GitHub Actions (A), each linking to its run on GitHub, never to a Vercel action, and for Operators
// the branch select and Deploy (B), read lazily once the tab is shown (LazyDeployButton).
export function ActionsDeploysCard({ appId, rows, workflow, hasRepo, canAct, now }: {
  appId: string; rows: DeploymentRow[]; workflow: string | null; hasRepo: boolean; canAct: boolean; now: Date;
}) {
  const file = workflow ? workflowFile(workflow) ?? workflow : null;
  const note = !hasRepo
    ? "Link a repository to see its deploy runs. Edit it under Details › Added by address."
    : !file
      ? "No deploy workflow yet. Watchbell picks the one file in .github/workflows whose name says deploy; with none or several, set it under Details › Added by address."
      : null;
  return (
    <Card
      flush
      title="Deployments"
      meta={<><span className="rounded-[5px] bg-gray-soft px-[7px] py-[3px] font-mono text-[11.5px] font-medium leading-none text-ink-soft">{file ? `GitHub Actions · ${file}` : "GitHub Actions"}</span><Src kind="api">GitHub</Src></>}
    >
      {canAct && hasRepo && file && <div className="px-[18px] pb-3"><LazyDeployButton appId={appId} /></div>}
      {note && <p className="px-[18px] pb-3 text-ink-soft">{note}</p>}
      {rows.length > 0
        ? <PlainTable head={DEPLOY_HEAD} rows={deploymentRows(rows, { canAct, now })} />
        : file && hasRepo && <p className="px-[18px] pb-4 text-ink-soft">No runs of {file} yet. Watchbell reads them from GitHub Actions with the collector.</p>}
    </Card>
  );
}
