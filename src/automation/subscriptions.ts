export const subscriptions = {
  codex: {
    id: "openai-codex",
    title: "Codex",
    hosts: ["auth.openai.com"],
    hint: "Approve a device code with your ChatGPT account.",
  },
  "oauth/github-copilot": {
    id: "github-copilot",
    title: "GitHub Copilot",
    hosts: ["github.com"],
    hint: "Uses GitHub.com. Pi may enable additional Copilot models during login.",
  },
  "oauth/kimi-coding": {
    id: "kimi-coding",
    title: "Kimi Coding",
    hosts: ["auth.kimi.com", "www.kimi.com", "kimi.com"],
    hint: "Approve a device code with your Kimi Coding account.",
  },
  "oauth/meta": {
    id: "meta",
    title: "Meta Muse",
    hosts: ["auth.meta.com", "www.meta.com", "meta.ai", "www.meta.ai"],
    hint: "Meta issues a Muse API key after approval. This login is separate from Muse ACP.",
  },
  "oauth/openai": {
    id: "openai",
    title: "ChatGPT",
    hosts: ["auth.openai.com"],
    hint: "Sign in through the browser for OpenAI Responses. This login is separate from Codex.",
  },
  "oauth/xai": {
    id: "xai",
    title: "Grok",
    hosts: ["auth.x.ai", "accounts.x.ai", "grok.com", "www.grok.com", "x.ai"],
    hint: "Approve a device code with your xAI account.",
  },
};
export type Subscription = keyof typeof subscriptions;
export function isSubscription(id: string): id is Subscription {
  return Object.hasOwn(subscriptions, id);
}
