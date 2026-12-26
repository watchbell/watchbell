# Any language, any host

Bahasa Indonesia: [id/any-language.md](id/any-language.md)

From 1.9, Watchbell also watches apps that aren't Vercel projects: a PHP, Go, Python, Java, Rust or Node app on a VPS,
Render, Fly.io, shared hosting or any other host. You add the app by its address. With its GitHub repository linked,
Watchbell also scans its dependencies, shows its deploys from GitHub Actions and can start a deploy. Watchbell builds
and hosts nothing itself: deploys run in your own GitHub Actions.

- [Add an app by its address](#add-an-app-by-its-address)
- [Dependency advisories in other languages](#dependency-advisories-in-other-languages)
- [The Dependencies page](#the-dependencies-page)
- [Deploy history from GitHub Actions](#deploy-history-from-github-actions)
- [Deploy an app](#deploy-an-app)
- [NEW and UPDATED in the menu](#new-and-updated-in-the-menu)

## Add an app by its address

Open **Hosting › Add an app** (in the menu under Apps; operators and owners). Of the three cards at the top, **Add by
address** is the form. **Vercel** says that Vercel projects keep coming from the sync on Connections, and **Render, Fly,
Cloudflare, a VPS agent** is greyed out and says **Coming later**: reading a host's own API is a later step.

- **Name**: up to 60 characters.
- **Address**: a public `https://` address, such as `https://my-app.example.com`. Only the origin is kept: the host in
  lower case, without path, query or `#`. So `https://My-App.example.com/login` is the same app as
  `https://my-app.example.com`, and a second app with it is refused ("Already watched as my-app."). As for monitors,
  `http://`, a port other than 443 and private or local addresses are refused.
- **GitHub repository** (optional): one of the repositories Watchbell already reads (DevOps › Repositories), so it
  needs the [read-only GitHub token](providers.md#github-read-only). Without one, monitors and heartbeats still work,
  but there are no dependency checks and no deploy history.
- **Folder in the repository** (optional): like Vercel's Root Directory, for example `apps/api`. Empty means the
  repository root. Watchbell scans one folder per repository: when another app already uses the repository with a
  different folder, the form refuses and names it ("acme/shop is scanned in apps/web for shop").
- **Runs on**: the host names from Deploy an app, with **VPS (own server)** first and **Something else** last. It is a
  label; Watchbell doesn't connect to the host.

**Add and check now** adds the app to the workspace you are viewing, with a monitor on `/`, and runs a first check in
five steps:

1. **Reach the address**: the `/` monitor is checked once.
2. **First status picture**: asked for on a console that takes status pictures; otherwise the step reads "Status
   pictures aren't set up on this console."
3. **Read the repository**: the language Watchbell found, or "No repository".
4. **Scan the dependencies**: how many packages and known vulnerabilities, or "Skipped: no repository".
5. **Add the health monitor**: the language's usual health path (see [The language](#the-language)), added as a second
   monitor only if it answers 200.

A failed step doesn't stop the next one. An address that doesn't answer is still added: the monitor is there to tell
you. Both monitors count toward the 20-monitor limit; when it is reached, the add is refused.

### What it watches without a provider token

Everything Watchbell checks by itself works for an app added by address as for a Vercel app: HTTP monitors every
minute, heartbeats, alerts, uptime and response time, maintenance windows, workspaces and the status page.
**Uptime › Add monitor** offers it like any other app. The Applications list marks it **added by URL** with its
language, and the app page shows the language, the chip and the host next to its name.

A linked repository adds the [dependency advisories](#dependency-advisories-in-other-languages) and the
[deploy history](#deploy-history-from-github-actions).

What needs the host's own API waits for host sync, a later step: the Environment card and the Logs tab say so. There
is no redeploy, roll back or promote, and no page views.

### The language

Watchbell lists the repository's root files (or the folder's) once and reads at most one of them. The first row that
matches wins, so a Laravel app with a `package.json` for Vite is PHP.

| Files | Language | Health path tried |
|---|---|---|
| `composer.json` (Laravel when it requires `laravel/framework`) | PHP | `/up` for Laravel, otherwise none |
| `go.mod` | Go | `/healthz` |
| `Cargo.toml` | Rust | `/health` |
| `pyproject.toml`, `requirements.txt` or `Pipfile` (FastAPI or Django when the lockfile names it) | Python | `/healthz` |
| `pom.xml`, `build.gradle` or `build.gradle.kts` (Spring when it mentions `spring-boot`) | Java | `/actuator/health` for Spring, otherwise none |
| `package.json` | Node | none |

With none of them the line reads "No known manifest found". The language only labels the app and picks the health
path; the dependency scan reads the files of every package manager it finds anyway.

### The built-in account

Apps added by address belong to one built-in account, **Added by address**, made the first time you add one. It holds
no token, isn't shown on Connections, and is never synced or tested. It can't be removed there either, because that
would remove every app added by address. The Vercel sync never touches these apps.

### Edit or remove

The app page's Details tab has an **Added by address** box: name, address, runs on, language, repository, folder and
deploy workflow.

- **Edit** (operators and owners) follows the same rules as Add. A new address moves the app's monitors with it, keeping
  their paths. A new repository or folder reads the language again; no repository clears it. The deploy workflow can
  be set here too (see [Which workflow](#which-workflow)).
- **Remove** (owner only, after a confirm) deletes the app from Watchbell with its monitors and their history, its
  deploy runs and its repository link. Events keep the record. The app itself, its host and its repository aren't
  touched.

## Dependency advisories in other languages

With a repository linked, the app's Dependencies card reads the dependency files in the scanned folder and asks
OSV.dev for each package's advisories, as it does for npm: in the scan every 6 hours, on **Scan now**, and in the
first check. A repository with files of several package managers is scanned for each. A Laravel app with a Vite front
end gets both its `composer.lock` and its `package-lock.json` read, listed on one card.

### Which files are read

One file per package manager: the first in this list that the folder has.

| Ecosystem | Files, in the order tried | Notes |
|---|---|---|
| npm | `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock` | As before. Without a lockfile, `package.json` gives an approximate list. |
| Packagist (PHP) | `composer.lock` | `packages-dev` counts as dev. Branch versions such as `dev-main` are skipped. |
| Go | `go.mod` | The `require` lines, indirect ones included. `go.sum` isn't read: it keeps versions that are no longer used. A `replace` with a local folder skips that module. |
| PyPI (Python) | `poetry.lock`, `uv.lock`, `Pipfile.lock`, `requirements.txt` | Poetry's dev groups and Pipfile's `develop` count as dev. In `requirements.txt` only `name==version` lines are read. `pyproject.toml` on its own isn't read. |
| Maven (Java) | `gradle.lockfile`, `pom.xml` | `gradle.lockfile` is exact; a package used only by test configurations counts as dev. `pom.xml` gives the declared dependencies with a version (`${property}` is read from `<properties>`; `test` scope counts as dev). |
| crates.io (Rust) | `Cargo.lock` | Only packages from crates.io; the workspace's own crates and git crates are skipped. |

Two of these are approximate, and the card says so:

- `pom.xml`: "approximate: packages that come through other packages aren't known without running Maven". A
  dependency without a `<version>` (it comes from a parent or a BOM) is skipped.
- `requirements.txt` with lines that pin no exact version: those lines are skipped and counted ("2 lines without a
  pinned version were skipped").

For exact results, commit a `gradle.lockfile`, or a Poetry, uv or Pipfile lockfile.

### What works as for npm, and what doesn't

- Severity, the split between production and dev packages, and the **Development tools** row work as for npm. An
  advisory of another ecosystem reads, for example, `OSV.dev · Packagist` under the package name.
- The **VulnerableDependency** alert fires for a critical or high advisory in a production package of any ecosystem. A
  moderate advisory alerts only on a direct npm dependency: only `package.json` tells Watchbell which packages are
  direct, so a moderate advisory elsewhere is listed and doesn't alert.
- Fix pull requests (update PRs, **Fix transitive packages in a PR** and automatic security fixes) stay npm-only. The
  card says, for example, "Fix PRs for Packagist come in a later step."

## The Dependencies page

**DevOps › Dependencies** (under Code, every role) lists the open advisories of every watched app in the workspace you
are viewing, Vercel apps included, across package managers.

- The filter at the top: All, npm, Packagist, Go, PyPI, Maven, crates.io. It is part of the page address
  (`/dependencies?eco=PyPI`), so a filtered view can be linked.
- One tile per ecosystem: how many apps have an open advisory, and how many advisories are open.
- The table: application, package, version, severity and ecosystem with the file it came from, the most severe first.
  A row opens the app.

With nothing open it reads "No open advisory in N scanned app(s)." The page shows what the scans stored; it scans
nothing itself.

## Deploy history from GitHub Actions

For an app added by address with a linked repository, Watchbell reads the runs of the repository's deploy workflow and
shows them on the app page's Deployments tab and in **Hosting › Deployments**, next to the Vercel deployments. This
works for any language and host, as long as the deploy runs in GitHub Actions. It uses the
[read-only GitHub token](providers.md#github-read-only), which already has Actions: Read; there is nothing to add.

An app deployed some other way (FTP, or a host's own git integration) shows no runs until host sync, a later step.

### Which workflow

Watchbell lists `.github/workflows` in the repository and takes the one file whose file name or `name:` contains
"deploy" (in any case). With none or several, the Deployments tab says so: set the file under Details › Added by
address › **Edit** › **Deploy workflow**, for example `deploy.yml`. Leave it empty to let Watchbell pick again.

The collector lists the workflows on one run and reads the runs from the next. When the workflow is renamed or
deleted, Watchbell forgets it and looks again; the runs already shown stay.

### How runs are shown

- Each collector run reads the newest 20 runs of the workflow, one GitHub call per app at most, the app read longest
  ago first.
- Only runs started by a push or by hand (`workflow_dispatch`) count. Pull request runs of the same workflow don't.
- Queued or in progress is building; success is ready; failure, timed out or a startup failure is error; cancelled is
  canceled, which raises no alert (`concurrency: cancel-in-progress` cancels runs all the time). Runs with another
  result, such as skipped, aren't shown.
- Runs on the default branch are production, others are preview. The newest successful production run is **Current**
  and is the app's Last deploy.
- Each row links to its run on GitHub. These rows have no redeploy, roll back or promote, and auto-rollback leaves them
  alone.
- A failed production run raises **DeploymentFailed**, like a failed Vercel production deployment.

### The Deploy button

On the Deployments tab, operators and owners get a branch select and **Deploy**. It starts the deploy workflow on that
branch, the same as **Run workflow** on GitHub. The button shows when all of these hold:

- The [PR-write GitHub token](providers.md#github-pr-write) is connected, has **Actions: Read and write**, and has the
  repository among its selected repositories. Add the permission to the existing token on GitHub; it needs nothing else
  for this.
- The workflow file on the default branch has a `workflow_dispatch` trigger under `on:` (a mention in a comment doesn't
  count), and the workflow is enabled on GitHub.
- The read-only token is connected: Watchbell reads the workflow file and the runs with it, never with the PR-write
  token.

```yaml
on:
  push:
    branches: [main]
  workflow_dispatch:
```

Without the PR-write token, or when GitHub refuses it (403), the tab shows the runs and one line: "To deploy from
Watchbell, give the PR-write token Actions: Read and write on Connections." It raises no alert. When the workflow has
no `workflow_dispatch` trigger, or is disabled, the tab shows the runs with no button and no line; add the trigger to
get the button.

**Deploy** asks first, for example "Deploy main of acme/my-app with deploy.yml?". The branches offered are the
default branch, then the branches of recent runs. A deploy is refused while a run of the workflow is still queued or in
progress. Events records "Deploy started: my-app main", and about 10 seconds later Watchbell reads the runs once, so the
new run shows without waiting for the collector. When GitHub answers 422, the branch doesn't exist or its copy of the
workflow has no `workflow_dispatch` trigger.

## Deploy an app

**Hosting › Deploy an app** has a **Rust** tile: Render (Docker; sleeps after 15 minutes idle), Cloudflare (Workers
through WebAssembly; 10 ms CPU per request), Northflank (Docker; card required) and Fly.io (Docker; card needed).

The hosts were checked against their official pages again on 24 Dec 2026. Railway is now listed as free, with $5 of
credit a month and no card, and its apps sleep after a few minutes idle. Northflank's free plan needs a card (checked,
not charged). Deno Deploy is free until it closes in April 2027.

The **Watchbell can** line says what Watchbell does with the app on that host once it is added by address: "Uptime,
pictures, heartbeats, dependencies, deploys from Actions" on hosts deployed from git, Docker or a CLI, and "Uptime,
pictures, heartbeats" on FTP hosts such as InfinityFree. Vercel's line is as before.

Step 4, **When it's live, add it to Watchbell**, opens Add an app with **Runs on** already set to that host. The
guides for the big clouds end the same way.

## NEW and UPDATED in the menu

For 30 days after a release, the menu tags the pages it added with **NEW** and the pages it changed with **UPDATED**.
For 1.9 (released 24 Dec 2026) that is NEW on Add an app and Dependencies, and UPDATED on Applications, Deployments,
Deploy an app and Uptime. The tags go by themselves from 23 Jan 2027; there is nothing to dismiss.
