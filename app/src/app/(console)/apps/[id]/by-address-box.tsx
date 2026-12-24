"use client";

import { IconPencil } from "@tabler/icons-react";
import { type FormEvent, useState, useTransition } from "react";
import { toast } from "sonner";
import { Masked, MaskedText, useMask } from "@/components/alias";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button, buttonClass, Card, Field, fieldClass } from "@/components/kit";
import { useHoldRefresh } from "@/components/live";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { languageLabel } from "@/lib/apps/by-address";
import type { ByAddressView } from "@/lib/data/manual-apps-db";
import { cn } from "@/lib/utils";
import { editAppByAddress, removeAppByAddress } from "./by-address-actions";

// Watchbell 1.9 (spec §2 last bullet): Details › "Added by address", the box that stands in for the Vercel details of
// a synced app. What Watchbell knows about the app, Edit (Operators and the owner: name, address, repository, folder,
// runs on, deploy workflow) and Remove (the owner, behind a confirm: the app and its monitors are deleted).

const KV = "grid grid-cols-[170px_minmax(0,1fr)] gap-x-4 gap-y-2.5 max-[720px]:grid-cols-1 max-[720px]:gap-y-1 [&_dd]:min-w-0 [&_dd]:[overflow-wrap:anywhere] [&_dt]:text-ink-soft";
const mono = "font-mono text-[12.5px]";
const NO_ANSWER = "Watchbell didn't answer. Check that it's still running, then try again.";

export type RepoChoice = { id: string; fullName: string };

const workflowName = (w: string) => w.split("/").pop() ?? w;

export function ByAddressBox({ app, view, repos, hosts, canEdit, owner }: {
  app: { id: string; name: string }; view: ByAddressView; repos: RepoChoice[]; hosts: readonly string[]; canEdit: boolean; owner: boolean;
}) {
  const language = languageLabel(view.language, view.framework);
  return (
    <Card
      title="Added by address"
      meta={<>{canEdit && <EditDialog app={app} view={view} repos={repos} hosts={hosts} />}{owner && <RemoveButton app={app} />}</>}
    >
      <dl className={KV}>
        <dt>Name</dt><dd><Masked kind="app" real={app.name} /></dd>
        <dt>Address</dt><dd className={mono}>{view.url ? <MaskedText text={view.url} /> : "—"}</dd>
        <dt>Runs on</dt><dd>{view.host ?? "—"}</dd>
        <dt>Language</dt><dd className={cn(!language && "text-ink-faint")}>{language ?? (view.repo ? "Not found in the repository" : "Link a repository to tell it")}</dd>
        <dt>Repository</dt><dd className={cn(mono, !view.repo && "text-ink-faint")}>{view.repo ? <Masked kind="repo" real={view.repo.fullName} /> : "None"}</dd>
        {view.repo && <>
          <dt>Folder</dt><dd className={cn(mono, !view.rootDir && "text-ink-soft")}>{view.rootDir ?? "the repository root"}</dd>
          <dt>Deploy workflow</dt>
          <dd>
            {view.workflow
              ? <span className={mono}>{workflowName(view.workflow)}</span>
              : <span className="text-ink-soft">Not picked yet. Watchbell takes the one file in .github/workflows whose name says deploy{canEdit ? "; with none or several, set it with Edit." : "."}</span>}
          </dd>
        </>}
      </dl>
    </Card>
  );
}

