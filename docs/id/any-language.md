# Bahasa apa pun, host apa pun

English: [../any-language.md](../any-language.md)

Mulai 1.9, Watchbell juga memantau aplikasi yang bukan project Vercel: aplikasi PHP, Go, Python, Java, Rust, atau Node
di VPS, Render, Fly.io, shared hosting, atau host lain. Anda menambahkan aplikasinya lewat alamatnya. Kalau repository
GitHub-nya ditautkan, Watchbell juga men-scan dependency-nya, menampilkan deploy-nya dari GitHub Actions, dan bisa
memulai deploy. Watchbell sendiri tidak mem-build dan tidak meng-host apa pun: deploy berjalan di GitHub Actions milik
Anda.

- [Menambahkan aplikasi lewat alamatnya](#menambahkan-aplikasi-lewat-alamatnya)
- [Dependency advisory untuk bahasa lain](#dependency-advisory-untuk-bahasa-lain)
- [Halaman Dependencies](#halaman-dependencies)
- [Riwayat deploy dari GitHub Actions](#riwayat-deploy-dari-github-actions)
- [Deploy an app](#deploy-an-app)
- [Tag NEW dan UPDATED di menu](#tag-new-dan-updated-di-menu)

## Menambahkan aplikasi lewat alamatnya

Buka **Hosting › Add an app** (di menu, di bawah Apps; untuk operator dan owner). Dari tiga kartu di atas, **Add by
address** adalah formnya. **Vercel** menjelaskan bahwa project Vercel tetap datang dari sync di Connections, dan
**Render, Fly, Cloudflare, a VPS agent** abu-abu dan bertuliskan **Coming later**: membaca API milik host itu sendiri
adalah langkah berikutnya.

- **Name**: paling banyak 60 karakter.
- **Address**: alamat `https://` publik, misalnya `https://my-app.example.com`. Yang disimpan hanya origin-nya: host
  dalam huruf kecil, tanpa path, query, atau `#`. Jadi `https://My-App.example.com/login` adalah aplikasi yang sama
  dengan `https://my-app.example.com`, dan aplikasi kedua dengan alamat itu ditolak ("Already watched as my-app.").
  Seperti monitor, `http://`, port selain 443, dan alamat privat atau lokal ditolak.
- **GitHub repository** (opsional): salah satu repository yang sudah dibaca Watchbell (DevOps › Repositories), jadi
  perlu [token GitHub read-only](providers.md#github-read-only). Tanpa repository, monitor dan heartbeat tetap jalan,
  tetapi tidak ada pengecekan dependency dan riwayat deploy.
- **Folder in the repository** (opsional): seperti Root Directory di Vercel, misalnya `apps/api`. Kosong berarti root
  repository. Watchbell men-scan satu folder per repository: kalau aplikasi lain sudah memakai repository itu dengan
  folder lain, form menolak dan menyebutkannya ("acme/shop is scanned in apps/web for shop").
- **Runs on**: nama host dari Deploy an app, dengan **VPS (own server)** paling atas dan **Something else** paling
  bawah. Ini hanya label; Watchbell tidak terhubung ke host-nya.

**Add and check now** menambahkan aplikasi ke workspace yang sedang Anda lihat, dengan monitor di `/`, lalu
menjalankan pengecekan pertama dalam lima langkah:

1. **Reach the address**: monitor `/` dicek sekali.
2. **First status picture**: diminta di console yang mengambil status picture; kalau tidak, langkah ini menulis
   "Status pictures aren't set up on this console."
3. **Read the repository**: bahasa yang ditemukan Watchbell, atau "No repository".
4. **Scan the dependencies**: jumlah package dan kerentanan yang diketahui, atau "Skipped: no repository".
5. **Add the health monitor**: path health yang biasa untuk bahasa itu (lihat [Bahasa aplikasi](#bahasa-aplikasi)),
   ditambahkan sebagai monitor kedua hanya kalau menjawab 200.

Langkah yang gagal tidak menghentikan langkah berikutnya. Alamat yang tidak menjawab tetap ditambahkan: monitornya ada
untuk memberi tahu Anda. Kedua monitor dihitung dalam batas 20 monitor; kalau batas itu tercapai, penambahan ditolak.

### Yang dipantau tanpa token provider

Semua yang dicek Watchbell sendiri berlaku untuk aplikasi yang ditambahkan lewat alamat, sama seperti aplikasi Vercel:
monitor HTTP setiap menit, heartbeat, alert, uptime dan response time, maintenance window, workspace, dan status page.
**Uptime › Add monitor** menawarkannya seperti aplikasi lain. Daftar Applications menandainya **added by URL** beserta
bahasanya, dan halaman aplikasi menampilkan bahasa, chip itu, dan host-nya di samping namanya.

Repository yang ditautkan menambahkan [dependency advisory](#dependency-advisory-untuk-bahasa-lain) dan
[riwayat deploy](#riwayat-deploy-dari-github-actions).

Yang butuh API milik host menunggu host sync, langkah berikutnya: kartu Environment dan tab Logs menyebutkannya. Tidak
ada redeploy, roll back, atau promote, dan tidak ada page view.

### Bahasa aplikasi

Watchbell membaca daftar file di root repository (atau di folder-nya) sekali dan membaca isi paling banyak satu file.
Baris pertama yang cocok yang dipakai, jadi aplikasi Laravel dengan `package.json` untuk Vite tetap PHP.

| File | Bahasa | Path health yang dicoba |
|---|---|---|
| `composer.json` (Laravel kalau me-require `laravel/framework`) | PHP | `/up` untuk Laravel, selain itu tidak ada |
| `go.mod` | Go | `/healthz` |
| `Cargo.toml` | Rust | `/health` |
| `pyproject.toml`, `requirements.txt`, atau `Pipfile` (FastAPI atau Django kalau lockfile-nya menyebutnya) | Python | `/healthz` |
| `pom.xml`, `build.gradle`, atau `build.gradle.kts` (Spring kalau menyebut `spring-boot`) | Java | `/actuator/health` untuk Spring, selain itu tidak ada |
| `package.json` | Node | tidak ada |

Kalau tidak ada satu pun, barisnya menulis "No known manifest found". Bahasa hanya menjadi label aplikasi dan memilih
path health; scan dependency tetap membaca file dari setiap package manager yang ditemukannya.

### Akun bawaan

Aplikasi yang ditambahkan lewat alamat masuk ke satu akun bawaan, **Added by address**, yang dibuat saat Anda menambahkan
aplikasi pertama. Akun ini tidak menyimpan token, tidak tampil di Connections, dan tidak pernah di-sync atau dites.
Akun ini juga tidak bisa dihapus di sana, karena itu akan menghapus semua aplikasi yang ditambahkan lewat alamat. Sync
Vercel tidak pernah menyentuh aplikasi ini.

### Edit atau hapus

Tab Details di halaman aplikasi punya kotak **Added by address**: nama, alamat, runs on, bahasa, repository, folder,
dan deploy workflow.

- **Edit** (operator dan owner) mengikuti aturan yang sama dengan Add. Alamat baru memindahkan monitor aplikasi
  bersamanya, dengan path yang sama. Repository atau folder baru membaca bahasanya lagi; tanpa repository, bahasanya
  dikosongkan. Deploy workflow juga bisa diatur di sini (lihat [Workflow mana yang dipakai](#workflow-mana-yang-dipakai)).
- **Remove** (hanya owner, setelah konfirmasi) menghapus aplikasi dari Watchbell beserta monitor dan riwayatnya, run
  deploy-nya, dan tautan repository-nya. Events tetap menyimpan catatannya. Aplikasinya sendiri, host-nya, dan
  repository-nya tidak disentuh.

## Dependency advisory untuk bahasa lain

Kalau repository ditautkan, kartu Dependencies aplikasi membaca file dependency di folder yang di-scan dan menanyakan
advisory tiap package ke OSV.dev, sama seperti untuk npm: di scan setiap 6 jam, saat **Scan now**, dan di pengecekan
pertama. Repository dengan file dari beberapa package manager di-scan untuk masing-masing. Aplikasi Laravel dengan
front end Vite dibaca `composer.lock` dan `package-lock.json`-nya sekaligus, dan keduanya tampil di satu kartu.

### File yang dibaca

Satu file per package manager: yang pertama dari daftar ini yang ada di folder.

| Ecosystem | File, sesuai urutan dicoba | Catatan |
|---|---|---|
| npm | `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock` | Seperti sebelumnya. Tanpa lockfile, `package.json` memberi daftar perkiraan. |
| Packagist (PHP) | `composer.lock` | `packages-dev` dihitung sebagai dev. Versi branch seperti `dev-main` dilewati. |
| Go | `go.mod` | Baris `require`, termasuk yang indirect. `go.sum` tidak dibaca: file itu menyimpan versi yang sudah tidak dipakai. `replace` ke folder lokal melewati modul itu. |
| PyPI (Python) | `poetry.lock`, `uv.lock`, `Pipfile.lock`, `requirements.txt` | Grup dev Poetry dan `develop` di Pipfile dihitung sebagai dev. Di `requirements.txt` hanya baris `name==version` yang dibaca. `pyproject.toml` saja tidak dibaca. |
| Maven (Java) | `gradle.lockfile`, `pom.xml` | `gradle.lockfile` persis; package yang hanya dipakai konfigurasi test dihitung sebagai dev. `pom.xml` memberi dependency yang dideklarasikan dengan versi (`${property}` dibaca dari `<properties>`; scope `test` dihitung sebagai dev). |
| crates.io (Rust) | `Cargo.lock` | Hanya package dari crates.io; crate milik workspace sendiri dan crate dari git dilewati. |

Dua di antaranya hanya perkiraan, dan kartunya menyebutkan itu:

- `pom.xml`: "approximate: packages that come through other packages aren't known without running Maven". Dependency
  tanpa `<version>` (versinya datang dari parent atau BOM) dilewati.
- `requirements.txt` dengan baris yang tidak mem-pin versi persis: baris itu dilewati dan dihitung ("2 lines without a
  pinned version were skipped").

Untuk hasil yang persis, commit `gradle.lockfile`, atau lockfile Poetry, uv, atau Pipfile.

### Yang sama dan yang berbeda dari npm

- Severity, pemisahan package production dan dev, serta baris **Development tools** bekerja seperti untuk npm.
  Advisory dari ecosystem lain menulis, misalnya, `OSV.dev · Packagist` di bawah nama package.
- Alert **VulnerableDependency** menyala untuk advisory critical atau high di package production dari ecosystem mana
  pun. Advisory moderate hanya memunculkan alert untuk dependency npm langsung: hanya `package.json` yang memberi tahu
  Watchbell package mana yang langsung, jadi advisory moderate di ecosystem lain tampil di daftar tanpa alert.
- Pull request perbaikan (PR update, **Fix transitive packages in a PR**, dan perbaikan keamanan otomatis) tetap hanya
  untuk npm. Kartunya menulis, misalnya, "Fix PRs for Packagist come in a later step."

## Halaman Dependencies

**DevOps › Dependencies** (di bawah Code, untuk semua role) menampilkan advisory yang masih terbuka dari setiap
aplikasi yang dipantau di workspace yang sedang Anda lihat, termasuk aplikasi Vercel, dari semua package manager.

- Filter di atas: All, npm, Packagist, Go, PyPI, Maven, crates.io. Filter ini bagian dari alamat halaman
  (`/dependencies?eco=PyPI`), jadi tampilan yang difilter bisa dibagikan lewat link.
- Satu tile per ecosystem: berapa aplikasi yang punya advisory terbuka, dan berapa advisory yang terbuka.
- Tabelnya: aplikasi, package, versi, severity, dan ecosystem beserta file asalnya, yang paling parah lebih dulu.
  Baris membuka aplikasinya.

Kalau tidak ada yang terbuka, halamannya menulis "No open advisory in N scanned app(s)." Halaman ini menampilkan apa
yang disimpan scan; halaman ini sendiri tidak men-scan apa pun.

## Riwayat deploy dari GitHub Actions

Untuk aplikasi yang ditambahkan lewat alamat dengan repository yang ditautkan, Watchbell membaca run dari deploy
workflow repository itu dan menampilkannya di tab Deployments halaman aplikasi dan di **Hosting › Deployments**, di
samping deployment Vercel. Ini berlaku untuk bahasa dan host apa pun, selama deploy-nya berjalan di GitHub Actions.
Yang dipakai adalah [token GitHub read-only](providers.md#github-read-only), yang sudah punya Actions: Read; tidak ada
yang perlu ditambahkan.

Aplikasi yang di-deploy dengan cara lain (FTP, atau integrasi git milik host) tidak menampilkan run sampai host sync,
langkah berikutnya.

### Workflow mana yang dipakai

Watchbell membaca daftar `.github/workflows` di repository dan memakai satu-satunya file yang nama file atau `name:`-nya
mengandung "deploy" (huruf besar atau kecil). Kalau tidak ada atau lebih dari satu, tab Deployments menyebutkannya:
atur file-nya di Details › Added by address › **Edit** › **Deploy workflow**, misalnya `deploy.yml`. Kosongkan supaya
Watchbell memilih lagi.

Collector membaca daftar workflow di satu run dan membaca run-nya mulai run berikutnya. Kalau workflow diganti nama
atau dihapus, Watchbell melupakannya dan mencari lagi; run yang sudah tampil tetap ada.

### Cara run ditampilkan

- Setiap run collector membaca 20 run terbaru dari workflow itu, paling banyak satu panggilan GitHub per aplikasi,
  dimulai dari aplikasi yang paling lama tidak dibaca.
- Hanya run yang dimulai oleh push atau secara manual (`workflow_dispatch`) yang dihitung. Run pull request dari
  workflow yang sama tidak.
- Queued atau in progress menjadi building; success menjadi ready; failure, timed out, atau startup failure menjadi
  error; cancelled menjadi canceled, yang tidak memunculkan alert (`concurrency: cancel-in-progress` membatalkan run
  setiap saat). Run dengan hasil lain, misalnya skipped, tidak ditampilkan.
- Run di default branch adalah production, yang lain preview. Run production sukses yang terbaru menjadi **Current**
  dan menjadi Last deploy aplikasi.
- Setiap baris menautkan ke run-nya di GitHub. Baris ini tidak punya redeploy, roll back, atau promote, dan
  auto-rollback tidak menyentuhnya.
- Run production yang gagal memunculkan **DeploymentFailed**, sama seperti deployment production Vercel yang gagal.

### Tombol Deploy

Di tab Deployments, operator dan owner mendapat pilihan branch dan tombol **Deploy**. Tombol ini memulai deploy
workflow di branch itu, sama seperti **Run workflow** di GitHub. Tombolnya muncul kalau semua ini terpenuhi:

- [Token GitHub PR-write](providers.md#github-pr-write) terhubung, punya **Actions: Read and write**, dan repository-nya
  termasuk dalam repository yang dipilih untuk token itu. Tambahkan izin itu ke token yang sudah ada di GitHub; untuk
  ini tidak perlu yang lain.
- File workflow di default branch punya trigger `workflow_dispatch` di bawah `on:` (yang hanya disebut di komentar
  tidak dihitung), dan workflow-nya aktif di GitHub.
- Token read-only terhubung: Watchbell membaca file workflow dan run-nya dengan token itu, tidak pernah dengan token
  PR-write.

```yaml
on:
  push:
    branches: [main]
  workflow_dispatch:
```

Tanpa token PR-write, atau kalau GitHub menolaknya (403), tab menampilkan run dan satu baris: "To deploy from
Watchbell, give the PR-write token Actions: Read and write on Connections." Tidak ada alert. Kalau workflow tidak punya
trigger `workflow_dispatch`, atau dinonaktifkan, tab menampilkan run tanpa tombol dan tanpa baris itu; tambahkan
trigger-nya untuk mendapat tombol.

**Deploy** bertanya dulu, misalnya "Deploy main of acme/my-app with deploy.yml?". Branch yang ditawarkan adalah default
branch, lalu branch dari run terakhir. Deploy ditolak selama run workflow itu masih queued atau in progress. Events
mencatat "Deploy started: my-app main", dan sekitar 10 detik kemudian Watchbell membaca run sekali, jadi run baru
tampil tanpa menunggu collector. Kalau GitHub menjawab 422, branch-nya tidak ada atau salinan workflow di branch itu
tidak punya trigger `workflow_dispatch`.

## Deploy an app

**Hosting › Deploy an app** punya tile **Rust**: Render (Docker; tidur setelah 15 menit idle), Cloudflare (Workers
lewat WebAssembly; 10 ms CPU per request), Northflank (Docker; perlu kartu), dan Fly.io (Docker; perlu kartu).

Host-host ini dicek lagi terhadap halaman resminya pada 24 Des 2026. Railway sekarang tercatat gratis, dengan kredit $5
sebulan tanpa kartu, dan aplikasinya tidur setelah beberapa menit idle. Paket gratis Northflank perlu kartu (dicek,
tidak ditagih). Deno Deploy gratis sampai layanannya ditutup pada April 2027.

Baris **Watchbell can** menyebut apa yang dilakukan Watchbell dengan aplikasi di host itu setelah ditambahkan lewat
alamat: "Uptime, pictures, heartbeats, dependencies, deploys from Actions" untuk host yang di-deploy dari git, Docker,
atau CLI, dan "Uptime, pictures, heartbeats" untuk host FTP seperti InfinityFree. Baris Vercel tetap seperti
sebelumnya.

Langkah 4, **When it's live, add it to Watchbell**, membuka Add an app dengan **Runs on** yang sudah diisi host itu.
Panduan untuk cloud besar berakhir dengan cara yang sama.

## Tag NEW dan UPDATED di menu

Selama 30 hari setelah rilis, menu menandai halaman yang ditambahkan dengan **NEW** dan halaman yang diubah dengan
**UPDATED**. Untuk 1.9 (dirilis 24 Des 2026) itu NEW di Add an app dan Dependencies, serta UPDATED di Applications,
Deployments, Deploy an app, dan Uptime. Tag-nya hilang sendiri mulai 23 Jan 2027; tidak ada yang perlu ditutup.
