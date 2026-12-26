# Docker and Kubernetes

Bahasa Indonesia: [id/docker.md](id/docker.md)

Watchbell is also a container image: `ghcr.io/watchbell/watchbell`, for `linux/amd64` and `linux/arm64`. It is the npm
package on Node.js 24, so it behaves like the [npm install](install.md#quick-install-with-npm). Settings and the
database live in `/data`; keep that folder on a volume.

- [Docker](#docker)
- [Docker Compose](#docker-compose)
- [Kubernetes and OpenShift](#kubernetes-and-openshift)
- [Upgrade](#upgrade)
- [What works differently in a container](#what-works-differently-in-a-container)

## Docker

```bash
docker run -d --name watchbell --restart unless-stopped \
  -p 3100:3100 -v watchbell-data:/data \
  ghcr.io/watchbell/watchbell
```

The first start writes `/data/.env` with fresh secrets and prints a one-time setup code in the container log:

```bash
docker logs watchbell 2>&1 | grep "setup code"
```

Open http://localhost:3100/setup, enter the code and create the owner account ([First run](first-run.md) explains the
rest). The code is valid for 24 hours; a restart replaces it.

Tags: `latest`, a release such as `1.9.1`, and `1.9` (the newest `1.9.x`). Pin a release on a server so an upgrade
happens when you choose.

Settings you would put in `.env` can also be passed with `-e`, for example `-e WATCHBELL_TIMEZONE=Europe/Berlin`. A
variable set on the container wins over the file, except `DATABASE_URL`. The image already sets `WATCHBELL_HOST=0.0.0.0`
and `WATCHBELL_PORT=3100`; keep them. When you open Watchbell at another address than `http://localhost:3100` (another
port, a domain behind a proxy), set `WATCHBELL_SITE_URL` to that address, and with a reverse proxy in front also
`WATCHBELL_TRUSTED_PROXY_HOPS=1` (see [Behind a reverse proxy](configuration.md#behind-a-reverse-proxy)).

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

`docker compose up -d`, then `docker compose logs watchbell | grep "setup code"`.

## Kubernetes and OpenShift

Four objects: a PersistentVolumeClaim for `/data`, a Deployment, a Service, and an Ingress or (OpenShift) a Route.
Three things matter:

- **One replica, strategy `Recreate`.** The database is a single file that one process opens at a time; two pods at
  once, even for a moment during a rolling update, would fight over it.
- **`enableServiceLinks: false`.** Kubernetes adds variables named after each Service to the pods. For a Service named
  `watchbell` that includes `WATCHBELL_PORT=tcp://10.x.x.x:3100`. Since 1.9 Watchbell ignores such a value and prints a
  note in the log (before 1.9 it refused to start); turning service links off keeps the log clean.
- **The address.** Set `WATCHBELL_SITE_URL` to the HTTPS address people open, and `WATCHBELL_TRUSTED_PROXY_HOPS=1` for the
  ingress controller or the OpenShift router in front.

The image runs as an unprivileged user and works with any user in group 0, so OpenShift's restricted policy runs it
unchanged.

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

Then expose it. On OpenShift, a Route with edge TLS (`oc create route edge watchbell --service=watchbell
--hostname=watchbell.example.com`, or Networking › Routes › Create Route in the console); elsewhere, an Ingress for the
`watchbell` Service on port 3100. Use the same host name as `WATCHBELL_SITE_URL`.

On the OpenShift console without the `oc` command line, the Import YAML button (the **+** at the top right) creates all
the objects above in one go; the Create Deployment form takes only the Deployment.

The setup code is in the pod's log (`kubectl logs deploy/watchbell | grep "setup code"`, or the pod's Logs tab).

## Upgrade

Pull the newer tag and recreate the container; `/data` stays. With Docker: `docker pull ghcr.io/watchbell/watchbell`,
`docker rm -f watchbell`, then the same `docker run` as before. With Compose: change the tag, `docker compose up -d`. On
Kubernetes: change the image tag in the Deployment. Database changes run on the first start of the new version.

`watchbell update` and `watchbell service` are for the npm install; they don't apply to the image.

## What works differently in a container

- **Backups of Watchbell itself:** back up the `/data` volume (stop the container first, or use your platform's volume
  snapshots). See [Backups](backups.md).
- **[Containers](containers.md)** needs the Docker socket, which gives full control of the host. It is off in the image;
  if you mount `/var/run/docker.sock` and set `WATCHBELL_DOCKER=on` anyway, do it knowing that.
- **[OS vulnerabilities](os-vulnerabilities.md)** reads the packages of the container, not of the host, so it says
  little there. Run Watchbell from npm on the host if you want it.
- **The update notice** is off in the image (`WATCHBELL_NO_UPDATE_CHECK=1`), since `watchbell update` can't change an
  image. Every version gets an image with the same tag; the [changelog](../CHANGELOG.md) lists what changed.
