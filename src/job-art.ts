import type { Stage } from "./drafts/workflow.ts";

export const scenes = {
  triage: "plan",
  review: "branch",
  baseline: "check",
  generating: "build",
  revising: "build",
  verifying: "check",
  reviewing: "branch",
  publishing: "deliver",
} as const satisfies Record<Stage | "triage" | "review", string>;

export type Activity = keyof typeof scenes;
type Scene = (typeof scenes)[Activity] | "flutter";

export function jobPicture(scene: Scene) {
  // Public artwork is identical for every installation. No request data in the URL.
  const root =
    "https://raw.githubusercontent.com/hexybot/hexybot/9c6980041249ee77ce7cd290ca8caf519598ef12/assets/motion/" +
    scene;
  return [
    "<picture>",
    `<source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="${root}-dark.png">`,
    `<source media="(prefers-reduced-motion: reduce)" srcset="${root}-light.png">`,
    `<source media="(prefers-color-scheme: dark)" srcset="${root}-dark.gif">`,
    `<img src="${root}-light.gif" width="${scene === "flutter" ? 28 : 360}" alt="">`,
    "</picture>",
  ].join("");
}
