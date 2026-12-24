import { PageHeader } from "@/components/kit";
import { NoAccess } from "@/components/no-access";
import { RUNS_ON, runsOnFor } from "@/lib/apps/runs-on";
import { pageGate } from "@/lib/auth";
import { connectedHosts } from "@/lib/data/deploy-db";
import { listRepoItems } from "@/lib/data/repos-db";
import { AddForm } from "./add-form";

// Add and check now runs the First check in this page's server actions: the / check, a status picture request, a
// dependency scan (up to 25 s) and the health path check.
export const maxDuration = 60;

// Watchbell 1.9 (spec §2, mockup "Add an app"): an app on any host, watched by its address, optionally with the
// repository it is built from. Operators and the owner.
export default async function AddAppPage({ searchParams }: { searchParams?: Promise<{ lang?: string | string[]; host?: string | string[] }> } = {}) {
  const { ok, member } = await pageGate("operator");
  if (!ok) return <NoAccess role={member.role} />;
  const [list, hosts, params] = await Promise.all([listRepoItems(), connectedHosts(), searchParams]);
  const repos = list.items.filter((r) => !r.archived).map((r) => ({ id: r.id, fullName: r.fullName }));
  return (
    <>
      <PageHeader
        crumbs={[{ label: "Hosting" }, { label: "Applications", href: "/apps" }, { label: "Add" }]}
        title="Add an app"
        sub="For apps that aren't on Vercel: any language, any host. Watchbell watches the address; the repository adds dependency checks and deploy history."
        more="The address gets a monitor on / (checked every minute, counted in the 20-monitor limit) and a status picture. With a repository, Watchbell reads its root files once to tell the language and the usual health path, and scans its dependencies."
      />
      <AddForm repos={repos} hosts={RUNS_ON} vercel={hosts.connected.has("vercel")} initialHost={runsOnFor(params?.host)} />
    </>
  );
}
