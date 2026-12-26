# Changelog

All notable changes to Watchbell are listed here. Versions follow [Semantic Versioning](https://semver.org).

## 1.9.1

Vulnerable-package alerts you can act on, and a quieter Telegram.

### Added

- **Transitive fixes in a new major version:** when a transitive package is fixed only in a new major (for example
  `parse5` 7.3.0, fixed in 8.1.1), **Fix transitive packages in a PR** also updates the packages that depend on it,
  read from `package-lock.json` at the last scan. A newer release of a parent inside its own range often takes the
  fixed major (`hast-util-raw` 9.2.2 asks for `parse5 ^8`), so one lockfile update moves both. The card names those
  parents and counts only the vulnerable packages. A package and its parents always go out together under the 50-name
  limit. See [Auto-actions › Fixing transitive packages](docs/auto-actions.md#fixing-transitive-packages).
- **Silence buttons on Telegram:** each opened or repeated alert on a Telegram notice gets **🔕 Silence: <name>** (the
  first four, in the message's order), which silences it until it resolves and is recorded in the audit log. They show
  where the approval buttons can be turned on (the Telegram updates switch and your linked account). If Telegram refuses
  the buttons, the notice goes out without them. See [Notifications › Silence buttons](docs/notifications.md#silence-buttons-191).

### Changed

- **A vulnerable-package alert with nothing to apply yet repeats once a day,** not every 6 hours, and says so ("Nothing
  to apply yet, so Watchbell repeats this once a day."). An advisory waits when it has no fixed version, or the last
  transitive fix left its package open (including a run that had nothing to push). A new advisory still notifies at once.
- **Add an app:** the "Render, Fly, Cloudflare, a VPS agent" card is greyed out and says **Coming later**.

### Upgrading

Nothing to do: no migrations, and the workflow in your actions repository is unchanged. The parents are recorded at the
next dependency scan of each repository (Scan now on an app's Dependencies card does it at once).

## 1.9.0

Any language, any host: apps that aren't on Vercel, with dependency advisories and deploys from GitHub Actions.

### Added

- **Add an app by its address:** Hosting › Add an app watches an app on any host (a VPS, Render, Fly.io, shared
  hosting…) in any language. Give it a name, a public https address, optionally the GitHub repository and folder it is
  built from, and where it runs. **Add and check now** adds a monitor on `/` and checks it, names the repository's
  language (PHP and Laravel, Go, Python with FastAPI or Django, Java and Spring, Rust, Node), scans its dependencies and
  adds the usual health path (`/up`, `/actuator/health`, `/healthz`, `/health`) as a second monitor when it answers 200.
  The app works like any other on Uptime, alerts, maintenance windows, workspaces and the status page; no provider token
  is needed. Edit it, or remove it (owner), from the **Added by address** box on its Details tab. See
  [Any language, any host](docs/any-language.md).
- **Dependency advisories for five more ecosystems:** the Dependencies card reads `composer.lock` (Packagist), `go.mod`
  (Go), `poetry.lock`, `uv.lock`, `Pipfile.lock` or pinned `requirements.txt` lines (PyPI), `gradle.lockfile` or
  `pom.xml` (Maven) and `Cargo.lock` (crates.io), and asks OSV.dev as for npm. A repository with several package
  managers is scanned for each. `pom.xml` and a `requirements.txt` with unpinned lines are marked approximate. Fix pull
  requests stay npm-only for now; the card says so. See
  [Which files are read](docs/any-language.md#which-files-are-read).
- **Dependencies page** (DevOps › Dependencies): every open advisory of every watched app, with a filter and a tile per
  ecosystem; a row opens the app.
- **Deploy history from GitHub Actions:** for an app added by address, the runs of its repository's deploy workflow show
  on its Deployments tab and in Hosting › Deployments, read with the read-only GitHub token. Watchbell picks the one
  workflow whose name says deploy, or the one you set. Push and manual runs count; a failed production run raises
  DeploymentFailed, a cancelled one nothing.
- **Deploy button:** on that tab, operators and owners can start the deploy workflow on a branch (`workflow_dispatch`).
  It needs **Actions: Read and write** on the GitHub PR-write token and a `workflow_dispatch` trigger in the workflow;
  without the permission the tab says what to add. It refuses while a run is still in progress. See
  [The Deploy button](docs/any-language.md#the-deploy-button).
- **Deploy an app:** a Rust tile (Render, Cloudflare Workers through WebAssembly, Northflank, Fly.io), a **Watchbell
  can** line per host that says what an app added by address gets there, and a step 4 that opens Add an app with the
  host already set. The hosts were checked against their official pages again on 24 Dec 2026: Railway is now listed
  as free, with $5 of credit a month, and sleeps when idle; Northflank needs a card; Deno Deploy closes in April 2027.
- **NEW and UPDATED tags** in the menu for 30 days after a release: NEW on Add an app and Dependencies, UPDATED on
  Applications, Deployments, Deploy an app and Uptime.
- **Docker image:** `ghcr.io/watchbell/watchbell`, first published with 1.8.10, is now built for every release with the
  same tag (`1.9.0`, `1.9`, `latest`). See [Docker and Kubernetes](docs/docker.md).

### Fixed

- On a self-hosted Watchbell that has no owner yet, sign-in now sends you to `/setup` instead of a form nobody can use
  (a container never opens `/setup` by itself). The setup page names the container log for the setup code.
- The command line ignores a Kubernetes service link in `WATCHBELL_PORT` or `WATCHBELL_HOST` (`tcp://…`, set for a
  Service named `watchbell`) and says so at start, instead of refusing to start.

### Security

- `vite` 8.4.4 in the app's development tools (it isn't part of the running console).

### Upgrading

A self-hosted Watchbell applies its own migrations on start. With your own Postgres (`DATABASE_URL`), apply
`app/drizzle-selfhost/0016` to `0018` first. The cloud edition needs migrations `0069` to `0071` (two tables for
status pictures, which this edition doesn't take yet, and the `manual` provider plus an ecosystem and file on
dependency advisories). The workflow in your actions repository is unchanged. To use **Deploy** on an app added by
address, add **Actions: Read and write** to the GitHub PR-write token; deploy history needs nothing new, since the
read-only token already has Actions: Read.

## 1.8.10

Small fixes to transitive fixes, and no Vercel script on self-host.

### Fixed

- **Two clicks at once:** asking for a transitive fix now claims its place in one database statement, so two tabs, two
  apps in the same folder, or two apps that share one lockfile (a workspace's root lockfile) can't send GitHub Actions
  two requests for the same lockfile. The second one is told a request is already waiting.
- A transitive fix is refused, with the reason, while DevOps is off (Manage › Sections) or when the app is gone from
  its provider. With DevOps off the card says why instead of showing the button; a gone app has no button.
- A failed request to GitHub Actions gives its place back at once, so you can ask again without waiting.
- When recording the opened pull request fails, the next round finds the PR and records it instead of losing it.
- A branch GitHub Actions pushed after the 10-minute wait that Watchbell can't delete (for example 403) is reported
  once on the card, naming the branch to delete, instead of being retried all day. A timeout is still retried.
- The "GitHub Actions didn't push a change" line now says to copy the workflow again from the Settings tab and check
  its secret name when every run fails.
- Self-hosted pages no longer load `/_vercel/insights/script.js` (a 404 outside Vercel); on Vercel it loads as before.

### Security

- Dependencies updated within their ranges: `cross-spawn` 7.1.2 (GHSA-ghv9-86vm-4v8m, command injection on Windows,
  critical), `hono` and `@hono/node-server`, `minimatch` and the `typescript-eslint` packages. `npm audit`: 0
  vulnerabilities.

### Upgrading

Nothing to do. No migrations, and the workflow in your actions repository is unchanged.

## 1.8.9

See where a transitive fix is.

### Added

- **Transitive fix progress:** after **Fix transitive packages in a PR**, the Dependencies card shows eight steps, from
  asking GitHub Actions to ready to merge, with the time of each and links to your actions repository's runs and to the
  PR. A stop turns its step red with the reason (yellow when there was nothing to change) and stays on the card for a
  day. No new token permission and no extra GitHub calls: the steps come from what Watchbell already records. See
  [Auto-actions › Fixing transitive packages](docs/auto-actions.md#fixing-transitive-packages).

### Fixed

- The card and the docs named a Settings tab that doesn't exist ("Settings › Lockfile via GitHub Actions"); they now
  say **Settings › Lockfile**.

### Upgrading

Nothing to do. No migrations, and the workflow in your actions repository is unchanged.

## 1.8.8

Fix transitive packages from the console.

### Added

- **Fix transitive packages in a PR:** on an app's Dependencies card, the owner asks Watchbell to fix the advisories of
  packages that aren't in `package.json` (production and dev-only together). Your actions repository runs
  `npm update <names> --package-lock-only --ignore-scripts` on a new branch; Watchbell opens one lockfile-only pull
  request per app with each package `before → after` and what is still open, watches its checks, preview and smoke
  test, and stops at ready to merge (it never merges it). A branch it won't open a PR for is deleted. npm
  `package-lock.json` version 2 or 3 only. See [Auto-actions › Fixing transitive packages](docs/auto-actions.md#fixing-transitive-packages).

### Upgrading

Copy the lockfile workflow again (Settings › Lockfile via GitHub Actions) into your actions repository: it has a second
job. No migrations.

## 1.8.7

The small fixes left from the review of 1.8.6, and two older ones.

### Fixed

- **Alerts › Sources:** the set-up wizard (and its shown-once URL) survives a switch to another tab; step 3 compares
  with the server's clock instead of the browser's; **Send a test alert** says the rule ExternalAlert is off instead of
  "sent"; this month's counts read "alerts received · calls refused" (a refused call counts once, whatever it held).
- **Alertmanager webhook:** notices go out only when a call queued one (a repeat of a firing alert queues none), and a
  call whose alerts couldn't be saved gives its share of the per-minute limit back, so the retry isn't refused for it.
  The docs now say what Alertmanager really does: it retries a 503 with backoff, and doesn't retry a 429 (it sends the
  group again at its next `group_interval`).
- **API explorer:** the Alertmanager webhook has no Try it (a call would open a real alert here), and its snippets read
  the token from `$ALERTMANAGER_TOKEN` instead of `$HEARTBEAT_TOKEN`.
- **Vulnerable package alert:** a package with several advisories is named once, with the highest fix (it read
  `websocket-driver 0.7.5 → 0.8.0` and `→ 0.8.1` side by side).
- **Client PDF report:** the "…" after a cut last line stays inside the margin.

## 1.8.6

Prometheus Alertmanager's alerts in Watchbell, and AI provider shortcuts.

### Added

- **Alertmanager:** Prometheus Alertmanager can send its alerts to `POST /api/alertmanager/{token}` (webhook version
  4). Firing opens an alert of the new rule ExternalAlert, resolved closes it, and Alertmanager's fingerprint keeps one
  alert per fingerprint; they get the same notices, silences and Ask AI as Watchbell's own alerts, and resolve as
  stale after 24 hours without word. Set it up on the new **Alerts › Sources** tab with a three-step wizard that shows
  the secret URL once, fills `alertmanager.yml` in and waits for a test alert. Replace, revoke and a Watchbell test
  alert are there too. At most 256 KB and 100 alerts a call, 120 alerts a minute per source; Watchbell keeps only a
  hash of the token and never logs a body. **Alerts › Firing** shows each alert's source, a source filter and the
  labels Alertmanager sent. See [Alertmanager](docs/alertmanager.md).
- **AI:** shortcuts beside **Connect a custom server** fill the form in for DeepSeek and, on a self-hosted
  Watchbell, for Ollama (no key). See [AI › Add a provider](docs/ai.md#add-a-provider).

### Fixed

- **The daily job's own heartbeat** alarmed every day although the daily job ran fine, once its ping URL had been
  replaced: the job pinged with the old token from `DAILY_HEARTBEAT_TOKEN`. It now pings its heartbeat by id, so a new
  ping URL can't cut it off. Pick the heartbeat on **Uptime** with its menu › **Ping from the daily job** (owner
  only); an existing `DAILY_HEARTBEAT_TOKEN` that still matches links it by itself on the next run.

### Upgrading

The cloud edition needs migrations `0067` and `0068` (the table `ingest_sources`, a `labels` column on alerts, and
the rule ExternalAlert); a self-hosted Watchbell applies its own on start.

## 1.8.5

Prometheus metrics, and the small fixes left from the review of 1.8.4.

### Added

- **Prometheus metrics:** `GET /api/v1/metrics` gives the active monitors (up, degraded, latency, 30-day uptime) and
  the open alerts by severity in the Prometheus text format, so Prometheus or Grafana Cloud can scrape Watchbell with a
  `read:status` key. The labels are the same scrubbed names as `/api/v1/status`, never a URL; monitors that share an
  app, path and kind are one series with the worst reading. Console data is read at most once a minute per server,
  and a successful scrape isn't written to the API log. See [AI › Prometheus and Grafana](docs/ai.md#prometheus-and-grafana).

### Fixed

- **Reports:** a very long client name no longer pushes the time zone off page 1, and a long brand name is shortened
  in page 2's "Note from" heading instead of running off the page.
- **AI:** a provider that answers 408 (Request Timeout) is reported as a timeout and another provider is tried.

## 1.8.4

Small fixes from the review of 1.8.3, and one found while testing Branding.

### Fixed

- **Reports:** a long report title (up to 120 characters) and a long brand name are shortened with "…" in the page
  header instead of running into the month and the client line. One word longer than a line, such as a pasted link in
  the note, is split across lines instead of running off the page.
- **Branding:** the public address takes only the console's address (like `https://monitor.example.com`); one with a
  path, `?` or `#` is refused, because every link in alert and digest emails is built on it. An address saved earlier
  with a path is ignored, so links use the address Watchbell runs at.
- **AI:** a provider that answers too slowly (504, 524 or no answer in time) is now reported as a timeout, in the
  console and in the office rooms, instead of "unreachable (its endpoint or tunnel is down)".
- **Demo:** a status-page address that does not exist reads the database once instead of twice.

## 1.8.3

Small fixes from the reviews of 1.8.0 to 1.8.2.

### Fixed

- **Workspaces:** while one item in "Not sorted yet" moves, the other items and Open / Leave wait for it. Creating,
  renaming or deleting a workspace refreshes the pages you open next, so a deleted workspace no longer stays in Move
  to… until a reload. The workspace choice now sticks on a self-hosted console opened over plain http on your network, and is
  marked Secure behind an https proxy (it follows `SITE_URL`, like the sign-in cookie).
- **Domains:** a domain stays in its app's workspace when the app is moved while the collector is reading its domains.
- **Status page:** a page published on another server shows within seconds instead of up to a minute, and the
  Uptime page's Public tag no longer stops at 30 monitors when several status pages are published.
- **Reports:** under All workspaces, the editor lists every workspace's websites (it listed only the default
  workspace's). A long client name wraps on page 1 and is shortened in the page header instead of running off the page.
- **Branding:** a logo uploaded with 1.7.0 gets its version on the first visit, so browsers and the CDN keep it
  instead of asking again every few minutes; there is no need to upload it again.
- **Auto-actions:** Ask again answers at once (the Telegram message follows), says "on Telegram" only when Telegram is
  connected, and is recorded in Events with who asked. A pull request merged by hand is no longer labelled as an
  automatic action in Events.

## 1.8.2

A Next.js security update, and three gaps found while fixing it.

### Security

- Next.js 16.4.5 (from 16.4.2): fixes advisory GHSA-mfr8-8qww-v76h (moderate). Upgrade to clear the CVE tag on your
  own Watchbell.

### Fixed

- The security check after a new production deployment runs right after the deployment is seen. It used to come after
  the slower tasks of a collector run and could be put off run after run, so an app stayed marked vulnerable well
  after its fix went live.
- An update pull request that stopped on "needs a look" and was then merged or closed by hand now shows merged or
  closed (checked every 10 minutes for 14 days) instead of "needs a look" for good.

### Added

- **Ask again** on an expired proposal in Auto-actions › History, while its alert still fires: the proposal waits for
  you again for 2 hours, on the page and on Telegram. Handy when a proposal arrived at night and expired unanswered.

## 1.8.1

Fixes from the first days of Workspaces, and a lighter load on the database.

### Fixed

- **All workspaces** no longer fails to load on a cloud console once there are two or more workspaces (a date was
  sent to the database in a form only the built-in database accepts).
- Switching workspace no longer makes the browser fetch every page in the sidebar at once. Links now load ahead only
  when you point at them or reach them with the keyboard, so a switch is one request instead of dozens, and each
  page view asks the server for less.
- **All workspaces** reads each app's state the way Overview does: a client with a degraded app shows "1 app
  degraded" instead of "All up".
- **Connections › Schedulers** says cron-job.org is late only after the CollectorStale limit (Alerts › Rules), not
  after 3 minutes, and no longer claims it runs every minute.
- Pages that anyone can open without signing in (the sign-in page, the logo and the public status page) read the
  database at most once a minute per server, and an address with an unknown status page answers "not found" without
  reading it, so a flood of requests can't use up the database's connections.
- When the open-alert count can't be read, the bell shows "?" instead of looking clear, and reads that fall back to
  a safe value now leave a line in the server log.

### Added

- **Move to…** on each new, not-sorted item on All workspaces, and "Moving to <workspace>…" with a spinner while a
  move runs (also in the Move to workspace dialog).

## 1.8.0

Workspaces: one console for several clients, each looked at on its own.

### Workspaces

- A workspace is a group per client ("Kopi Senja", "Northwind", "Personal"): its apps, databases, domains, monitors,
  alerts, deployments, events, repositories, monthly reports and status page. After the upgrade everything is in
  **Personal** and the console looks as before. See [docs/pages.md](docs/pages.md#workspaces).
- The sidebar header switches workspace (a per-browser choice; nothing is written to the database). **All workspaces**
  lists each client with its worst state, so you see at a glance which one has a problem.
- **Move to workspace…** on Applications, Uptime, Domains, the database pages and Repositories moves things with all
  their history; a domain or a monitor moves its app. New apps, databases and domains land in the default workspace
  and are listed as "new, not sorted" until you move them or leave them there.
- One status page per workspace, each with its own address; reports belong to a workspace; a maintenance window can
  quiet one workspace.
- The bell still counts every workspace; the Alerts page shows the chosen one and says how many are open elsewhere.
  With several workspaces, alert notices and the daily digest start with the workspace's name.
- Everyone who can sign in sees every workspace with their usual role (workspaces group things; they don't hide
  them). Settings › Workspaces (owner) creates, renames, orders and deletes them; deleting moves everything to the
  default workspace.

## 1.7.1

Clearer monthly reports, and a calmer memory warning.

### Reports

- Page 1 explains each bad day per website ("23 Oct · Shop · could not be opened for 22 minutes in total", or "slow"),
  days that couldn't be opened first; the incidents themselves stay on page 2. A day with a slow spell is coloured as
  one, also when it ran past midnight.
- The report says which time zone its times are in, how often the websites are checked (their real interval), and from
  which day the month's uptime counts when the data starts later. The response chart has day labels and says when it
  shows only 5 of the websites.
- Updates are counted from the deployments Watchbell still keeps until the daily summary has caught up, so a fresh
  install or an upgrade never shows "0 updates" for a month that had some.
- A month whose automatic send failed gets **Send again** and **I sent it myself** (owner); either closes the
  ReportSendFailed alert.
- A refused download (too many, a month no longer kept, a PDF that couldn't be made) says why on the page.
- An incident still open at the month's end is cut at midnight in your time zone.

### Branding and the console

- The logo is served with its version in the address and cached by the CDN, so it costs no server time per page view.
- Supabase › Compute: Memory commitment over 100 % is a warning (normal on small instances). It is Critical only when
  swap reaches half the RAM or RAM is 95 % used, and the card says what helps.

## 1.7.0

For people who look after websites for clients: a monthly report to hand over, under your own name.

### Reports

- **Manage › Reports**: a two-page PDF per client and month, in Indonesian or English. Page 1 is the month as a calendar
  (all up, slow or a short outage, down), the bad days in plain words, and uptime, response and updates; page 2 has
  response per day, updates, alerts, your note and what the numbers mean. Websites appear under names you type, never an
  address, error text or provider. See [docs/pages.md](docs/pages.md#manage).
- Download any month the data still covers. Owners can have a report emailed on the 1st with the PDF attached (up to 5
  addresses, through the Email (SMTP) channel or Resend); a failed send is retried on the 2nd and 3rd, then the new alert
  **ReportSendFailed** tells you. Operators edit a report and send a test to themselves; viewers download.
- The daily job keeps a per-day count of deploys before old deployments are deleted, so a month's updates stay complete.
- The PDF is drawn without a browser (a fraction of a second of CPU), only when someone downloads or a report is sent.

### Branding

- **Settings › Branding** (owner): app name, a square PNG logo, an accent colour checked for contrast, the email sender
  name and the public address. They show on the sign-in page, the sidebar, the browser tab, reports, emails and the
  public status page, with a "Powered by Watchbell" line you can turn off.

## 1.6.1

- The sidebar names the Watchbell you run, under the collector status, linked to that version's notes here.
- A Watchbell deployed from source (the cloud edition on Vercel) knows its version too: it takes the newest heading of
  this file at build time, and its owner sees "Updated to Watchbell x.y.z" once after each new version. It never says
  a newer version is out, since it is built from the newest code.

## 1.6.0

Everything that was planned as 1.4 and 1.5 ships here too. Nothing new runs in the cloud edition on a schedule; the
self-hosted edition adds a daily OS scan of its own machine.

### Pull requests and CI

- **Pre-deploy check** on pull requests: a reusable GitHub Actions workflow an app repository calls on every pull
  request. It comments once (edited on each push) with the packages the pull request adds that have known advisories
  (OSV.dev), possible secrets in its commits (gitleaks), the Next.js version, and env names to set on Vercel before
  merging. Warning only: it never blocks a merge. See [docs/precheck.md](docs/precheck.md).
- **Pull requests** card on the app page: "Check open pull requests" reads each open pull request's pre-deploy check
  comment. Nothing is stored and nothing runs on a schedule.
- **CiFailing** alert rule: the latest GitHub Actions run on the default branch failed (read in the daily GitHub sync;
  needs Actions: Read on the read token). Resolves on the next passing run.

### Build and run

- **Build files** card on the app page: Generate writes a Dockerfile, .dockerignore, docker-compose.yml, a GitHub
  Actions CI workflow and a Kubernetes manifest from the app's settings (Next.js, Vite, Create React App or Node; env
  names only, never values). The owner can open them as a pull request; files the repository already has are never
  overwritten. Adding the CI workflow needs Workflows: Read and write on the PR-write token.
- **DevOps › Containers** (self-hosted only, off until `WATCHBELL_DOCKER=on`): the Docker containers on the machine,
  their logs tail (secrets masked) and one CPU and memory reading, with start, stop and restart for the owner. See
  [docs/containers.md](docs/containers.md).

### Hosting

- **Hosting › Deploy an app**: pick a language and see where it can run, free hosts first, each with its catch in one
  line and a checked date; pick a repository and open the host's own new-project page. A new Vercel project is
  watched once ticked under Sync; any other host through Uptime. Watchbell deploys nothing itself. See
  [docs/pages.md](docs/pages.md#hosting).

### Database

- Supabase **Compute** shows **Memory** (used, cache + buffers and swap against total RAM, 24 hourly stacks) and
  **Memory commitment** with a Warning from 85 %, as Supabase's Observability › Database does. Needs no new key.
  See [docs/pages.md](docs/pages.md#database).
- **Compute** no longer says "not updating" or shows CPU "–" between two scrapes of the cloud collector (every 30
  minutes).

### Security

- **DevOps › Security › OS vulnerabilities** (self-hosted, Ubuntu for now): the kernel and a pending reboot, security
  updates waiting with the CVEs they fix (CVSS score, Ubuntu priority, links to Ubuntu, the USN and NVD) and a command
  to copy, other updates, and OSV.dev's no-fix-yet counts. Read-only; the daily job scans and the owner can Scan now.
  New alert **OsSecurityUpdate**. See [docs/os-vulnerabilities.md](docs/os-vulnerabilities.md).
- The Next.js **Security** card shows each advisory's CVSS score, and the CVE links to NVD.

### Menu

- Sub-headings in Hosting (Apps, Network, Watch), Database (Providers, Tools) and DevOps (Code, Servers, Security).
- A self-hosted console always has DevOps, since Containers and OS vulnerabilities need no GitHub.

## 1.3.1

### Fixes

- **Environment** card: without GitHub connected it now says so ("GitHub isn't connected, or its token can't be
  read") instead of a bare "couldn't be read".
- **Explain with AI**: a second press on the same build while the first is still answering (or after reopening the
  drawer) is refused, so the AI quota isn't spent twice.
- **What changed** waits up to 10 seconds for GitHub's compare instead of 5, so a long comparison doesn't fail.

## 1.3.0

Three developer tools. Each one runs only when you ask for it: nothing new runs on a schedule, and nothing new is
stored.

### Applications

- **Environment** card on an app's page (operators and owners): Check now compares the names of the Vercel project's
  environment variables with `.env.example` in the linked repository and lists what is missing from Production, set
  for Preview only, sent to the browser under a secret-looking `NEXT_PUBLIC_` name, or missing from `.env.example`.
  Values are never read.

### Deployments

- **What changed** in the row menu of a ready production deployment: the commits since the previous production
  deployment, from GitHub's compare (the newest 50), with pull request numbers linked.
- **Explain with AI** in the build-logs drawer of a failed build (owner only, needs a provider under AI Gateway): the
  end of the log, with secrets cut out, is sent once and comes back as what broke, the likely fix and the file. It
  counts against the AI quota.

## 1.2.6

### Collector

- Hosted on a free plan with a slower outside schedule (Vercel Hobby has 4 hours of Active CPU a month; a collector
  started every minute used 10-15 minutes a day): the "Checks stopped" rule's limit now drives everything that judges
  the collector. The watchdog only runs a collection itself past that limit, and the sidebar and Overview stay green
  between two normal runs (with the rule at 40 minutes: green up to 32, late up to 40, then stopped). The default
  5 minutes behaves as before.
- `POST /api/collect` answers a call that comes sooner than `WATCHBELL_COLLECT_MIN_GAP_MIN` (default 10 minutes) after
  the last run at once, without running, so a schedule set back to every minute by mistake can't use up the CPU.
  Refresh now and the built-in scheduler are not limited.
- On Vercel each run adds the CPU it used to the day's total, and the first time a day passes 4 minutes the Activity
  page gets a "Collector CPU high today" warning. The collector's step lines in the function log show the CPU too.

## 1.2.5

### Demo mode

- Signing in to a demo hosted on Vercel works again. The built app now loads PGlite from `node_modules` (bundled, it
  couldn't find its own `.wasm` file), and the self-host migrations ship with the build.
- A new visitor's console opens about twice as fast: sign-in goes straight to the Overview instead of building the
  visitor's database a second time on another function, a demo build ships the migrated empty database
  (`demo-snapshot/`, made by `npm run build` in demo mode only), and the made-up data is written without per-row
  foreign-key checks.

## 1.2.4

### Notifications

- Indonesian alert messages say "karena" instead of "gara-gara" and "Yang perlu kamu lakukan" instead of "Langkah"
  (UI audit N3): calmer words for a message that can wake someone up.
- Email (SMTP) messages are plain text: no Discord bold or italic marks, and the Alerts link once.
- Your own wording, like Grafana's annotations: Alerts › Rules › Edit › Message words a rule's notification yourself,
  per language, from fields like `{target}`, `{detail}` and `{step}`, with a preview. A rule you never changed keeps
  Watchbell's wording, later fixes included.
- Email (SMTP) goes to up to 10 addresses at once.
- Rules › Edit › Send test sends the rule's message, as it is in the box, to the ticked channels before you save.

### Console

- The Manage menu is split into Alerting, Setup and AI & API, so its nine pages are easier to scan.

## 1.2.3

### Security fixes

- `npm audit` reports nothing, development tools included: the esbuild inside drizzle-kit's loader (GHSA-67mh-4wv8-2f99,
  moderate, development server only) is held at 0.25 by an override. Migrations generate as before.

### Console

- A navy and yellow theme that matches the bell mark. Light: navy buttons and charts, the active menu item on a soft
  yellow. Dark: yellow buttons with navy text, yellow charts. Warnings are orange now, so they never read as the
  brand's yellow; down stays red and up green. Every text colour keeps at least 4.5:1 contrast. The public status page
  and the email digest follow.
- A refresh picker in the top bar: click "Updated 12s ago" to choose **Auto** (the default: right after each collector
  run instead of on a fixed 60 s clock), every 1, 5, 15 or 30 minutes, or **Off**. The choice is kept per browser; a
  hidden tab still waits and catches up on return. See [Pages](docs/pages.md).
- Provider status names what an incident affects and colours only what Watchbell watches. A Firebase incident on Test
  Lab (or anything but Firestore, Authentication and Hosting), or a Supabase incident on the dashboard or Management
  API, is grey information and raises no alert; before, it turned the provider yellow. An incident not updated for over
  a day says "no update for N days, may be stale", and the incident line no longer repeats the status text.
  See [Pages › Home](docs/pages.md#home).
- The app page's 5xx chart is grey when there were none, not a red line at zero. An empty Logs list under **Error**
  says what Error holds: the server failing (a 5xx or a crash), not a wrong password or a missing page, and that a
  sign-in the browser sends straight to Supabase or Firebase never reaches these logs.
- Plainer words where something fails: "Watchbell didn't answer. Check that it's still running, then try again." when a
  request doesn't come back, "That didn't go through, and Watchbell couldn't tell why…" when the server stops it, and
  "This page didn't load" on the error screen. A mistyped address shows "Nothing rings here" with a way back instead
  of a bare 404. Setup says where the setup code is (the screen where you started Watchbell, and its log; valid 24
  hours). Smaller touches: "Add your authenticator", "No services on this page yet", dialogs fade without the blur,
  and page headers drop crumbs that only repeat the title.
- The Dependencies card counts production and development tools apart: **In production** (what ships) and, when there
  are any, **Development tools** with "Local development only, no production impact. Not alerted." Before, a
  migration tool's advisory made the card read like an open production problem. The Dev officer's notes say the same.
  See [Pages › Hosting](docs/pages.md#hosting).
- Connections › GitHub says when the last sync was refused some reads, for example "Actions can't be read on 12
  repositories (last read 15 Oct): give the token Actions: Read.", and the account reads **Connected, some reads
  refused**. Before, the daily sync only noted it in its own result, so a token that lost a permission went unnoticed.

- Self-hosted, the owner sees **Watchbell X is available (this is Y)** at the top of the console when npm has a newer
  version, with how to update and a link to its changes, and once after an update **Updated to Watchbell X** with
  What's new and Got it. The check runs with the 12-hourly Node.js read (one GET to registry.npmjs.org);
  `WATCHBELL_NO_UPDATE_CHECK=1` turns it off. See [Install](docs/install.md#quick-install-with-npm).

- Alerts read by plain names first: **Site down**, **Slow responses**, **Deploy failed**, **Database paused**, **Token
  expiring** and so on, with the rule key (MonitorDown…) small after it for searching. Three conditions read as
  sentences: "A production deploy fails", "Supabase pauses the project", "Slowest 5% of checks over 1,500 ms for 10
  min".
- Overview starts with one sentence that answers "is everything OK?": "All 5 apps are up. Nothing needs you.", or
  "4 of 5 apps are up, 1 down. 2 things need you; they are below."
- The provider strip on Overview shows only providers you watch something in, plus the collector, instead of grey
  "No projects watched yet" cells; Connections lists the rest.
- Long page subtitles are one sentence now (Supabase, Sections, DNS records, Provider status), with the details under
  **How this works**, and Watchbell speaks as "Watchbell" and to you as "you" (no more "the console", "our" or "the
  owner" in those texts).

### Notifications

- A **Webhook** channel: Watchbell POSTs each alert message as JSON (the text plus every alert as data) to an https
  address on a public host, for n8n, Zapier, Make or your own server, signed with HMAC-SHA256 when you set a secret.
  Turn it on per rule like Discord. Databases are named db-a, db-b and emails never appear. Needs migration 0058 in the
  cloud edition (self-hosted applies it on start). See [Notifications](docs/notifications.md#webhook).
- An **Email (SMTP)** channel: each alert message by email through your own mail server (Office 365, Zimbra, any
  SMTP with TLS), without a mail library. Port 587/2525 with STARTTLS or 465 with TLS; the password is sent only
  inside TLS and the certificate is checked; the server must be public. Same migration 0058. See
  [Notifications](docs/notifications.md#email-smtp).

### Auto-actions

- An update pull request whose Vercel preview was canceled (an Ignored Build Step that skips previews does this) stops
  with "the update wasn't smoke-tested; check it and merge by hand" instead of "Vercel preview failed". It was never
  merged without a smoke-tested preview, and still isn't.

## 1.2.2

### Security fixes

- Watchbell checks the Node.js it runs on itself: Vercel's function runtime in the cloud edition, the machine's
  Node.js when self-hosted. Settings › Collector has a **Watchbell runtime** line, for example "Node 24.12.0: security
  fix available (24.22.1)", from nodejs.org's release list and endoflife.date's Node.js dates, read every 12 hours; a
  line past end of life says so, and it says unknown, never ok, without a successful recent read. Self-hosted,
  `watchbell start` and `watchbell status` print a one-line warning for a vulnerable or end-of-life Node.js, and
  `status` also checks the Node.js an installed service runs. The lists are fetched with gzip, never Brotli.
  `WATCHBELL_NO_UPDATE_CHECK=1` turns off both the server's reads and the commands' check. See
  [Pages › Manage](docs/pages.md#manage).
- Update pull requests follow what production is really built from. Before, a pull request could go to a stale
  production branch while production had been deployed from another branch or the Vercel CLI, and merging it deployed
  that stale branch over what was live. Watchbell now reads the live production deployment's source every few minutes
  and shows it on the app page as **Production built from**. When production was built from a Git branch the repository
  has, the dependency scan reads that branch and the update pull request targets it. When it was deployed from the CLI,
  built from a branch the repository doesn't have, or not confirmed in the last 30 minutes, the proposal still appears
  with the consequence first ("Production was deployed from the CLI, not built from main. Merging this PR would deploy
  main to production and replace what is live."). It never opens by itself and is never merged automatically: the
  merge watcher stops with "needs a look" and the reason (never "ready to merge", also with auto-rollback off), and an
  approved pull request opens as a draft with that warning on top. Just before an automatic merge or a "ready to merge"
  the watcher also reads the live production deployment from Vercel once and applies the same rules (a redeploy or
  promote of a CLI deployment counts as a CLI deploy). A pull request isn't opened while
  the last dependency scan read another branch than its base; scan again first. Apps deployed to production from CI
  with the Vercel CLI keep their update pull requests for your approval. See
  [Auto-actions](docs/auto-actions.md#automatic-security-fixes).
- zod 4.6.7 (fixes GHSA-mrhx-c7xc-m3w5: memory exhaustion while validating oversized collections). `npm audit
  --omit=dev` reports nothing. Four moderate advisories remain in development tools only (esbuild inside drizzle-kit,
  used to generate migrations); they aren't part of the installed package.

### Auto-actions

- A rollback is proposed for a down or slow app only when the problem started after its live deployment went live and
  within the auto-rollback window. Earlier HighLatency episodes on the same check, each ending less than a day before
  the next, count as the same problem, so days of HighLatency no longer get a rollback; for MonitorDown only an outage
  still going when the deployment went live (or ended up to 15 minutes before) counts. **Check again now** then says
  what it likely is ("Slow since …, not tied to a deploy …: check the app."). A site that stays down outside the window
  gets a redeploy proposal only, and none when it was down before the live deployment went live. See
  [Auto-actions](docs/auto-actions.md#which-alerts-propose-what).
- A rollback never goes back to a deployment known to have Next.js advisories from the Security card's history
  (MonitorDown, HighLatency, DeploymentFailed and LogErrorSpike); a failed check counts with the version it last read,
  and an app that isn't a Next.js site counts as fine. When it can't be told, the rollback still waits for your approval
  with "Previous deployment's Next.js version is unknown" first in its reason, and auto-rollback skips it. A `next`
  update pull request merged by Automatic security fixes therefore has no rollback: the preview test is its only check.

### AI

- When an AI provider can't be reached (its endpoint or tunnel is down, a timeout, or a 502, 503, 504, 52x or 530), is
  rate limited, fails with another server error or sends an unreadable answer, every background and owner-triggered AI
  call now tries the next enabled provider once, except a model you picked by name (Playground, or a model chosen in
  Ask). That includes calls that start from a preferred model, such as the advisor notes' own model. A call with a time
  limit stays inside it: the first provider gets two thirds of it (for limits of 9 seconds or more), so one that hangs
  leaves time for the second. The error names the provider in plain words, for example
  `AI provider "my-router" is unreachable (its endpoint or tunnel is down).`, and says whether another provider was
  tried or where to add one; a refused key says so and is never retried. See [AI](docs/ai.md#what-uses-ai).

### Notifications

- Fewer and clearer Telegram messages. A proposal or an automatic action for an alert is a reply to the message that
  opened the alert, so one incident reads as one thread; an automatic **Check again now** that ran sends nothing (the
  alert's own messages say whether it is still down or resolved); Telegram names apps, databases and hosts by their real
  names instead of app-a or db-a; and an update pull request's result no longer asks you to run `npm install` when the
  lockfile workflow (the GitHub Actions repository set in Settings) took the update. See
  [Notifications](docs/notifications.md#what-gets-sent).

### Console

- The Overview Health card reads in plain words. **Sites reachable**, **Response time**, **Server errors** and **New
  versions** replace "Avg uptime", "p95 response", "5xx responses" and "Deployments", each with a one-line explanation
  and its technical name (uptime, p95, HTTP 5xx, production deployments) on hover. Counts say "in 24 h", and the
  data-source badges say **Checked by Watchbell** or **From Vercel**. The Neon cell reads "is asleep" and "compute
  hours used this month". See [Pages › Overview](docs/pages.md).

### CLI

- `watchbell` in a terminal shows a short start screen (the version, the address, the setup code until the owner
  account exists, and for a network address a two-line warning) and a menu: **Open in browser**, **Keep running in the
  background**, **Show live log**, **Stop and exit**. Use ↑/↓ and Enter or a first letter. **Keep running in the
  background** leaves Watchbell running after the terminal closes; `watchbell stop` and `watchbell status` work as
  before. **Stop and exit** and Ctrl+C stop it cleanly. See [Install](docs/install.md#quick-install-with-npm).
- The server's own messages (the Next.js banner, the collector's progress lines) go to
  `~/.watchbell/logs/watchbell.log` instead of the terminal, at most two files of about 5 MB. An error still shows as
  one line with the log's path. `watchbell start --verbose` prints everything in the terminal as before. Without a
  terminal (piped output, CI) there is no menu and no colour, and `watchbell run`, which the services use, prints as
  before, so journald, launchd and the Scheduled Task keep their logs.
- `watchbell update` installs into the folder the running copy was installed in (`npm install -g --prefix ...`). Before,
  a second Node.js on the PATH (nvm next to a copy in `~/.local`) could take the update while the old version kept
  running. When the running copy still holds the old version afterwards, it says so and what to check.
- An unknown option, such as `--no-openen`, stops with `Unknown option --no-openen (see watchbell --help)` and exit
  code 2. `--timeout=<seconds>` works like `--timeout <seconds>`.
- `watchbell status` shows the port Watchbell really listens on (started with `--port 3261`, it said 3100 before), and
  `watchbell stop` asks that port too.
- A self-hosted start no longer warns "SITE_URL points at localhost": on your own machine that is the normal setup.

### Fixes

- Last deploy (Overview, Applications, the app page) is the deployment production serves. After a promote or roll back
  to an older deployment it showed the newest one instead; a newer production build that is still building or failed
  is still shown. Each change of the serving deployment (a deploy, a promote or a roll back) runs the after-deploy Next.js check
  once.
  See [Pages › Deployments](docs/pages.md#hosting).

## 1.2.1

### Uptime

- A domain move is no longer an outage. Sync and a 6-hourly read store each app's domains and the one production is
  served on (the domain the others redirect to, else a custom domain, else a production alias). A check still on a
  domain the app no longer has reads "Domain changed: old → new" on Uptime and the app page, with an **Update monitor**
  button that keeps the path; the alert is the new warning MonitorDomainMoved instead of MonitorDown, and Watchbell
  never proposes a redeploy or roll back for it. Its proposal, Update monitor, is safe and can auto-run. A domain still
  listed on the project (also one waiting for verification) or on another watched project counts as attached, and a
  domain counts as moved only when the project listed it before or Vercel answers `DEPLOYMENT_NOT_FOUND` for it, so a
  check on another server is never hidden. See
  [Pages › Uptime](docs/pages.md#hosting).
- The app's Domain and the Next.js check use that production domain instead of the first monitor's address.

### Security fixes

- The Security card's Next.js check now raises an alert, FrameworkVulnerable (critical when an advisory is critical),
  and Watchbell proposes the update pull request for an app with a linked repository: `next`, and `eslint-config-next`
  when listed, to the smallest fixed version in the same major. It waits for your approval like the other update pull
  requests, or opens by itself with Automatic security fixes. See [Auto-actions](docs/auto-actions.md#which-alerts-propose-what).
- Monorepos: the dependency scan and the update pull request use the Vercel project's Root Directory (for example
  `apps/web/package.json` and its lockfile, or the repository root's lockfile when the root is a workspace that
  includes the folder), and the Dependencies card shows the file it scanned. Two apps of one repository each get their
  own pull request, and a Root Directory Watchbell can't use is named instead of scanning the root silently.
- You are asked once for `next`: the dependency scan's proposal and the Next.js proposal never both update it, and an
  update pull request that raises `next` raises `eslint-config-next` with it.
- Moderate is treated like High: a moderate advisory on a direct production dependency raises VulnerableDependency at
  warning, and Automatic security fixes has a Moderate switch next to Critical and High, on by default (a setting saved
  before follows its High switch). A moderate fix for a devDependency waits for your approval; low and unknown
  advisories stay on the app page only.
- The Next.js check and the dependency scan run every 6 hours (a new collector task, listed in Settings › Collector; a
  run that doesn't fit one minute carries on in the next minutes until every app and repository was checked) and right
  after each new production deployment of a watched app, once per deployment; the daily job still runs them too. They
  pause with their section: no GitHub reads while DevOps is off, no Next.js check while Hosting is off.
- The dependency scan reads the branch Vercel deploys to production when the repository has it, otherwise the default
  branch, and the update pull request targets that branch and is merged into it, so a fix reaches production when the
  default branch isn't the live one. A pull request whose base is changed on GitHub is stopped, not merged. See
  [Auto-actions](docs/auto-actions.md#automatic-security-fixes).

### Security hardening

- Automatic security fixes merge only what Watchbell wrote: the bumped `package.json` and its lockfile (required when
  the scan found one), where `package.json` may differ from the base branch only in the updated packages' version
  numbers, and every new or changed `package-lock.json` package must be a `sha512` tarball from the base lockfile's
  registry (no links, git, file or http sources, the same `lockfileVersion`, 2 or 3, and at most 25 MB), from the
  PR-write token's own commits or the lockfile workflow's. Any other file, change or commit on the branch stops the pull
  request with "needs a look" instead of merging it; so does a `pnpm`, `yarn` or `bun` lockfile change, which can't be
  checked.
- `/api/ping`, the API and the sign-in page are limited per address in memory before the database is touched, and an
  unknown heartbeat token is remembered for a minute. On Vercel you can add a Firewall rate-limit rule as well
  ([Configuration](docs/configuration.md#cloud-only-settings)).
- Self-host sign-in: wrong passwords and wrong authenticator codes back off step by step (30 seconds doubling up to an
  hour) per email and address instead of hard 15-minute windows, so someone at another address can't lock you out, and
  ten failures for one account in a day send a Telegram notice. Behind a reverse proxy, many addresses together are
  still limited per account, except addresses that signed in to it (or used a session) in the last 90 days. Set `WATCHBELL_TRUSTED_PROXY_HOPS` behind
  a reverse proxy ([Configuration](docs/configuration.md#behind-a-reverse-proxy)). `reset-login` clears every
  account's sign-in wait.
- The SQL console refuses unicode escapes (`U&'…'`, `U&"…"`) and a quoted `"analyze"`, and the read-only check on save
  also refuses roles that can read server files or signal other sessions.
- Responses no longer send `X-Powered-By`, and add `Permissions-Policy` (no camera, microphone, location, payment or
  USB) and `Cross-Origin-Opener-Policy: same-origin`. Every console page sends a Content-Security-Policy with a fresh nonce per request, so a
  script injected into a page can't run. Cloud: the Supabase session cookies are HttpOnly.
- `/auth/not-member` ends only the current session, so a crafted link can't sign you out everywhere.

### Fixes and polish

- Deployments: **View build logs** works. It opens the newest build's log from Vercel in a side drawer (last 2,000
  lines, read when opened, never stored), highlights error lines and jumps to the first one. Operators and owners only:
  a button on building and failed deployments, a row-menu item on ready ones. The demo shows a sample log.
- The Dependencies card says **Not scanned** and why (no linked repository, DevOps off, no lockfile or package.json,
  or the scan failed) instead of "None known" whenever no successful scan covers the app.
- Applications list: the row menu's Redeploy (same confirm as the app page) and View logs (the app's Logs tab) work.
- Supabase: **Check services** in the row menu reads the project's service health now. Firebase: **Run health check**
  does the 5-minute Firestore read now and updates the Health column.
- No more "Arrives in stage N": the placeholder page for unknown addresses is a normal 404, and the private Welcome
  alerts step links to Alerts.
- Labels that said "needs test" or "not read yet" for things Watchbell never reads now say what is true: the commit
  message on Deployments is read from Vercel; Firestore reads, writes and deletes need the Blaze plan (the stored size isn't read); Vercel's monthly
  usage and the Web Analytics event count on Free tier budget are "not read".
- A turned-off section's alerts are left out of the API too, like the bell and the Alerts page. The section switch
  follows a change made elsewhere after the page refreshes, and the bell's count no longer waits for the section read.
- Status page: one line at the top says whether everything is running, or which service is down, degraded, in
  planned maintenance or without recent data. The README badge is no longer shown to visitors (it is in Settings ›
  Status page), and an unknown or unpublished address shows a plain "No status page here" instead of the framework's
  404.
- Faint grey text (crumbs, footnotes, secondary table text) is darker in both themes and now meets WCAG AA contrast.
- Wording that was wrong or led nowhere: self-host Uptime names the built-in scheduler instead of cron-job.org and
  QStash; Welcome points to Connections instead of a Home link that didn't exist; the self-host sign-in page tells the
  owner how to reset their own login (`watchbell reset-login`, or `npm run reset-login` from an installer).
- Site: the hero says "Two taps", matching the night it describes.
- The in-app and site "WB" monogram is now the ringing-bell mark, the same as the favicon (sidebar, sign-in pages, status page, site header).
- Docs: backup and restore steps for the npm package (`~/.watchbell`, `watchbell stop`), the log-based auto-action
  proposals (LogErrorSpike, LogErrors, LogDbErrors), and the Firebase and Free tier budget wording.

## 1.2.0

### Sections

- The menu is grouped into sections: Home, Hosting, Database, DevOps and Manage. Hosting is there from the start;
  Database and DevOps appear by themselves when you connect a provider of theirs (or already have data there). Every
  page keeps its address.
- Manage › Sections turns Hosting, Database or DevOps off: the section leaves the menu and its sync, alerts,
  notifications and new auto-action proposals pause. Nothing is deleted, and turning it back on picks up where it left
  off. Keep active and Auto-restore keep running while Database is off, so a kept Supabase project is never paused
  because of the switch.

### Connections

- Connections is a grid of providers grouped by section, with a drawer per provider: its accounts, "Create one" (the
  provider's token page), "It needs" (the smallest permissions) and Test connection, which checks a token without
  saving it.

### Security

- Next.js 16.4.2 (fixes GHSA-2464-fhr4-w9xw, GHSA-673q-mjm6-r5xr and GHSA-p3m5-59mp-jv5r). Update with
  `watchbell update` (or `npm install -g watchbell@latest` from 1.0).

## 1.1.0

### Time zone

- Times, schedules and messages follow `WATCHBELL_TIMEZONE` (an IANA name such as `Europe/Berlin`). New installs
  write your computer's zone; an existing `.env` without it keeps Western Indonesian Time (WIB), so nothing changes
  for you after the update. The daily job (03:00), the email digest (07:00) and weekly maintenance windows use local
  wall-clock time and stay correct across daylight-saving changes. An invalid name falls back to WIB with a warning.
  See [Time zone](docs/configuration.md#time-zone).

### npm package

- `watchbell` tells you when a newer version is on npm (at most once a day, a plain request to the npm registry;
  turn it off with `WATCHBELL_NO_UPDATE_CHECK=1` in `~/.watchbell/.env` or the environment).
- `watchbell update` installs the latest version with the npm next to your Node.js, stopping and restarting the
  service if you installed one. 1.0 has no `watchbell update`, so update from 1.0.x once by hand: `watchbell stop`
  (or stop the service), then `npm install -g watchbell@latest`.
- `watchbell --host <address> --port <port>` for one run. A host other than this machine prints the addresses on
  your network and a warning. [Open it from another computer](docs/install.md#open-it-from-another-computer) explains the SSH tunnel and `--host`.
- With `HOST` (or `--host`) set to one address of this machine, not `0.0.0.0`, and `SITE_URL` left at its default,
  links in alerts now use `http://<that address>:<port>` instead of localhost, so they open from other computers.
- `watchbell service install` on macOS now installs a launchd agent (it printed instructions before).
- `watchbell status` warns when the installed service points at a Node.js that no longer exists.

### Other

- LICENSE and the READMEs now name the copyright holder.

## 1.0.0

The first public release.

### Name

- The product is called Watchbell (it was Watchpost during early testing). Settings are `WATCHBELL_*`; the old
  `WATCHPOST_*` names are still read, so an existing `app/.env` needs no change. The auto-start is the systemd user
  service `watchbell.service` or the Scheduled Task `Watchbell`; the installers offer to replace the old
  `watchpost.service` / `Watchpost` task of the same folder.

### Install and run

- One-command installers: `install.sh` for Linux and `install.bat` / `install.ps1` for Windows, with an optional
  auto-start (a systemd user service, or a per-user Scheduled Task), safe re-runs and `--upgrade`. Matching
  uninstallers that keep your data. Manual steps for macOS.
- Self-host mode: a local PGlite database in `app/data`, a built-in scheduler (collector every minute, daily job at
  03:00 WIB), no cloud account needed.
- Local accounts: a first-run setup page protected by a one-time code, owner, operator and viewer roles, an
  authenticator app (TOTP) for owners and operators, and `npm run reset-login` for lost access.

### Monitoring

- Vercel apps: deployments, request logs, stored errors, analytics, redeploy, roll back and promote.
- Uptime checks every minute, heartbeats for your own jobs, maintenance windows, and a public status page with badges.
- Databases: Supabase (with keep-active and auto-restore), Neon, Firebase, Turso, Upstash Redis and Cloudflare D1.
- Domains and Cloudflare DNS records, with registration expiry (RDAP) and certificate checks.
- GitHub repositories, Actions status and dependency advisories.
- Topology map, events and audit log, provider status feeds, a catalog of free databases, and create requests that
  need an owner's approval.

### Alerts and actions

- Alert rules with Telegram, Discord and a daily email digest, in English or Bahasa Indonesia per channel.
- Auto-actions: fixes proposed for firing alerts, approved on the console or with Telegram buttons (polling, so it
  works on a laptop without a public address), opt-in auto-run for safe actions, auto-rollback after a bad deploy, and
  automatic security update pull requests.

### Tools

- AI gateway with your own provider keys (Google Gemini, Cloudflare Workers AI, or any OpenAI-compatible server),
  console API keys, an MCP server for AI agents, and an API explorer.
- Read-only SQL console for Supabase and Neon, and a Firestore query builder.
- Monthly summaries saved to your own Google Drive.
