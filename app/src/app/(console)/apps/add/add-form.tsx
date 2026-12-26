"use client";

import { type FormEvent, type ReactNode, useState, useTransition } from "react";
import { HoverLink as Link } from "@/components/hover-link";
import { Button, buttonClass, Card, Field, fieldClass } from "@/components/kit";
import type { DetectedLang } from "@/lib/apps/by-address";
import type { CheckStep } from "@/lib/data/manual-apps-db";
import { cn } from "@/lib/utils";
import { addApp, checkAddedApp } from "./actions";

// Watchbell 1.9 (spec §2, mockup screens "Add an app" and "First check"): where the app comes from, the form, then the
// First check's five steps. The check runs in a second request right after the add answers.

export type RepoOption = { id: string; fullName: string };
type Source = "url" | "vercel" | "later"; // "later" is never picked: its card is disabled
type Added = { appId: string; name: string; detected: DetectedLang };

const NO_REPO = "No repository: monitors, pictures and heartbeats still work; no dependency checks or deploy history.";
const NO_ANSWER = "Watchbell didn't answer. Check that it's still running, then try again.";
export const STEP_TITLES = ["Reach the address", "First status picture", "Read the repository", "Scan the dependencies", "Add the health monitor"];

// 1.9.1 (owner 26 Dec): a source that isn't built yet is a disabled card ("Coming later"), not one you can pick.
function SourceCard({ id, current, onPick, logo, title, children, chip, disabled = false }: {
  id: Source; current: Source; onPick: (s: Source) => void; logo: string; title: string; children: string; chip: ReactNode; disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={disabled ? undefined : current === id}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      onClick={disabled ? undefined : () => onPick(id)}
      className={cn(
        "flex flex-col gap-1.5 rounded-lg border border-line bg-surface p-3.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
        disabled ? "cursor-not-allowed opacity-60" : "hover:bg-hover",
        !disabled && current === id && "border-brand shadow-[inset_0_0_0_1px_var(--color-brand)]",
      )}
    >
      <span className="flex items-center gap-2">
        <span className="rounded-[5px] border border-line bg-surface-2 px-1.5 font-mono text-xs text-ink-soft">{logo}</span>
        <b className="font-semibold">{title}</b>
        {chip}
      </span>
      <span className="text-[13px] text-ink-soft">{children}</span>
    </button>
  );
}

const chip = (text: string, tone: "ok" | "gray") => (
  <span className={cn("ml-auto rounded-full px-2 py-px text-[11.5px]", tone === "ok" ? "bg-ok-soft text-ok" : "bg-gray-soft text-ink-soft")}>{text}</span>
);

