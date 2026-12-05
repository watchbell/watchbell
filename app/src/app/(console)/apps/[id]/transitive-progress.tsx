import { ExternalLink } from "@/components/external-link";
import type { StepState, TransitiveProgress } from "@/lib/deps/transitive-steps";
import { clock } from "@/lib/time";
import { cn } from "@/lib/utils";

// Watchbell 1.8.9 (docs/superpowers/specs/2026-12-04-watchbell-1-8-9-transitive-progress-design.md): the transitive
// fix's eight steps on the Dependencies card.
// Server-rendered; the page's own refresh (60 s) moves it, as fast as the minute job moves the data.

// Deferred minor M6: the dark theme's ok/err/warn are light, so their marks are dark there (white was ≈ 2.1–2.7:1).
const DOT: Record<StepState, string> = {
  done: "bg-ok text-white dark:text-bg",
  now: "bg-brand text-on-brand",
  failed: "bg-err text-white dark:text-bg",
  soft: "bg-warn text-white dark:text-bg",
  todo: "bg-sunken text-ink-faint",
};
const MARK: Record<StepState, string | null> = { done: "✓", failed: "✕", soft: "!", now: null, todo: null };
const BAR: Record<TransitiveProgress["state"], string> = { running: "bg-brand", ready: "bg-ok", merged: "bg-ok", stopped: "bg-err", nothing: "bg-warn" };

export function TransitiveProgressView({ p }: { p: TransitiveProgress }) {
  const pct = Math.round((p.done / p.steps.length) * 100);
  // Deferred minor M4: a yellow stop (closed on GitHub) has a yellow bar, not the red one.
  const bar = p.steps.some((s) => s.state === "soft") ? "bg-warn" : BAR[p.state];
  return (
    <div role="region" aria-label="Transitive fix progress" className="flex flex-col gap-3 rounded-[10px] border border-line bg-surface-2 px-4 py-3.5">
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px]">
          <span className="font-medium text-ink">Transitive fix · <span className="font-normal text-ink-soft">{p.headline}</span></span>
          <span className="font-mono text-[12px] text-ink-faint">{p.done}/{p.steps.length}</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
          <span className={cn("block h-full", bar)} style={{ width: `${pct}%` }} />
        </div>
      </div>
      <ol role="list" className="m-0 flex list-none flex-col p-0">
        {p.steps.map((s, i) => {
          const last = i === p.steps.length - 1;
          return (
            <li key={s.key} className={cn("relative grid grid-cols-[26px_minmax(0,1fr)_auto] items-start gap-2.5", !last && "pb-3.5")}>
              {!last && <span aria-hidden="true" className={cn("absolute bottom-0 left-3 top-6 w-0.5", s.state === "done" ? "bg-ok" : "bg-line")} />}
              <span aria-hidden="true" className={cn("relative z-[1] grid size-[26px] place-items-center rounded-full font-mono text-[12px] font-semibold", DOT[s.state])}>
                {s.state === "now" && <span className="absolute -inset-1 rounded-full border-2 border-brand opacity-40 motion-safe:animate-ping" />}
                {MARK[s.state] ?? i + 1}
              </span>
              <div className="min-w-0">
                <div className={cn("text-[13.5px]", s.state === "todo" ? "text-ink-faint" : "font-medium text-ink")}>
                  {s.title}
                  <span className="sr-only"> ({s.state === "now" ? "in progress" : s.state === "todo" ? "not yet" : s.state === "soft" ? "stopped" : s.state})</span>
                </div>
                {(s.detail || s.link) && (
                  <div className={cn("mt-0.5 text-[12.5px] [overflow-wrap:anywhere]", s.state === "failed" ? "text-err" : "text-ink-soft")}>
                    {s.detail}
                    {s.link && <>{s.detail ? " · " : ""}<ExternalLink href={s.link.href} target="_blank" rel="noopener">{s.link.label}</ExternalLink></>}
                  </div>
                )}
              </div>
              <span className="pt-1 font-mono text-[12px] text-ink-faint">{s.at ? clock(s.at) : ""}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
