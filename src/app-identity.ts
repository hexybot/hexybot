// One GitHub App per runtime. Repository content cannot select an identity.
export const configured = typeof process === "undefined" ? undefined : process.env.HEXYBOT_APP_SLUG;
export const appSlug = configured ?? "hexybot";
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(appSlug) || appSlug.length > 100)
  throw new Error("Invalid GitHub App slug");
export const appName = configured ? appSlug : "HexyBot";

export function appPattern(pattern: RegExp) {
  if (!configured) return pattern;
  return new RegExp(pattern.source.replace(/hexy[?]?bot/g, appSlug), pattern.flags);
}
