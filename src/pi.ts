import type { Message } from "@earendil-works/pi-ai";
import { activeTools, nextTurn, tools } from "./agent-tools.ts";

const { builtinModels } = await import("@earendil-works/pi-ai/providers/all");

import { recordModelUsage } from "./model-usage.ts";
import type { Engine } from "./review.ts";
import {
  OutputLimitError,
  providerFailure,
  ReviewBlocked,
  ReviewFailure,
} from "./review-errors.ts";
import { checkTransientStatus, TransientStatusError } from "./transient.ts";

const models = builtinModels();

export function piCatalog(provider: string): string[] {
  return models
    .getModels(provider)
    .map((model) => model.id)
    .sort();
}

export function piChat(
  provider: string,
  id: string,
  key: string,
  request: typeof fetch = fetch,
  report?: (input: number, output: number) => void,
): Engine {
  const model = models.getModel(provider, id);
  if (!model) throw new Error("Model is missing from the installed Pi catalog.");
  return async (systemPrompt, content, signal, reserve) => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(85_000)]);
    let reserving = false;
    let usedTool = false;
    try {
      const gateway = activeTools.getStore();
      const messages: Message[] = [
        { role: "user", content: gateway?.prompt(content) ?? content, timestamp: Date.now() },
      ];
      for (let turn = 0; ; turn++) {
        deadline.throwIfAborted();
        let status = 0;
        const response = await models.completeSimple(
          model,
          {
            systemPrompt,
            messages,
            ...(gateway ? { tools } : {}),
          },
          {
            // Pi can fold HTTP failures into a generic stop reason. Keep only the
            // status and prevent the SDK from consuming provider error bodies.
            fetch: async (input, init) => {
              const result = await request(input, init);
              if (result.ok) return result;
              status = result.status;
              void result.body?.cancel().catch(() => {});
              return Response.json({}, { status });
            },
            apiKey: key,
            signal: deadline,
            maxTokens: 4096,
            maxRetries: 0,
            timeoutMs: 90000,
          },
        );
        recordModelUsage(response.usage, response.usage.cost.total);
        deadline.throwIfAborted();

        const u = response.usage;
        report?.(u.input + u.cacheRead + u.cacheWrite, u.output);
        if (status) {
          // A transport retry restarts the engine, including any completed tool turns.
          if (turn === 0) checkTransientStatus(status);
          throw providerFailure(status, usedTool);
        }
        if (response.stopReason === "length")
          throw new OutputLimitError("Model provider reached its output token limit.");
        if (gateway && response.stopReason === "toolUse" && turn < 4) {
          const calls = response.content.filter((c) => c.type === "toolCall");
          if (
            !calls.length ||
            calls.length > 4 ||
            Buffer.byteLength(JSON.stringify(response)) > 65536
          )
            throw Error();
          messages.push(response);
          for (const call of calls) {
            usedTool = true;
            const text = gateway.call(call.name, call.arguments);
            messages.push({
              role: "toolResult",
              toolCallId: call.id,
              toolName: call.name,
              content: [{ type: "text", text }],
              isError: false,
              timestamp: Date.now(),
            });
          }
          const budget = nextTurn.getStore() ?? reserve;
          reserving = true;
          await budget?.(Buffer.byteLength(JSON.stringify({ systemPrompt, messages, tools })));
          reserving = false;
          continue;
        }
        if (response.stopReason !== "stop") throw Error();
        const answer = response.content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("");
        if (!answer || Buffer.byteLength(answer) > 48 * 1024) throw new Error();
        return answer;
      }
    } catch (error) {
      if (reserving || error instanceof ReviewFailure || error instanceof TransientStatusError)
        throw error;
      if ([deadline.reason, error].some((e) => e instanceof Error && e.name === "TimeoutError"))
        throw new DOMException("Pi model request timed out.", "TimeoutError");
      if (usedTool) throw new ReviewBlocked("unclassified");
      throw new ReviewFailure("Pi model request failed or returned incomplete output.");
    }
  };
}
