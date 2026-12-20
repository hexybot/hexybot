FROM node:24-bookworm-slim
WORKDIR /app
COPY scripts/relay.ts scripts/
COPY src/relay.ts src/transient.ts src/security-scan.ts src/app-identity.ts src/
COPY src/github/app.ts src/github/rest.ts src/github/
COPY src/connectors/http.ts src/connectors/
USER node
EXPOSE 8484
CMD ["node", "scripts/relay.ts"]
