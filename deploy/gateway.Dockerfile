FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force \
 && install -d -m 0700 -o node -g node /data
COPY src/ src/
ENV HOME=/data HEXYBOT_CONTAINER=true
USER node
EXPOSE 8484
ENTRYPOINT ["node","src/cli.ts"]
CMD ["gateway","/config/installation.json","/data/tasks.sqlite"]
