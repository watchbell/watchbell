import { HoverLink as Link } from "@/components/hover-link";
import type { ReactNode } from "react";
import { MaskedText } from "@/components/alias";
import { Sparkline } from "@/components/charts";
import { Resource } from "@/components/resource";
import { CveTag } from "@/components/severity";
import { Src } from "@/components/sources";
import { Status } from "@/components/status";
import { type ListRow, rowClass, td } from "@/components/table";
import type { AppSummary } from "@/lib/data/apps-db";
import type { LinkedDb } from "@/lib/data/databases-db";
import { outboundLinks } from "@/lib/demo/links";
import { LANGUAGES, languageLabel } from "@/lib/apps/by-address";
import { DB_PROVIDER_NAME, dbHref, dbProvider } from "@/lib/links";
import { cn } from "@/lib/utils";
import { type AliasBook, dbAlias, searchText } from "@/lib/view/display-name";
import { lastDeployText, msText, pct } from "@/lib/view/format";
import { appStatus } from "@/lib/view/labels";
import { cveTag } from "@/lib/view/security";
import { AppMenu } from "./app-menu";

const mono = "font-mono text-[12.5px]";

// Columns as in the mockup; Overview's compact table drops Domain.
export function appHead(compact: boolean): ReactNode[] {
  return [
    "Name", "Status", "Database", ...(compact ? [] : ["Domain"]),
    <span key="up">Uptime 30d<Src kind="own" /></span>,
    <span key="resp">Response 24h<Src kind="own" /></span>,
    <span key="dep">Last deploy<Src kind="api" /></span>,
    "",
  ];
}

// The Database cell shows the alias with click to reveal (privacy); the provider name links to its page, since the
// reveal can't sit inside a link. Shared with the app page.
export function DbCell({ db }: { db: Pick<LinkedDb, "id" | "name" | "kind"> }) {
  return <><Resource kind={db.kind === "firestore" ? "fs" : "db"} name={db.name} dbId={db.id} /> <Link href={dbHref(db.kind)} className="text-ink-faint hover:text-brand">{DB_PROVIDER_NAME[dbProvider(db.kind)]}</Link></>;
}

// Watchbell 1.9 (mockup "Applications" and the app page): an app added by address shows its language with a small dot
// and the yellow "added by URL" chip, so it reads apart from a project synced from Vercel. Shared with the app page.
export function LanguageTag({ lang, framework }: { lang: string | null; framework: string | null }) {
  const label = languageLabel(lang, framework);
  if (!label || !lang) return null;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12.5px] font-normal text-ink-soft">
      <span aria-hidden className="inline-block size-2 rounded-full" style={{ background: LANGUAGES[lang].color }} />{label}
    </span>
  );
}

export const ADDED_BY_URL = "added by URL";

export function AddedByUrlChip() {
  return <span className="whitespace-nowrap rounded-[5px] bg-yellow-soft px-[7px] py-[3px] font-mono text-[11.5px] font-medium leading-none text-yellow-ink">{ADDED_BY_URL}</span>;
}

export function appListRows(apps: AppSummary[], o: { compact: boolean; canAct: boolean; now: Date; book: AliasBook }): ListRow[] {
  return apps.map((a) => {
    const s = appStatus(a);
    const last = lastDeployText(a.lastDeploy, o.now);
    const paused = a.monitors.length > 0 && a.monitors.every((m) => m.ownerPaused);
    const cve = cveTag(a.security);
    return {
      key: a.id,
      state: s.state,
      // The filter finds an app by its database's alias or real name.
      text: searchText([a.name, cve?.label ?? "", s.label, a.database ? dbAlias(o.book, a.database.id) : "None", a.domain, pct(a.uptime30), last,
        ...(a.byAddress ? [languageLabel(a.language, a.framework) ?? "", a.host ?? "", ADDED_BY_URL] : [])], [a.database?.name]),
      row: (
        <tr className={rowClass}>
          <td className={td}>
            <Resource kind="app" name={a.name} href={`/apps/${a.id}`} />{cve && <CveTag tag={cve} />}
            {a.byAddress && (
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-soft">
                <LanguageTag lang={a.language} framework={a.framework} />{a.host && <span>{a.host}</span>}<AddedByUrlChip />
              </div>
            )}
          </td>
          <td className={td}><Status state={s.state}>{s.label}</Status></td>
          <td className={td}>
            {a.database ? <DbCell db={a.database} /> : <span className="text-ink-faint">None</span>}
          </td>
          {!o.compact && <td className={cn(td, mono)}><MaskedText text={a.domain} /></td>}
          <td className={cn(td, mono)}>{pct(a.uptime30)}</td>
          <td className={td}>
            <span className="inline-flex items-center gap-2">
              <Sparkline values={a.response.hourly} width={80} height={24} tone={s.state === "err" ? "err" : "accent"} label={`${a.name}: hourly p95 response time, last 24 hours`} />
              <span className={cn(mono, "text-ink-soft")}>{msText(a.response.p95)}</span>
            </span>
          </td>
          <td className={cn(td, "text-ink-soft")}>{last}</td>
          <td className={td}>{o.canAct && <AppMenu app={{ id: a.id, name: a.name, siteUrl: outboundLinks() ? `https://${a.domain}` : null, paused, monitorCount: a.monitors.length, byAddress: a.byAddress }} />}</td>
        </tr>
      ),
    };
  });
}
