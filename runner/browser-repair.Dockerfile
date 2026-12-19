FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
WORKDIR /opt/hexybot
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
COPY design/package.json design/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund && \
    ./node_modules/.bin/playwright install --with-deps --only-shell chromium && \
    rm -rf /var/lib/apt/lists/*
COPY browser.mjs browser-repair.mjs ./
USER 65534:65534
WORKDIR /workspace
