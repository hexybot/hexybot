import assert from "node:assert/strict";

const pins = {
  follow: "ed3c3b0e9d17c9be17ddf607aeb11054f04da7c3",
  "hosted-draft": "fd6d22af95f77d03c45de8f096c50b9d668676a7",
};
export function pinPlan(
  name: keyof typeof pins,
  steps: { uses?: string; with?: Record<string, unknown>; run?: string }[],
) {
  const pin = pins[name];
  assert.equal(steps[0]?.uses, "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1");
  assert.equal(steps[0]?.with?.repository, "hexybot/hexybot");
  assert.equal(steps[0]?.with?.ref, pin);
  assert.equal(steps[0]?.with?.["persist-credentials"], false);
  assert.equal(steps[1]?.uses, "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce");
  assert.equal(steps[1]?.with?.["node-version-file"], ".node-version");
  const install = name === "hosted-draft";
  const script = `scripts/${name}.ts`;
  assert.deepEqual(
    steps.slice(2).map((s) => s.run),
    [...(install ? ["npm ci --ignore-scripts --no-audit --no-fund"] : []), `node ${script}`],
  );
  return { pin, install, script };
}
