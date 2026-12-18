import { AsyncLocalStorage } from "node:async_hooks";
import type { Dispatcher } from "undici";

export const proxyKeys = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"] as const;
export function proxySettings(provider: string, env: NodeJS.ProcessEnv) {
  const prefix = proxyPrefix(provider);
  const settings: NodeJS.ProcessEnv = {};
  for (const name of proxyKeys) {
    const value = env[prefix + name];
    if (value !== undefined) settings[name] = value;
  }
  return settings;
}

// Pi OAuth calls global fetch internally. Route only this async operation;
// unrelated requests keep the original Node dispatcher.
const scope = new AsyncLocalStorage<Dispatcher>();
const agents = new Map<string, Dispatcher>();
let installed = false;
export async function providerNetwork<T>(
  provider: string,
  work: () => Promise<T>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<T> {
  const settings = proxySettings(provider, env);
  const httpProxy = settings.HTTP_PROXY ?? settings.ALL_PROXY ?? "";
  const httpsProxy = settings.HTTPS_PROXY ?? settings.ALL_PROXY ?? httpProxy;
  const noProxy = settings.NO_PROXY ?? "";
  if (!httpProxy && !httpsProxy) return work();
  const key = JSON.stringify([httpProxy, httpsProxy, noProxy]);
  let agent = agents.get(key);
  if (!agent) {
    try {
      for (const value of [httpProxy, httpsProxy]) {
        if (!value) continue;
        validateProxy(value);
      }
      const { EnvHttpProxyAgent, getGlobalDispatcher, setGlobalDispatcher } = await import(
        "undici"
      );
      if (!installed) {
        const original = getGlobalDispatcher();
        setGlobalDispatcher(
          original.compose((dispatch) => (options, handler) => {
            const selected = scope.getStore();
            return selected ? selected.dispatch(options, handler) : dispatch(options, handler);
          }),
        );
        installed = true;
      }
      agent = agents.get(key) ?? new EnvHttpProxyAgent({ httpProxy, httpsProxy, noProxy });
      agents.set(key, agent);
    } catch {
      throw Error("Invalid or unavailable provider proxy.");
    }
  }
  return scope.run(agent, work);
}

export function proxyPrefix(provider: string) {
  return `HEXYBOT_${provider.toUpperCase().replace(/[-/]/g, "_")}_`;
}
export function validateProxy(value: string) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.pathname !== "/" || url.search || url.hash)
    throw Error();
}