function EditDialog({ app, view, repos, hosts }: { app: { id: string; name: string }; view: ByAddressView; repos: RepoChoice[]; hosts: readonly string[] }) {
  const [open, setOpen] = useState(false);
  const [repo, setRepo] = useState(view.repo?.id ?? "");
  const [error, setError] = useState<{ text: string; field?: string } | null>(null);
  const [saving, start] = useTransition();
  useHoldRefresh(open);
  // The repository may no longer be one Watchbell lists; it stays offered so saving keeps it.
  const options = view.repo && !repos.some((r) => r.id === view.repo!.id) ? [view.repo, ...repos] : repos;
  const hostOptions = view.host && !hosts.includes(view.host) ? [view.host, ...hosts] : hosts;
  function onOpenChange(next: boolean) {
    if (saving) return;
    setOpen(next);
    if (next) {
      setRepo(view.repo?.id ?? "");
      setError(null);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saving) return;
    const data = new FormData(e.currentTarget);
    start(async () => {
      try {
        const r = await editAppByAddress(app.id, data);
        if (!r.ok) {
          setError({ text: r.error, field: Object.keys(r.fieldErrors ?? {})[0] });
          return;
        }
        toast.success(r.message ?? "Saved");
        setOpen(false);
      } catch {
        setError({ text: NO_ANSWER });
      }
    });
  }
  const fieldError = (f: string) => (error?.field === f ? error.text : undefined);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger className={buttonClass({ size: "sm" })}>Edit</DialogTrigger>
      <DialogContent className="gap-0 p-0 sm:max-w-[640px]" showCloseButton={false}>
        <form onSubmit={submit} noValidate>
          <div className="flex items-start gap-3 px-[18px] pb-2 pt-4">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-sunken text-ink-soft"><IconPencil size={19} /></span>
            <div>
              <DialogTitle className="text-base">Edit <Masked kind="app" real={app.name} /></DialogTitle>
              <DialogDescription className="mt-0.5 text-[13px] text-ink-soft">
                A new address moves the app&apos;s monitors with it. A new repository or folder is read once to tell the language.
              </DialogDescription>
            </div>
          </div>
          <div className="grid max-h-[60vh] grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-x-4 overflow-y-auto px-[18px] pt-2">
            <Field id="edit-name" label="Name" error={fieldError("name")}>
              <input id="edit-name" name="name" required maxLength={60} autoComplete="off" defaultValue={app.name} className={fieldClass} />
            </Field>
            <Field id="edit-url" label="Address" error={fieldError("url")}>
              <input id="edit-url" name="url" type="url" required inputMode="url" autoComplete="off" defaultValue={view.url ?? ""} className={cn(fieldClass, "font-mono")} />
            </Field>
            <Field id="edit-repo" label="GitHub repository (optional)" error={fieldError("repoId")}>
              <select id="edit-repo" name="repoId" value={repo} onChange={(e) => setRepo(e.target.value)} className={cn(fieldClass, "font-mono")}>
                <option value="">(none)</option>
                {options.map((r) => <option key={r.id} value={r.id}>{r.fullName}</option>)}
              </select>
            </Field>
            <Field id="edit-dir" label="Folder in the repository (optional)" error={fieldError("rootDir")} help="Empty for the repository root.">
              <input id="edit-dir" name="rootDir" disabled={!repo} autoComplete="off" defaultValue={view.rootDir ?? ""} className={cn(fieldClass, "font-mono disabled:opacity-60")} placeholder="apps/web" />
            </Field>
            <Field id="edit-host" label="Runs on" error={fieldError("host")}>
              <select id="edit-host" name="host" defaultValue={view.host ?? hostOptions[0]} className={fieldClass}>
                {hostOptions.map((h) => <option key={h}>{h}</option>)}
              </select>
            </Field>
            <Field id="edit-workflow" label="Deploy workflow (optional)" error={fieldError("workflow")} help="A file in .github/workflows. Empty: Watchbell picks the one whose name says deploy.">
              <input id="edit-workflow" name="workflow" disabled={!repo} autoComplete="off" defaultValue={view.workflow ?? ""} className={cn(fieldClass, "font-mono disabled:opacity-60")} placeholder="deploy.yml" />
            </Field>
          </div>
          {error && !error.field && <p role="alert" className="px-[18px] pb-2 text-[13px] text-err">{error.text}</p>}
          <div className="flex justify-end gap-2 border-t border-line px-[18px] py-3">
            <Button type="button" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RemoveButton({ app }: { app: { id: string; name: string } }) {
  const mask = useMask();
  return (
    <ConfirmDialog
      trigger={<Button size="sm" variant="danger">Remove</Button>}
      title={`Remove ${mask("app", app.name)}?`}
      body="Its monitors with their history, its deploy runs and its repository link are deleted from the console. The app itself, its host and its repository aren't touched."
      cta="Remove"
      danger
      onConfirm={async () => {
        // Success lands on Applications from the server, so only a failure comes back here.
        const r = await removeAppByAddress(app.id);
        return { ok: r.ok, message: (r.ok ? r.message : r.error) ?? "" };
      }}
    />
  );
}
