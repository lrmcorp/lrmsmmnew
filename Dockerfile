# Remotion composition bundle (Video Editor motion graphics). Built here so the
# server image gets only the static bundle, never webpack. Versions must match
# package.json (test/video-editor.js checks).
FROM node:22-bookworm-slim AS remotion-bundle
WORKDIR /b
RUN --mount=type=secret,id=proxy_ca \
    if [ -f /run/secrets/proxy_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/proxy_ca; fi; \
    npm init -y >/dev/null && npm i --no-audit --no-fund --save-exact remotion@4.0.551 @remotion/bundler@4.0.551 react@19.2.3 react-dom@19.2.3 \
    && rm -rf /root/.npm
COPY remotion ./remotion
RUN node remotion/bundle.mjs /b/bundle

FROM node:22-bookworm-slim
# fonts-inter: titles and subtitles use Inter (libass via fontconfig, and Chrome for HyperFrames).
# The lib* packages are what Chrome's headless shell needs (HyperFrames' own Debian list).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates fonts-inter fontconfig unzip \
      libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 libatspi2.0-0 \
      libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libasound2 \
    && rm -rf /var/lib/apt/lists/*
# Video Editor render engine (HyperFrames): a pinned Chrome headless shell,
# downloaded at build time only. Kept in its own early layer so every release
# shares it on the server instead of storing another copy.
RUN --mount=type=secret,id=proxy_ca \
    if [ -f /run/secrets/proxy_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/proxy_ca; fi; \
    npx -y @puppeteer/browsers@3.2.4 install chrome-headless-shell@158.0.8127.107 --path /opt/hf-chrome \
    && rm -rf /root/.npm /tmp/*
ENV HYPERFRAMES_BROWSER_PATH=/opt/hf-chrome/chrome-headless-shell/linux-158.0.8127.107/chrome-headless-shell-linux64/chrome-headless-shell \
    PUPPETEER_SKIP_DOWNLOAD=1 \
    HYPERFRAMES_NO_TELEMETRY=1 DO_NOT_TRACK=1 HYPERFRAMES_NO_UPDATE_CHECK=1 HYPERFRAMES_NO_AUTO_INSTALL=1 HYPERFRAMES_SKIP_SKILLS=1 \
    HYPERFRAMES_CONFIG_DIR=/tmp/hf/config HYPERFRAMES_CACHE_DIR=/tmp/hf/cache HYPERFRAMES_EXTRACT_CACHE_DIR=/tmp/hf/extract \
    PRODUCER_RENDERS_DIR=/tmp/hf/renders PRODUCER_RESTRICT_PAGE_NETWORK=true HYPERFRAMES_WORKERS=1
WORKDIR /app
COPY --chown=node:node package*.json ./
RUN --mount=type=secret,id=proxy_ca \
    if [ -f /run/secrets/proxy_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/proxy_ca; fi; \
    npm ci --omit=dev --no-audit --no-fund && rm -rf /root/.npm
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
COPY --chown=node:node scripts ./scripts
COPY --from=remotion-bundle --chown=node:node /b/bundle ./remotion-bundle
# Motion graphics render only with REMOTION_LICENSE_KEY set in .env (Remotion
# Company License); without it the Video Editor uses HyperFrames.
ENV REMOTION_BUNDLE=/app/remotion-bundle
ENV NODE_ENV=production DATA_DIR=/data PORT=3000
VOLUME /data
EXPOSE 3000
USER node
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=4 CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(async r=>{const b=await r.json();if(!r.ok||b.ok!==true||b.mock!==false)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "--no-warnings", "src/server.js"]
