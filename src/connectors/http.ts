export const limit = 262_144;

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected connector JSON object");
  }
  return value as Record<string, unknown>;
}

export function string(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > limit) {
    throw new Error("Expected connector string");
  }
  return value;
}

export function id(value: unknown): string {
  const result = string(value);
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(result)) throw new Error("Invalid connector identifier");
  return result;
}

export function same(actual: unknown, expected: string): void {
  if (actual !== expected) throw new Error("Connector identity mismatch");
}

export function secret(env: NodeJS.ProcessEnv, name: unknown): string {
  const key = string(name);
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)) throw new Error("Invalid credential reference");
  const value = Object.hasOwn(env, key) ? env[key] : undefined;
  if (!value || !/^[!-~]{1,4096}$/.test(value)) throw new Error("Invalid connector credential");
  return value;
}

export function https(value: unknown): URL {
  const url = URL.parse(string(value));
  if (url?.protocol !== "https:" || url.username || url.password || url.hash || url.search) {
    throw new Error("Invalid connector URL");
  }
  return url;
}

export function parse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error("Invalid connector JSON");
  }
}

export async function send(request: typeof fetch, url: string | URL, options: RequestInit) {
  try {
    const response = await request(url, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok || response.redirected) {
      void response.body?.cancel().catch(() => {});
      throw new Error();
    }
    return response;
  } catch {
    throw new Error("Connector request failed");
  }
}

export async function* chunks(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw new Error();
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } catch {
    throw new Error("Connector response exceeded limits or could not be read");
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function json(response: Response): Promise<unknown> {
  let body = "";
  for await (const chunk of chunks(response)) body += chunk;
  return parse(body);
}

export function credentialForms(value: string) {
  const forms = [
    value,
    encodeURIComponent(value),
    new URLSearchParams({ v: value }).toString().slice(2),
  ];
  if (value.length >= 8) {
    const bytes = Buffer.from(value);
    forms.push(bytes.toString("base64"), bytes.toString("base64url"));
  }
  return forms;
}

export function redact(value: string, secrets: readonly string[]): string {
  // Replace in one pass so a credential cannot alter an earlier replacement.
  const alternatives = [...new Set(secrets.flatMap(credentialForms))]
    .sort((a, b) => b.length - a.length)
    .map((entry) => entry.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return alternatives.length
    ? value.replace(new RegExp(alternatives.join("|"), "g"), "[REDACTED]")
    : value;
}
