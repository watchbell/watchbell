import { normalizedOrigin } from "@/lib/apps/by-address";
import { RUNS_ON } from "@/lib/apps/runs-on";
import { cleanRootDir } from "@/lib/deps/root-dir";
import { isUuid } from "@/lib/ids";

// Watchbell 1.9: the form of an app added by address, checked the same way on Add (Hosting › Add an app) and on Edit
// (the app page's Added by address box). Input may come from a crafted request, so nothing is assumed about it.

export type AppForm = { name: string; url: string; repoId: string | null; rootDir: string | null; host: string };
export type ParsedAppForm = { ok: true; value: AppForm; workflow: string | null } | { ok: false; error: string; field: string };

const INVALID = "Something in that request wasn't valid.";
const NAME_MAX = 60;
// C0 and C1 controls, and characters that reorder or hide text (as in heartbeat names, lib/monitors.ts).
const HIDDEN = /[\u0000-\u001f\u007f-\u009f­؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/;
// The deploy workflow: a file directly under .github/workflows (GitHub runs no other), or just its file name.
const WORKFLOW = /^(?:\.github\/workflows\/)?([A-Za-z0-9_.-]{1,100}\.ya?ml)$/;

// `workflow`: the Edit form also takes the deploy workflow (empty: Watchbell picks it again). `currentHost`: on Edit,
// the app's stored host is kept even when Runs on no longer lists it (the form offers it first).
export function parseAppForm(form: FormData, o: { workflow?: boolean; currentHost?: string | null } = {}): ParsedAppForm {
  const text = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : "";
  };
  const raw = text("name");
  const name = raw.trim().replace(/\s+/g, " ");
  if (!/[\p{L}\p{N}]/u.test(name) || HIDDEN.test(raw)) return { ok: false, field: "name", error: "Name the app." };
  if (name.length > NAME_MAX) return { ok: false, field: "name", error: `Keep the name to ${NAME_MAX} characters.` };
  // Monitors are https only (normalizedOrigin accepts http too).
  const url = text("url").trim();
  let scheme = "";
  try {
    scheme = new URL(url).protocol;
  } catch {
    scheme = "";
  }
  if (scheme !== "https:" || url.length > 2048) return { ok: false, field: "url", error: "Enter an https address." };
  if (!normalizedOrigin(url)) return { ok: false, field: "url", error: "Use a public https address." };
  const repo = text("repoId").trim();
  if (repo && !isUuid(repo)) return { ok: false, field: "repoId", error: INVALID };
  const dirRaw = text("rootDir").trim();
  const rootDir = repo && dirRaw ? cleanRootDir(dirRaw) : null;
  if (repo && dirRaw && !rootDir) return { ok: false, field: "rootDir", error: "Use a folder path like apps/web, or leave it empty." };
  const host = text("host");
  if (!RUNS_ON.includes(host) && !(o.currentHost && host === o.currentHost)) return { ok: false, field: "host", error: "Pick where it runs." };
  let workflow: string | null = null;
  if (o.workflow) {
    const w = text("workflow").trim();
    if (w) {
      const m = WORKFLOW.exec(w);
      if (!m || m[1].startsWith(".")) return { ok: false, field: "workflow", error: "Use a file in .github/workflows, like deploy.yml." };
      if (!repo) return { ok: false, field: "workflow", error: "Link a repository first." };
      workflow = `.github/workflows/${m[1]}`;
    }
  }
  return { ok: true, value: { name, url, repoId: repo || null, rootDir, host }, workflow };
}
