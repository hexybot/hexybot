const { builtinModels } = await import("@earendil-works/pi-ai/providers/all");

import type { Engine } from "./review.ts";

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
  return async (systemPrompt, content, signal) => {
    try {
      const response = await models.completeSimple(
        model,
        {
          systemPrompt,
          messages: [{ role: "user", content, timestamp: Date.now() }],
        },
        { fetch: request, apiKey: key, signal, maxTokens: 4096, maxRetries: 0, timeoutMs: 85000 },
      );
      signal.throwIfAborted();
      if (response.stopReason !== "stop") throw new Error();
      const u = response.usage;
      report?.(u.input + u.cacheRead + u.cacheWrite, u.output);
      const answer = response.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("");
      if (!answer || Buffer.byteLength(answer) > 48 * 1024) throw new Error();
      return answer;
    } catch {
      throw new Error("Pi model request failed or returned incomplete output.");
    }
  };
}
