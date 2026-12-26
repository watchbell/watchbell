# Docker dan Kubernetes

English: [../docker.md](../docker.md)

Watchbell juga tersedia sebagai container image: `ghcr.io/watchbell/watchbell`, untuk `linux/amd64` dan `linux/arm64`.
Isinya paket npm di atas Node.js 24, jadi perilakunya sama dengan [instalasi npm](install.md#instalasi-cepat-dengan-npm).
Pengaturan dan database ada di `/data`; simpan folder itu di sebuah volume.

- [Docker](#docker)
- [Docker Compose](#docker-compose)
- [Kubernetes dan OpenShift](#kubernetes-dan-openshift)
- [Upgrade](#upgrade)
- [Yang berbeda di dalam container](#yang-berbeda-di-dalam-container)

## Docker

```bash
docker run -d --name watchbell --restart unless-stopped \
  -p 3100:3100 -v watchbell-data:/data \
  ghcr.io/watchbell/watchbell
```

Start pertama menulis `/data/.env` dengan secret baru dan mencetak kode setup sekali pakai di log container:

```bash
docker logs watchbell 2>&1 | grep "setup code"
```

Buka http://localhost:3100/setup, masukkan kodenya, lalu buat akun owner ([Pertama kali](first-run.md) menjelaskan
sisanya). Kodenya berlaku 24 jam; restart menggantinya dengan kode baru.

Tag: `latest`, satu rilis seperti `1.9.1`, dan `1.9` (`1.9.x` terbaru). Di server, pakai tag rilis supaya upgrade
terjadi saat Anda memilihnya.

Pengaturan yang biasanya ada di `.env` juga bisa diberikan dengan `-e`, misalnya `-e WATCHBELL_TIMEZONE=Asia/Jakarta`.
Variable di container menang atas isi file, kecuali `DATABASE_URL`. Image sudah memasang `WATCHBELL_HOST=0.0.0.0` dan
`WATCHBELL_PORT=3100`; biarkan saja. Kalau Watchbell dibuka di alamat selain `http://localhost:3100` (port lain, domain di
belakang proxy), isi `WATCHBELL_SITE_URL` dengan alamat itu, dan kalau ada reverse proxy di depannya tambahkan juga
`WATCHBELL_TRUSTED_PROXY_HOPS=1` (lihat [Di belakang reverse proxy](configuration.md#di-belakang-reverse-proxy)).

## Docker Compose

```yaml
services:
  watchbell:
    image: ghcr.io/watchbell/watchbell:1.9.1
    restart: unless-stopped
    ports:
      - "3100:3100"
    environment:
      WATCHBELL_TIMEZONE: Asia/Jakarta
    volumes:
      - watchbell-data:/data
volumes:
  watchbell-data:
```

`docker compose up -d`, lalu `docker compose logs watchbell | grep "setup code"`.

## Kubernetes dan OpenShift

Empat objek: PersistentVolumeClaim untuk `/data`, Deployment, Service, dan Ingress atau (di OpenShift) Route. Tiga hal
yang penting:

- **Satu replica, strategy `Recreate`.** Database-nya satu file yang hanya boleh dibuka satu proses; dua pod sekaligus,
  walau sebentar saat rolling update, akan berebut file itu.
- **`enableServiceLinks: false`.** Kubernetes menambahkan variable dengan nama setiap Service ke dalam pod. Untuk Service
  bernama `watchbell`, salah satunya `WATCHBELL_PORT=tcp://10.x.x.x:3100`. Sejak 1.9 Watchbell mengabaikan nilai seperti
  itu dan menulis catatan di log (sebelum 1.9 ia menolak start); mematikan service link membuat log tetap bersih.
- **Alamatnya.** Isi `WATCHBELL_SITE_URL` dengan alamat HTTPS yang dibuka orang, dan `WATCHBELL_TRUSTED_PROXY_HOPS=1`
  untuk ingress controller atau router OpenShift di depannya.

Image berjalan sebagai user biasa (bukan root) dan bisa dijalankan user mana pun di group 0, jadi policy restricted di
OpenShift menjalankannya tanpa diubah.

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: watchbell-data
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 2Gi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: watchbell
spec:
  replicas: 1
  strategy:
    type: Recreate
  selector:
    matchLabels: { app: watchbell }
  template:
    metadata:
      labels: { app: watchbell }
    spec:
      enableServiceLinks: false
      containers:
        - name: watchbell
          image: ghcr.io/watchbell/watchbell:1.9.1
          ports:
            - containerPort: 3100
              name: http
          env:
            - name: WATCHBELL_SITE_URL
              value: https://watchbell.example.com
            - name: WATCHBELL_TRUSTED_PROXY_HOPS
              value: "1"
            - name: WATCHBELL_TIMEZONE
              value: Asia/Jakarta
          resources:
            requests: { cpu: 100m, memory: 384Mi }
            limits: { memory: 1536Mi }
          startupProbe:
            httpGet: { path: /api/health, port: http }
            periodSeconds: 5
            failureThreshold: 60
          livenessProbe:
            httpGet: { path: /api/health, port: http }
            periodSeconds: 30
            timeoutSeconds: 5
          volumeMounts:
            - name: data
              mountPath: /data
      volumes:
        - name: data
          persistentVolumeClaim:
            claimName: watchbell-data
---
apiVersion: v1
kind: Service
metadata:
  name: watchbell
spec:
  selector: { app: watchbell }
  ports:
    - name: http
      port: 3100
      targetPort: http
```

Setelah itu buka aksesnya. Di OpenShift, buat Route dengan TLS edge (`oc create route edge watchbell --service=watchbell
--hostname=watchbell.example.com`, atau Networking › Routes › Create Route di console); di tempat lain, Ingress untuk
Service `watchbell` di port 3100. Pakai host name yang sama dengan `WATCHBELL_SITE_URL`.

Di console OpenShift tanpa command line `oc`, tombol Import YAML (tanda **+** di kanan atas) membuat semua objek di atas
sekaligus; form Create Deployment hanya menerima Deployment-nya.

Kode setup ada di log pod (`kubectl logs deploy/watchbell | grep "setup code"`, atau tab Logs di pod).

## Upgrade

Tarik tag yang lebih baru lalu buat ulang container-nya; `/data` tetap. Dengan Docker: `docker pull
ghcr.io/watchbell/watchbell`, `docker rm -f watchbell`, lalu `docker run` yang sama seperti sebelumnya. Dengan Compose:
ganti tag-nya, lalu `docker compose up -d`. Di Kubernetes: ganti tag image di Deployment. Perubahan database berjalan
saat versi baru pertama kali start.

`watchbell update` dan `watchbell service` hanya untuk instalasi npm; keduanya tidak berlaku untuk image.

## Yang berbeda di dalam container

- **Backup Watchbell itu sendiri:** backup volume `/data` (hentikan container dulu, atau pakai snapshot volume dari
  platform Anda). Lihat [Backup](backups.md).
- **[Containers](containers.md)** butuh socket Docker, yang memberi kendali penuh atas host. Di image fitur ini mati;
  kalau Anda tetap memasang `/var/run/docker.sock` dan mengisi `WATCHBELL_DOCKER=on`, lakukan dengan sadar risikonya.
- **[OS vulnerabilities](os-vulnerabilities.md)** membaca paket di dalam container, bukan di host, jadi di sana hasilnya
  tidak banyak berarti. Jalankan Watchbell dari npm langsung di host kalau Anda membutuhkannya.
- **Pemberitahuan update** mati di image (`WATCHBELL_NO_UPDATE_CHECK=1`), karena `watchbell update` tidak bisa mengubah
  image. Setiap versi mendapat image dengan tag yang sama; [changelog](../../CHANGELOG.md) mencatat perubahannya.
