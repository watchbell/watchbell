# Watchbell as a container image: the prebuilt npm package on Node.js 24. Nothing from this repository is copied in;
# the image is the same Watchbell that `npm install -g watchbell` gives you. Published as ghcr.io/watchbell/watchbell by
# .github/workflows/docker.yml. See docs/docker.md.
#
#   docker run -d --name watchbell -p 3100:3100 -v watchbell-data:/data ghcr.io/watchbell/watchbell
#
# Settings (.env, with fresh secrets on the first start) and the database live in /data: keep it on a volume.
FROM docker.io/library/node:24-bookworm-slim

ARG WATCHBELL_VERSION=latest

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    WATCHBELL_HOME=/data \
    WATCHBELL_HOST=0.0.0.0 \
    WATCHBELL_PORT=3100 \
    WATCHBELL_NO_UPDATE_CHECK=1 \
    NO_UPDATE_NOTIFIER=1 \
    HOME=/data \
    npm_config_cache=/tmp/.npm

# Group 0 may write the data folder and the package: OpenShift runs the container with a random user in group 0.
RUN npm install -g "watchbell@${WATCHBELL_VERSION}" \
 && rm -rf /tmp/.npm \
 && mkdir -p /data \
 && chgrp -R 0 /data "$(npm root -g)/watchbell" \
 && chmod -R g=u /data "$(npm root -g)/watchbell"

USER 1001
WORKDIR /data
VOLUME ["/data"]
EXPOSE 3100

LABEL org.opencontainers.image.title="Watchbell" \
      org.opencontainers.image.description="Self-hosted ops console for apps on free-tier clouds" \
      org.opencontainers.image.source="https://github.com/watchbell/watchbell" \
      org.opencontainers.image.licenses="MIT"

# `watchbell run` stays in the foreground and logs to the container's output, the setup code included.
CMD ["watchbell", "run"]
