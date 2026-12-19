import pino from "pino";

const logger = pino(
  {
    base: null,
    formatters: {
      level: (severity) => ({ severity }),
    },
  },
  process.stderr,
);

export function gatewayStarted(port: number, repositories: number) {
  logger.info({ event: "gateway.started", port, repositories });
}

export function gatewayFailure(code: "WORKER_STOPPED" | "LINKED_REFRESH_FAILED") {
  logger.error({ event: "gateway.failed", code });
}
