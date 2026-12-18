import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parse, parseAllDocuments } from "yaml";

function example(file: string) {
  return parse(readFileSync(new URL(`../examples/arc/${file}`, import.meta.url), "utf8"));
}

const workflow = example("smoke.yml");
const pool = example("runners.yaml");
const controller = example("controller.yaml");

test("the manual ARC probe targets the private pool without permissions or checkout", () => {
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.deepEqual(workflow.permissions, {});
  const job = workflow.jobs.probe;
  assert.equal(job.permissions, undefined);
  assert.equal(job["runs-on"], pool.runnerScaleSetName);
  assert.equal(job.if, "github.ref == 'refs/heads/main'");
  for (const step of job.steps) {
    assert.equal(step.uses, undefined);
  }
});

test("the example scales to zero and keeps runner pods separate from the controller", () => {
  assert.equal(pool.minRunners, 0);
  assert.equal(pool.maxRunners, 2);
  assert.equal(pool.runnerGroup, "hexybot-private");
  assert.equal(pool.githubConfigSecret, "hexybot-arc-app");
  assert.equal(pool.controllerServiceAccount.name, controller.serviceAccount.name);
  assert.equal(controller.flags.watchSingleNamespace, "arc-runners");
  const pod = pool.template.spec;
  assert.equal(pod.automountServiceAccountToken, false);
  assert.equal(pod.securityContext.runAsNonRoot, true);
  assert.equal(pod.containers.length, 1);
  assert.match(pod.containers[0].image, /@sha256:[a-f0-9]{64}$/);
  assert.equal(pod.containers[0].securityContext.allowPrivilegeEscalation, false);
  assert.equal(pod.volumes, undefined);
  assert.equal(pool.containerMode, undefined);
});

// Local Helm check in docs/arc.md. Normal CI needs neither Kubernetes nor a registry.
const rendered = process.env.ARC_RENDER_DIR;
if (rendered) {
  test("Helm preserves runner isolation, scope and routing", () => {
    function resources(file: string) {
      return parseAllDocuments(readFileSync(join(rendered ?? "", file), "utf8")).map((doc) => {
        assert.deepEqual(doc.errors, []);
        return doc.toJS();
      });
    }
    const manifests = resources("controller.yaml");
    assert.ok(!manifests.some((item) => item.kind === "ClusterRoleBinding"));
    const manager = manifests.find((item) => item.kind === "Deployment").spec.template.spec;
    assert.equal(manager.serviceAccountName, pool.controllerServiceAccount.name);
    assert.ok(manager.containers[0].args.includes("--watch-single-namespace=arc-runners"));

    const runners = resources("runners.yaml");
    assert.ok(!runners.some((item) => item.kind === "Secret"));
    const set = runners.find((item) => item.kind === "AutoscalingRunnerSet");
    assert.equal(set.metadata.namespace, controller.flags.watchSingleNamespace);
    for (const key of [
      "runnerGroup",
      "runnerScaleSetName",
      "minRunners",
      "maxRunners",
      "githubConfigSecret",
    ]) {
      assert.equal(set.spec[key], pool[key], key);
    }
    const pod = set.spec.template.spec;
    assert.equal(pod.automountServiceAccountToken, false);
    assert.notEqual(pod.serviceAccountName, manager.serviceAccountName);
    assert.deepEqual(pod.securityContext, pool.template.spec.securityContext);
    assert.deepEqual(pod.containers, pool.template.spec.containers);
  });
}
