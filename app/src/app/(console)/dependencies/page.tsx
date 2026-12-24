import { IconPackage } from "@tabler/icons-react";
import { HoverLink as Link } from "@/components/hover-link";
import { Card, EmptyState, PageHeader } from "@/components/kit";
import { requirePageMember } from "@/lib/auth";
import { ECOSYSTEMS, ecosystemSummary, openAdvisories, scannedAppCount } from "@/lib/data/deps-all-db";
import { currentWorkspace } from "@/lib/workspace/current";
import { cn } from "@/lib/utils";
import { DepsTable } from "./deps-table";

// 1.9 (DevOps › Code): the open advisories of every watched app and every package manager, from OSV.dev. The ecosystem
// filter is the ?eco= search parameter, so a filtered view can be linked.

const tile = "rounded-md border px-3 py-1.5 text-[13px] font-medium";

export default async function DependenciesPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  await requirePageMember();
  const { eco: raw } = await searchParams;
  const eco = ECOSYSTEMS.find((e) => e === raw) ?? null;
  const wsc = await currentWorkspace();
  const [all, scanned] = await Promise.all([openAdvisories(wsc.id), scannedAppCount(wsc.id)]);
  const rows = eco ? all.filter((r) => r.ecosystem === eco) : all;
  return (
    <>
      <PageHeader
        crumbs={[{ label: "DevOps" }, { label: "Dependencies" }]}
        title="Dependencies"
        sub="Open advisories across every application and every package manager, from OSV.dev."
      />
      <nav aria-label="Ecosystem" className="mb-3 flex flex-wrap gap-2">
        {[null, ...ECOSYSTEMS].map((e) => (
          <Link
            key={e ?? "all"}
            href={e ? `/dependencies?eco=${encodeURIComponent(e)}` : "/dependencies"}
            aria-current={e === eco ? "page" : undefined}
            className={cn(tile, e === eco ? "border-brand bg-brand-soft text-brand" : "border-line text-ink-soft hover:bg-hover")}
          >{e ?? "All"}</Link>
        ))}
      </nav>
      <div className="mb-3 grid grid-cols-3 gap-3 max-[720px]:grid-cols-2">
        {ecosystemSummary(all).map((s) => (
          <Card key={s.ecosystem}>
            <div className="flex flex-col gap-1">
              <span className="text-[12.5px] text-ink-faint">{s.ecosystem}</span>
              <b className="text-lg font-semibold text-ink">{s.apps} {s.apps === 1 ? "app" : "apps"}</b>
              <span className={cn("text-[12.5px]", s.open ? "text-err" : "text-ok")}>{s.open} open advisories</span>
            </div>
          </Card>
        ))}
      </div>
      <Card flush>
        {rows.length === 0 ? (
          <EmptyState icon={IconPackage} title={`No open advisory in ${scanned} scanned app(s).`} />
        ) : (
          <DepsTable rows={rows} />
        )}
      </Card>
    </>
  );
}