// The steps as they come back; while the check runs (steps null) the first one is current and the rest wait.
export function CheckTrack({ steps }: { steps: CheckStep[] | null }) {
  const rows = steps ?? STEP_TITLES.map((title) => ({ title, ok: false, detail: "" }));
  return (
    <ol className="grid gap-1" aria-busy={steps === null}>
      {rows.map((s, i) => {
        const now = steps === null && i === 0;
        const mark = steps === null ? String(i + 1) : s.ok ? "✓" : "×";
        return (
          <li key={s.title} className="grid grid-cols-[24px_minmax(0,1fr)] gap-2.5 py-[5px]" aria-current={now ? "step" : undefined}>
            <span
              aria-hidden
              className={cn(
                "grid size-5 place-items-center rounded-full border font-mono text-[11px] font-semibold",
                steps === null && !now && "border-line-strong bg-surface-2 text-ink-faint",
                now && "border-brand bg-brand text-on-brand",
                steps !== null && s.ok && "border-ok bg-ok text-bg",
                steps !== null && !s.ok && "border-err bg-err text-on-brand",
              )}
            >
              {mark}
            </span>
            <div>
              <div>{s.title}{steps !== null && <span className="sr-only">{s.ok ? " (done)" : " (failed)"}</span>}</div>
              {s.detail && <div className="break-words font-mono text-[12.5px] text-ink-soft">{s.detail}</div>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function FoundLine({ detected }: { detected: DetectedLang }) {
  return (
    <div className="rounded-md border border-line bg-surface-2 px-3 py-2 text-[13px] text-ink-soft">
      <b className={detected.lang ? "text-ok" : "text-ink"}>{detected.lang ? "✓ Found:" : "i"}</b> {detected.found}
      {detected.health !== "/" && (
        <span className="mt-1 block">Health path <code className="font-mono">{detected.health}</code>, added as a 2nd monitor if it answers 200.</span>
      )}
    </div>
  );
}

function Checking({ added, steps, onAgain }: { added: Added; steps: CheckStep[] | null; onAgain: () => void }) {
  return (
    <Card title={`Checking ${added.name}`} meta="1 Details › 2 First check">
      <div className="grid gap-3.5">
        <FoundLine detected={added.detected} />
        <CheckTrack steps={steps} />
        {steps && (
          <div className="flex flex-wrap gap-2">
            <Link href={`/apps/${added.appId}`} className={buttonClass({ variant: "primary" })}>Open {added.name}</Link>
            <Link href="/apps" className={buttonClass()}>Back to Applications</Link>
            <Button variant="ghost" onClick={onAgain}>Add another app</Button>
          </div>
        )}
      </div>
    </Card>
  );
}

export function AddForm({ repos, hosts, vercel, initialHost }: { repos: RepoOption[]; hosts: readonly string[]; vercel: boolean; initialHost?: string }) {
  const [source, setSource] = useState<Source>("url");
  const [repo, setRepo] = useState("");
  const [error, setError] = useState<{ text: string; field?: string } | null>(null);
  const [added, setAdded] = useState<Added | null>(null);
  const [steps, setSteps] = useState<CheckStep[] | null>(null);
  const [pending, start] = useTransition();

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const data = new FormData(e.currentTarget);
    const name = String(data.get("name") ?? "").trim();
    setError(null);
    start(async () => {
      let isAdded = false;
      try {
        const r = await addApp(data);
        if (!r.ok || !r.data) {
          setError({ text: r.ok ? NO_ANSWER : r.error, field: r.ok ? undefined : Object.keys(r.fieldErrors ?? {})[0] });
          return;
        }
        setSteps(null);
        setAdded({ appId: r.data.appId, name, detected: r.data.detected });
        isAdded = true;
        const c = await checkAddedApp(r.data.appId);
        setSteps(c.ok && c.data ? c.data.steps : [{ title: STEP_TITLES[0], ok: false, detail: c.ok ? NO_ANSWER : c.error }]);
      } catch {
        if (isAdded) setSteps([{ title: STEP_TITLES[0], ok: false, detail: NO_ANSWER }]);
        else setError({ text: NO_ANSWER });
      }
    });
  };

  const again = () => {
    setAdded(null);
    setSteps(null);
    setRepo("");
  };

  const fieldError = (f: string) => (error?.field === f ? error.text : undefined);
  const sources = (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(230px,1fr))] gap-3">
      <SourceCard id="url" current={source} onPick={setSource} logo="URL" title="Add by address" chip={<span className="ml-auto rounded-full bg-yellow px-1.5 py-[3px] font-mono text-[10px] font-semibold leading-none text-on-brand">NEW</span>}>
        Any host, any language. Ready now.
      </SourceCard>
      <SourceCard id="vercel" current={source} onPick={setSource} logo="▲" title="Vercel" chip={chip(vercel ? "connected" : "not connected", vercel ? "ok" : "gray")}>
        Synced with deploys, logs and env.
      </SourceCard>
      <SourceCard id="later" current={source} onPick={setSource} logo="…" title="Render, Fly, Cloudflare, a VPS agent" chip={chip("Coming later", "gray")} disabled>
        Sync from the host itself.
      </SourceCard>
    </div>
  );

  if (added) return <>{sources}<Checking added={added} steps={steps} onAgain={again} /></>;

  return (
    <>
      {sources}
      {source !== "url" ? (
        <Card>
          <p className="text-ink-soft">
            Vercel projects keep coming from the sync on Connections, as today.
          </p>
        </Card>
      ) : (
        <Card title="Add by address" meta="1 Details › 2 First check">
          <form onSubmit={submit} noValidate>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(300px,1fr))] gap-x-4">
              <Field id="add-name" label="Name" error={fieldError("name")}>
                <input id="add-name" name="name" required maxLength={60} autoComplete="off" className={fieldClass} placeholder="kasir" />
              </Field>
              <Field id="add-url" label="Address" error={fieldError("url")} help="Its front page gets the status picture; checked every minute like any monitor.">
                <input id="add-url" name="url" type="url" required inputMode="url" autoComplete="off" className={cn(fieldClass, "font-mono")} placeholder="https://kasir.example.id" />
              </Field>
              <Field id="add-repo" label="GitHub repository (optional)" error={fieldError("repoId")} help="From the repositories Watchbell already reads (DevOps › Repositories).">
                <select id="add-repo" name="repoId" value={repo} onChange={(e) => setRepo(e.target.value)} className={cn(fieldClass, "font-mono")}>
                  <option value="">(none)</option>
                  {repos.map((r) => <option key={r.id} value={r.id}>{r.fullName}</option>)}
                </select>
              </Field>
              <Field id="add-dir" label="Folder in the repository (optional)" error={fieldError("rootDir")} help="Like Vercel's Root Directory; empty for the repository root.">
                <input id="add-dir" name="rootDir" disabled={!repo} autoComplete="off" className={cn(fieldClass, "font-mono disabled:opacity-60")} placeholder="apps/web" />
              </Field>
              <Field id="add-host" label="Runs on" error={fieldError("host")} help="The same host names as Deploy an app.">
                <select id="add-host" name="host" defaultValue={initialHost && hosts.includes(initialHost) ? initialHost : hosts[0]} className={fieldClass}>
                  {hosts.map((h) => <option key={h}>{h}</option>)}
                </select>
              </Field>
            </div>
            <div className="mb-3.5 rounded-md border border-line bg-surface-2 px-3 py-2 text-[13px] text-ink-soft">
              {repo
                ? "Watchbell reads the repository's root files (or the folder's) to tell the language, its health path and its dependency files."
                : <><b className="text-ink">i</b> {NO_REPO}</>}
            </div>
            {error && !error.field && <p role="alert" className="mb-3 text-[13px] text-err">{error.text}</p>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" disabled={pending}>{pending ? "Adding…" : "Add and check now"}</Button>
              <Link href="/deploy" className={buttonClass()}>Not live yet? Deploy an app</Link>
            </div>
          </form>
        </Card>
      )}
    </>
  );
}
