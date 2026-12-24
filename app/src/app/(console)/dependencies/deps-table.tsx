"use client";

import { HoverLink as Link } from "@/components/hover-link";
import { useRouter } from "next/navigation";
import { Masked } from "@/components/alias";
import { PlainTable } from "@/components/plain-table";
import { SevTag } from "@/components/severity";
import { rowClass, td } from "@/components/table";
import type { OpenAdvisory } from "@/lib/data/deps-all-db";

const HEAD = ["Application", "Package", "Version", "Severity", "Ecosystem"];

// A row opens the app; the name is a real link too, for keyboard and middle-click.
export function DepsTable({ rows }: { rows: OpenAdvisory[] }) {
  const router = useRouter();
  return (
    <PlainTable
      head={HEAD}
      rows={rows.map((r, i) => ({
        key: `${r.appId}:${r.ecosystem}:${r.package}:${r.installed}:${i}`,
        state: r.severity,
        text: `${r.app} ${r.package}`,
        row: (
          <tr className={`${rowClass} cursor-pointer`} onClick={() => router.push(`/apps/${r.appId}`)}>
            <td className={td}><Link href={`/apps/${r.appId}`} className="font-medium text-ink hover:underline"><Masked kind="app" real={r.app} inLink /></Link></td>
            <td className={`${td} font-mono text-[12.5px]`}>{r.package}</td>
            <td className={`${td} font-mono text-[12.5px]`}>{r.installed}{r.fixed ? ` → ${r.fixed}` : <span className="ml-1 text-ink-faint">no fix yet</span>}</td>
            <td className={td}><SevTag severity={r.severity.toUpperCase() as "CRITICAL"} /></td>
            <td className={td}>{r.ecosystem}{r.file && <span className="ml-1.5 font-mono text-[12px] text-ink-faint">{r.file}</span>}</td>
          </tr>
        ),
      }))}
    />
  );
}
