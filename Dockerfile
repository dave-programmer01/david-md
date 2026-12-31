# Bookworm rather than Alpine: sharp's libvips prebuilds and the bundled
# ffmpeg binary are both glibc-only and fail on musl.
FROM node:20-bookworm-slim

# ffmpeg  — every .sticker / .mp3 / video command
# webp    — animated sticker encoding
# python3 — required by yt-dlp
# git     — used by .update
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg \
      webp \
      git \
      python3 \
      ca-certificates \
      curl \
      tini \
    && curl -fsSL https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/latest/download/yt-dlp \
         -o /usr/local/bin/yt-dlp \
    && chmod a+rx /usr/local/bin/yt-dlp \
    && rm -rf /var/lib/apt/lists/*

# Deno — yt-dlp needs a JavaScript runtime to decipher YouTube signatures.
# Without one it warns "extraction without a JS runtime has been deprecated"
# and silently falls back to a narrow set of player clients.
RUN ARCH="$(dpkg --print-architecture)" \
    && case "$ARCH" in \
         amd64) DENO_ARCH=x86_64-unknown-linux-gnu ;; \
         arm64) DENO_ARCH=aarch64-unknown-linux-gnu ;; \
         *) echo "unsupported arch $ARCH" && exit 1 ;; \
       esac \
    && curl -fsSL "https://github.com/denoland/deno/releases/latest/download/deno-${DENO_ARCH}.zip" -o /tmp/deno.zip \
    && apt-get update && apt-get install -y --no-install-recommends unzip \
    && unzip -q /tmp/deno.zip -d /usr/local/bin \
    && chmod a+rx /usr/local/bin/deno \
    && rm -f /tmp/deno.zip \
    && apt-get purge -y unzip && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/* \
    && deno --version

# PO Token provider.
#
# Some of YouTube's player clients only hand out formats to requests carrying a
# Proof-of-Origin token. yt-dlp has the framework built in but ships no
# provider; this is the standard one, run through the deno runtime that's
# already here. It does NOT lift "Sign in to confirm you're not a bot": that is
# YouTube refusing the server's address, and only cookies get past it.
#
# The plugin and the script must be the same version — a different major version
# makes the plugin refuse to work at all — so both are pinned together.
ARG BGUTIL_VERSION=2.0.2
ENV DENO_DIR=/opt/deno-cache
RUN apt-get update && apt-get install -y --no-install-recommends python3-pip \
    && pip install --break-system-packages --no-cache-dir "bgutil-ytdlp-pot-provider==${BGUTIL_VERSION}" \
    && mkdir -p /opt/bgutil \
    && curl -fsSL https://github.com/Brainicism/bgutil-ytdlp-pot-provider/archive/refs/tags/${BGUTIL_VERSION}.tar.gz -o /tmp/bgutil.tgz \
    && tar xzf /tmp/bgutil.tgz -C /opt/bgutil --strip-components=1 \
    && rm -f /tmp/bgutil.tgz \
    && cd /opt/bgutil/server \
    && deno install --allow-scripts=npm:canvas --frozen \
    && deno cache src/generate_once.ts \
    && chmod -R a+rX /opt/bgutil /opt/deno-cache \
    && apt-get purge -y python3-pip && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

ENV BGUTIL_POT_SCRIPT=/opt/bgutil/server/src/generate_once.ts
ENV YTDLP_AUTO_UPDATE=1

WORKDIR /app

# Copy manifests first so `npm ci` is cached until dependencies actually change.
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY . .

# Runtime state. Mount a volume here so settings and the session survive a
# container rebuild.
# Runtime state.
RUN mkdir -p data/media data/tmp session plugins

ENV NODE_ENV=production

# tini reaps the ffmpeg and yt-dlp child processes; without it they pile up as
# zombies over a long-running deployment.
ENTRYPOINT ["/usr/bin/tini", "--"]
# yt-dlp is kept fresh by the bot itself (src/utils/ytcheck.js), not here: a host
# with its own start command, like Railway's in railway.json, never runs this.
CMD ["node", "index.js"]
