import assert from "node:assert/strict";

const pins = {
  follow: "053c85dd2eaa604356d0cd1cc803d93af9cfc7bb",
  "hosted-draft": "b0232eb94a337f52e9ff3514a630b56ae08d09e3",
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
