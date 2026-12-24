import { randomUUID } from "node:crypto";
import { and, eq, isNull, like, ne, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { accounts, appRepos, githubRepos, monitors, resources } from "@/db/schema";
import { type DetectedLang, detectLanguage, healthPath, LANGUAGES, normalizedOrigin, type Texts } from "@/lib/apps/by-address";
import { checkUrl } from "@/lib/collector/http-check";
import { recordAction } from "@/lib/data/audit-db";
import { githubReadToken, scanRepo } from "@/lib/data/deps-db";
import { activeCount, checkMonitorNow, type Conn, createMonitor, withMonitorLock } from "@/lib/data/monitors-db";
import { simulatedCheck } from "@/lib/demo/simulate";
import { appRootDir, cleanRootDir, inDir } from "@/lib/deps/root-dir";
import { isDemo } from "@/lib/mode";
import { limitBlock } from "@/lib/monitors";
import { LOCKFILE_MAX_BYTES, repoFile, rootFiles } from "@/lib/providers/github-deps";
import { hostPath } from "@/lib/view/format";

// The one built-in account that holds every app added by address (Watchbell 1.9). It has no credential: the
// placeholder values are never decrypted, and Connections hides it.
export const MANUAL_LABEL = "Added by address";

const pick = (c: Conn) => c.select({ id: accounts.id }).from(accounts).where(eq(accounts.provider, "manual")).limit(1);

// Insert-if-absent, then read the single row back: two requests racing both end up with the same id, because
// accounts_provider_label (provider, label) makes the loser's insert do nothing.
export async function manualAccountId(c: Conn = db()): Promise<string> {
  const found = await pick(c);
  if (found[0]) return found[0].id;
  await c.insert(accounts).values({
    provider: "manual", label: MANUAL_LABEL, credentialCiphertext: "none", credentialIv: "none", credentialKind: "none",
  }).onConflictDoNothing();
  const row = (await pick(c))[0];
  if (!row) throw new Error("The built-in account could not be created.");
  return row.id;
}

// ---- Add an app (spec §2) ----

export type AddByAddress = { name: string; url: string; repoId: string | null; rootDir: string | null; host: string; ws: string | null };
export type AddResult = { ok: true; appId: string; detected: DetectedLang } | { ok: false; error: string };

const HTTPS_ONLY = "Enter an https address.";
const NO_REPO = "No repository: monitors, pictures and heartbeats still work; no dependency checks or deploy history.";
const READ_MS = 8_000; // each GitHub read of the language detection
const MAX_APPS = 500;
const TIMEOUT_MS = 5_000; // the monitors' default timeout

type Repo = { id: string; fullName: string; defaultBranch: string | null };

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

// Monitors are https only, so an app added by address is too (normalizedOrigin also accepts http).
function httpsOrigin(url: string): string | null {
  const origin = normalizedOrigin(url);
  return origin?.startsWith("https://") ? origin : null;
}

const unread = (why: string): DetectedLang => ({ lang: null, framework: null, health: "/", found: `Couldn't read the repository: ${why}` });

// The one file whose text tells the framework, for the language detectLanguage will pick (same order as there).
function textToRead(files: string[]): [keyof Texts, string] | null {
  const has = (n: string) => files.includes(n);
  if (has("composer.json")) return ["composerJson", "composer.json"];
  if (has("go.mod") || has("Cargo.toml")) return null;
  if (has("pyproject.toml") || has("requirements.txt") || has("Pipfile")) {
    const lock = ["poetry.lock", "uv.lock", "Pipfile.lock", "requirements.txt", "pyproject.toml"].find(has);
    return lock ? ["pyLock", lock] : null;
  }
  if (has("pom.xml")) return ["pomXml", "pom.xml"];
  const gradle = ["build.gradle.kts", "build.gradle"].find(has);
  return gradle ? ["gradle", gradle] : null;
}

// The language from the folder's file list (the same GitHub listing the dependency scan uses) and at most one file's
// text. Never fails the add: an unreadable repository only changes the Found line.
async function detectRepo(repo: Repo, dir: string | null): Promise<DetectedLang> {
  if (isDemo()) return { ...detectLanguage([], {}), found: "The demo doesn't read repositories." };
  try {
    const t = await githubReadToken();
    if ("error" in t) return unread(t.error);
    const ref = repo.defaultBranch ?? "HEAD";
    const list = await rootFiles(t.token, repo.fullName, ref, { timeoutMs: READ_MS }, dir);
    if (!list.ok) return unread(list.error);
    const files = list.data.map((f) => f.name);
    const want = textToRead(files);
    const texts: Texts = {};
    if (want) {
      const r = await repoFile(t.token, repo.fullName, inDir(dir, want[1]), ref, LOCKFILE_MAX_BYTES, { timeoutMs: READ_MS });
      if (r.ok && r.data) texts[want[0]] = r.data;
    }
    return detectLanguage(files, texts);
  } catch {
    return unread("GitHub didn't answer.");
  }
}

// The folder of a repository the dependency scan reads, and for which app: one scan row per repository, decided by a
// watched app before an unwatched one, then by name (deps-db scanDirs). Vercel apps keep it in meta.rootDirectory.
// `except`: the app being edited, which may keep its own folder.
async function scannedFolder(c: Conn, repoId: string, except?: string): Promise<{ app: string; dir: string | null } | null> {
  const rows = await c.select({ name: resources.name, monitored: resources.monitored, meta: resources.meta }).from(appRepos)
    .innerJoin(resources, eq(resources.id, appRepos.appId))
    .where(and(eq(appRepos.repoId, repoId), isNull(resources.goneAt), except ? ne(resources.id, except) : undefined)).limit(50);
  rows.sort((a, b) => Number(!!b.monitored) - Number(!!a.monitored) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const first = rows[0];
  if (!first) return null;
  const meta = (first.meta ?? {}) as Record<string, unknown>;
  return { app: first.name, dir: appRootDir(meta) };
}

// Hosting › Add an app → Add and check now. Writes the app (under the built-in account), its `/` monitor and the
// repository link in one transaction behind the monitor lock, so the 20-monitor cap and the one-app-per-address rule
// hold when two requests race. The language detection reads GitHub before the lock is taken.
export async function addAppByAddress(v: AddByAddress, actorUserId: string | null): Promise<AddResult> {
  const origin = httpsOrigin(v.url);
  if (!origin) return { ok: false, error: HTTPS_ONLY };
  const rootDir = v.repoId ? cleanRootDir(v.rootDir) : null;
  let repo: Repo | null = null;
  if (v.repoId) {
    const [r] = await db().select({ id: githubRepos.id, fullName: githubRepos.fullName, defaultBranch: githubRepos.defaultBranch }).from(githubRepos)
      .where(and(eq(githubRepos.id, v.repoId), isNull(githubRepos.goneAt))).limit(1);
    if (!r) return { ok: false, error: "Pick a repository Watchbell reads (DevOps › Repositories)." };
    repo = r;
  }
  const detected: DetectedLang = repo ? await detectRepo(repo, rootDir) : { lang: null, framework: null, health: "/", found: NO_REPO };

  const out = await withMonitorLock(async (c): Promise<AddResult> => {
    const accountId = await manualAccountId(c);
    const added = await c.select({ name: resources.name, meta: resources.meta }).from(resources)
      .where(and(eq(resources.accountId, accountId), eq(resources.kind, "app"), isNull(resources.goneAt))).limit(MAX_APPS);
    const same = added.find((a) => {
      const url = (a.meta as Record<string, unknown> | null)?.url;
      return typeof url === "string" && normalizedOrigin(url) === origin;
    });
    if (same) return { ok: false, error: `Already watched as ${same.name}.` };
    const block = limitBlock(await activeCount(c));
    if (block) return { ok: false, error: block };
    if (repo) {
      const scanned = await scannedFolder(c, repo.id);
      if (scanned && scanned.dir !== rootDir) {
        return { ok: false, error: `${repo.fullName} is scanned in ${scanned.dir ?? "the repository root"} for ${scanned.app}.` };
      }
    }
    const [row] = await c.insert(resources).values({
      accountId, ...(v.ws ? { workspaceId: v.ws } : {}), kind: "app", externalId: randomUUID(), name: v.name, monitored: true,
      meta: { url: origin, host: v.host, language: detected.lang, framework: detected.framework, rootDir, addedBy: actorUserId },
    }).returning({ id: resources.id });
    await c.insert(monitors).values({ resourceId: row.id, kind: "http", url: `${origin}/`, expectedStatus: 200, timeoutMs: TIMEOUT_MS });
    if (repo) await c.insert(appRepos).values({ appId: row.id, repoId: repo.id, source: "manual", linkedBy: actorUserId });
    return { ok: true, appId: row.id, detected };
  });
  if (out.ok) await audit(`App added by address: ${v.name}`, out.appId, actorUserId);
  return out;
}

// ---- Edit and remove (spec §2 last bullet: the app page's "Added by address" box) ----

export type ByAddressView = {
  url: string | null; host: string | null; language: string | null; framework: string | null; rootDir: string | null;
  workflow: string | null; repo: { id: string; fullName: string } | null;
};
export type EditByAddress = Omit<AddByAddress, "ws"> & { workflow: string | null };
export type Saved = { ok: true; message: string } | { ok: false; error: string };

const NOT_BY_ADDRESS = "That app isn't one added by address.";

async function manualApp(c: Conn, appId: string): Promise<{ id: string; name: string; accountId: string; meta: Record<string, unknown> } | null> {
  const [r] = await c.select({ id: resources.id, name: resources.name, accountId: resources.accountId, meta: resources.meta }).from(resources)
    .innerJoin(accounts, eq(accounts.id, resources.accountId))
    .where(and(eq(resources.id, appId), eq(resources.kind, "app"), eq(accounts.provider, "manual"), isNull(resources.goneAt))).limit(1);
  return r ? { ...r, meta: (r.meta ?? {}) as Record<string, unknown> } : null;
}

// What the box shows and its Edit form starts from. Null for an app that isn't one added by address.
export async function byAddressView(appId: string): Promise<ByAddressView | null> {
  const app = await manualApp(db(), appId);
  if (!app) return null;
  const [repo] = await db().select({ id: githubRepos.id, fullName: githubRepos.fullName }).from(appRepos)
    .innerJoin(githubRepos, eq(githubRepos.id, appRepos.repoId)).where(and(eq(appRepos.appId, appId), isNull(githubRepos.goneAt))).limit(1);
  const m = app.meta;
  return {
    url: str(m.url), host: str(m.host), language: str(m.language), framework: str(m.framework), rootDir: cleanRootDir(m.rootDir),
    workflow: str(m.deployWorkflow), repo: repo ?? null,
  };
}

// Details › Added by address › Edit (operator). The same rules as Add: an https address no other app added by address
// has, a repository Watchbell reads, and a folder that doesn't clash with how that repository is already scanned. A new
// address moves the app's monitors with it (same paths); a new repository or folder reads its language again (the
// add's one GitHub listing); no repository clears the language. The deploy workflow is the one given (empty lets the
// collector pick it again). Written behind the monitor lock, like Add.
export async function updateAppByAddress(appId: string, v: EditByAddress, actorUserId: string | null): Promise<Saved> {
  const origin = httpsOrigin(v.url);
  if (!origin) return { ok: false, error: HTTPS_ONLY };
  const before = await byAddressView(appId);
  if (!before) return { ok: false, error: NOT_BY_ADDRESS };
  const rootDir = v.repoId ? cleanRootDir(v.rootDir) : null;
  let repo: Repo | null = null;
  if (v.repoId) {
    const [r] = await db().select({ id: githubRepos.id, fullName: githubRepos.fullName, defaultBranch: githubRepos.defaultBranch }).from(githubRepos)
      .where(and(eq(githubRepos.id, v.repoId), isNull(githubRepos.goneAt))).limit(1);
    if (!r) return { ok: false, error: "Pick a repository Watchbell reads (DevOps › Repositories)." };
    repo = r;
  }
  const repoChanged = (repo?.id ?? null) !== (before.repo?.id ?? null);
  const reread = repo !== null && (repoChanged || rootDir !== before.rootDir);
  const detected = reread && repo ? await detectRepo(repo, rootDir) : null;

  const out = await withMonitorLock(async (c): Promise<Saved> => {
    const app = await manualApp(c, appId);
    if (!app) return { ok: false, error: NOT_BY_ADDRESS };
    const others = await c.select({ id: resources.id, name: resources.name, meta: resources.meta }).from(resources)
      .where(and(eq(resources.accountId, app.accountId), eq(resources.kind, "app"), isNull(resources.goneAt), ne(resources.id, appId))).limit(MAX_APPS);
    const same = others.find((a) => {
      const url = (a.meta as Record<string, unknown> | null)?.url;
      return typeof url === "string" && normalizedOrigin(url) === origin;
    });
    if (same) return { ok: false, error: `Already watched as ${same.name}.` };
    if (repo) {
      const scanned = await scannedFolder(c, repo.id, appId);
      if (scanned && scanned.dir !== rootDir) {
        return { ok: false, error: `${repo.fullName} is scanned in ${scanned.dir ?? "the repository root"} for ${scanned.app}.` };
      }
    }
    const rest = { ...app.meta };
    delete rest.deployWorkflow;
    // A new repository or workflow is read on the collector's next run (it reads the app read longest ago first).
    if (repoChanged || (v.workflow ?? null) !== str(app.meta.deployWorkflow)) delete rest.deployReadAt;
    const language = !repo ? null : detected ? detected.lang : str(app.meta.language);
    const framework = !repo ? null : detected ? detected.framework : str(app.meta.framework);
    const meta = { ...rest, url: origin, host: v.host, language, framework, rootDir, ...(repo && v.workflow ? { deployWorkflow: v.workflow } : {}) };
    await c.update(resources).set({ name: v.name, meta, updatedAt: new Date() }).where(eq(resources.id, appId));
    const oldOrigin = httpsOrigin(str(app.meta.url) ?? "");
    if (oldOrigin && oldOrigin !== origin) {
      // Only the http monitors on the old address (a heartbeat's url is "heartbeat:…").
      await c.update(monitors).set({ url: sql`${origin}::text || substr(${monitors.url}, ${oldOrigin.length + 1}::int)`, updatedAt: new Date() })
        .where(and(eq(monitors.resourceId, appId), like(monitors.url, `${oldOrigin.replace(/[\\%_]/g, "\\$&")}/%`)));
    }
    if (repoChanged) {
      await c.delete(appRepos).where(eq(appRepos.appId, appId));
      if (repo) await c.insert(appRepos).values({ appId, repoId: repo.id, source: "manual", linkedBy: actorUserId });
    }
    return { ok: true, message: `${v.name} saved.` };
  });
  if (out.ok) await audit(`App edited: ${v.name}`, appId, actorUserId);
  return out;
}

// Details › Added by address › Remove (owner, behind a confirm). Deletes the app's row, which takes its monitors (with
// their checks), its repository link, its deploy runs and its snapshot with it (foreign keys, on delete cascade). Events
// stay as the record; the audit line names the app. Refuses every app that isn't one added by address: a synced app is
// removed with "Remove from console", which keeps its row for the next sync.
export async function deleteAppByAddress(appId: string, actorUserId: string | null): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  const refused = { ok: false as const, error: "Only an app added by address can be removed here." };
  const app = await manualApp(db(), appId);
  if (!app) return refused;
  const gone = await db().delete(resources)
    .where(and(eq(resources.id, appId), eq(resources.accountId, app.accountId), eq(resources.kind, "app"))).returning({ id: resources.id });
  if (!gone.length) return refused;
  // The row is gone, so the event can't point at it (events.resource_id is set null on delete anyway).
  await audit(`App removed: ${app.name}`, null, actorUserId);
  return { ok: true, name: app.name };
}

// The action already happened, so a failed audit write is logged and doesn't undo or hide it.
async function audit(message: string, resourceId: string | null, actorUserId: string | null): Promise<void> {
  try {
    await recordAction({ kind: "ok", message, resourceId, actorUserId });
  } catch {
    console.warn("audit event failed");
  }
}

// ---- First check (spec §2, the mockup's "First check") ----

export type CheckStep = { title: string; ok: boolean; detail: string };

const PICTURE_MS = 5_000;
const SCAN_MS = 25_000; // the page allows 60 s for the whole check


async function reach(appId: string, origin: string): Promise<CheckStep> {
  const title = "Reach the address";
  const [m] = await db().select({ id: monitors.id }).from(monitors)
    .where(and(eq(monitors.resourceId, appId), eq(monitors.kind, "http"), eq(monitors.url, `${origin}/`))).limit(1);
  if (!m) return { title, ok: false, detail: `The monitor on ${origin}/ is gone.` };
  const r = await checkMonitorNow(m.id);
  return r.ok ? { title, ok: r.passed !== false, detail: `GET ${origin}/ → ${r.message}` } : { title, ok: false, detail: r.error };
}

async function picture(): Promise<CheckStep> {
  const title = "First status picture";
  try {
    const { extensions } = await import("@/lib/extensions");
    if (!extensions.pictures) return { title, ok: false, detail: "Status pictures aren't set up on this console." };
    await extensions.pictures.kick("state", { deadline: Date.now() + PICTURE_MS });
    return { title, ok: true, detail: "Asked for one; it shows on the app page in a few minutes." };
  } catch {
    return { title, ok: false, detail: "Couldn't ask for one now; the hourly run takes it." };
  }
}

async function scan(repo: Repo, rootDir: string | null): Promise<CheckStep> {
  const title = "Scan the dependencies";
  if (isDemo()) return { title, ok: true, detail: "Skipped in the demo" };
  try {
    const t = await githubReadToken();
    if ("error" in t) return { title, ok: false, detail: t.error };
    const s = await scanRepo(t.token, { id: repo.id, fullName: repo.fullName, defaultBranch: repo.defaultBranch, scannedAt: null, rootDir }, Date.now() + SCAN_MS, { force: true });
    if (s.status === "failed") return { title, ok: false, detail: s.error ?? "The scan failed." };
    if (s.status === "unchanged") return { title, ok: true, detail: "Unchanged since the last scan" };
    const v = s.vulns ?? 0;
    return { title, ok: true, detail: `${s.packages ?? 0} packages, ${v} known vulnerabilit${v === 1 ? "y" : "ies"}` };
  } catch {
    return { title, ok: false, detail: "The scan didn't finish. Scan now on the app page tries again." };
  }
}

async function health(appId: string, origin: string, path: string, actorUserId: string | null): Promise<CheckStep> {
  const title = "Add the health monitor";
  if (path === "/") return { title, ok: true, detail: "No usual health path for this app; the / monitor covers it" };
  const url = `${origin}${path}`;
  const r = isDemo() ? simulatedCheck(200) : await checkUrl(url, { expectedStatus: 200, timeoutMs: TIMEOUT_MS });
  if (!r.ok) return { title, ok: false, detail: `${path} ${r.statusCode !== null ? `answered ${r.statusCode}` : `didn't answer (${r.error ?? "no answer"})`}: not added` };
  const made = await createMonitor(appId, { url, expectedStatus: 200, timeoutMs: TIMEOUT_MS, bodyContains: null, jsonPath: null, jsonEquals: null });
  if (!made.ok) return { title, ok: false, detail: made.error };
  await audit(`Monitor added: ${hostPath(url)}`, appId, actorUserId);
  return { title, ok: true, detail: `${path} answers 200: added as a second monitor` };
}

// Run once right after Add and check now: check `/`, ask for the first status picture, name the repository's language,
// scan it, and add the language's health path as a second monitor only if it answers 200. Each step reports its own
// failure; none stops the next. Afterwards the collector checks the app like any other.
export async function firstCheck(appId: string, actorUserId: string | null = null): Promise<{ steps: CheckStep[] }> {
  // Only apps added by address (the built-in account); a synced app's monitors come from its sync.
  const [app] = await db().select({ id: resources.id, name: resources.name, meta: resources.meta }).from(resources)
    .innerJoin(accounts, eq(accounts.id, resources.accountId))
    .where(and(eq(resources.id, appId), eq(resources.kind, "app"), eq(accounts.provider, "manual"), isNull(resources.goneAt))).limit(1);
  const meta = (app?.meta ?? {}) as Record<string, unknown>;
  const origin = httpsOrigin(str(meta.url) ?? "");
  if (!app || !origin) return { steps: [{ title: "Reach the address", ok: false, detail: "That app no longer exists." }] };

  const steps: CheckStep[] = [await reach(app.id, origin), await picture()];
  const [repo] = await db().select({ id: githubRepos.id, fullName: githubRepos.fullName, defaultBranch: githubRepos.defaultBranch }).from(appRepos)
    .innerJoin(githubRepos, eq(githubRepos.id, appRepos.repoId)).where(and(eq(appRepos.appId, app.id), isNull(githubRepos.goneAt))).limit(1);
  const lang = str(meta.language);
  const framework = str(meta.framework);
  if (repo) {
    const named = lang ? [LANGUAGES[lang]?.name ?? lang, framework].filter(Boolean).join(" · ") : "no known manifest found";
    steps.push({ title: "Read the repository", ok: true, detail: `${repo.fullName} → ${named}` });
    steps.push(await scan(repo, cleanRootDir(meta.rootDir)));
  } else {
    steps.push({ title: "Read the repository", ok: true, detail: "No repository" });
    steps.push({ title: "Scan the dependencies", ok: true, detail: "Skipped: no repository" });
  }
  steps.push(await health(app.id, origin, healthPath(lang, framework), actorUserId));
  return { steps };
}
