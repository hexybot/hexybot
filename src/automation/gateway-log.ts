import pino from "pino";
import type { DraftOutcome } from "../drafts/workflow.ts";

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

export function gatewayDraftFinished(operationId: string, attempt: number, report: DraftOutcome) {
  let durationMs = 0;
  let modelCalls = 0;
  let pricedResponses = 0;
  let estimatedCostUsd = 0;
  for (const phase of Object.values(report.phases)) {
    durationMs += phase.elapsedMs;
    modelCalls += phase.modelCalls;
    pricedResponses += phase.usage?.pricedResponses ?? 0;
    estimatedCostUsd += phase.usage?.estimatedCostUsd ?? 0;
  }
  logger.info({
    event: "draft.attempt.finished",
    operationId,
    attempt,
    result: report.result,
    durationMs,
    modelCalls,
    candidatesChecked: report.candidatesChecked,
    ...(pricedResponses ? { pricedResponses, estimatedCostUsd } : {}),
  });
}
