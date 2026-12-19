import assert from "node:assert/strict";
import { test } from "node:test";
import {
  linearQa,
  type QaProvider,
  verifyDesignMediaArtifact,
  verifyDesignMediaReport,
} from "../src/linear-qa.ts";

const policy = {
  repositoryId: 12,
  staffIds: [34],
  organizationId: "00000000-0000-4000-8000-000000000001",
  teamId: "00000000-0000-4000-8000-000000000002",
};
const event = {
  action: "hexybot-linear-qa",
  repository: { id: 12, private: true, visibility: "private" },
  sender: { id: 34, type: "User" },
  client_payload: { request_id: "qa-123", title: "Synthetic QA", description: "Synthetic notes" },
};
function fixture() {
  let stored: { id: string; team: { id: string; visibility: string } } | undefined;
  let writes = 0;
  const team = { id: policy.teamId, visibility: "private" };
  const provider: QaProvider = {
    repository: async () => event.repository,
    scope: async () => ({ organization: { id: policy.organizationId }, team }),
    lookup: async () => stored,
    create: async ({ id }) => {
      writes++;
      stored = { id, team };
      throw new Error("Lost response containing private data");
    },
  };
  return { provider, writes: () => writes };
}

test("reconciles an ambiguous write and deduplicates subsequent dispatches", async () => {
  const { provider, writes } = fixture();
  assert.equal(await linearQa(event, policy, provider), "reconciled");
  assert.equal(await linearQa(event, policy, provider), "existing");
  assert.equal(writes(), 1);
});

test("rejects public repositories, alternate tenants, non-staff and oversized content", async () => {
  const { provider, writes } = fixture();
  const variants = [
    { ...event, repository: { ...event.repository, private: false } },
    { ...event, sender: { id: 56, type: "User" } },
    { ...event, client_payload: { ...event.client_payload, description: "a".repeat(9000) } },
  ];
  for (const variant of variants) await assert.rejects(linearQa(variant, policy, provider));
  await assert.rejects(
    linearQa(event, policy, {
      ...provider,
      repository: async () => ({ ...event.repository, visibility: "public" }),
    }),
  );
  await assert.rejects(
    linearQa(event, policy, {
      ...provider,
      scope: async () => ({
        organization: { id: policy.teamId },
        team: { id: policy.teamId, visibility: "private" },
      }),
    }),
  );
  assert.equal(writes(), 0);
});

test("rejects a public team and refuses a matching issue moved to another team", async () => {
  const { provider, writes } = fixture();
  await assert.rejects(
    linearQa(event, policy, {
      ...provider,
      scope: async () => ({
        organization: { id: policy.organizationId },
        team: { id: policy.teamId, visibility: "public" },
      }),
    }),
  );
  await assert.rejects(
    linearQa(event, policy, {
      ...provider,
      lookup: async (id) => ({ id, team: { id: policy.organizationId, visibility: "private" } }),
    }),
  );
  assert.equal(writes(), 0);
});

test("attempts creation once per run and omits provider error details", async () => {
  const { provider } = fixture();
  let attempts = 0;
  await assert.rejects(
    linearQa(event, policy, {
      ...provider,
      create: async () => {
        attempts++;
        throw new Error("Private provider response");
      },
    }),
    { message: "Linear QA creation could not be confirmed." },
  );
  assert.equal(attempts, 1);
});

test("attaches only approved private design images and preserves issue idempotency", async () => {
  const { provider, writes } = fixture();
  const mediaEvent = {
    ...event,
    client_payload: {
      ...event.client_payload,
      evidence: {
        run_id: 83,
        artifact_id: 21,
        pull: 9,
        attempt: 1,
        base: "a".repeat(40),
        head: "b".repeat(40),
        files: ["after.png"],
      },
    },
  };
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/wcAAgAB/7KGSiMAAAAASUVORK5CYII=",
    "base64",
  );
  let mediaReads = 0;
  const withMedia = {
    ...provider,
    evidence: async () => {
      mediaReads++;
      return [png];
    },
    create: async (input: Parameters<QaProvider["create"]>[0]) => {
      assert.ok(
        input.description.includes(
          `![Head screenshot](data:image/png;base64,${png.toString("base64")})`,
        ),
      );
      return provider.create(input);
    },
  };
  await assert.rejects(linearQa(mediaEvent, policy, withMedia));
  const mediaPolicy = { ...policy, designMedia: true };
  await assert.rejects(
    linearQa({ ...mediaEvent, sender: { id: 99, type: "User" } }, mediaPolicy, withMedia),
  );
  assert.equal(mediaReads, 0);
  assert.equal(
    await linearQa(mediaEvent, mediaPolicy, withMedia, async (reference) => {
      assert.equal(reference.artifact, 21);
    }),
    "ready",
  );
  assert.equal(writes(), 0);
  assert.equal(mediaReads, 0);
  assert.equal(await linearQa(mediaEvent, mediaPolicy, withMedia), "reconciled");
  let preparations = 0;
  const prepare = async () => {
    preparations++;
    throw new Error("The artifact expired");
  };
  assert.equal(await linearQa(mediaEvent, mediaPolicy, withMedia, prepare), "existing");
  assert.equal(preparations, 0);
  assert.equal(mediaReads, 1);
  assert.equal(writes(), 1);
});

test("accepts media only from the successful default-branch design workflow in the approved repository", () => {
  const approved = {
    repositoryId: 12,
    media: {
      run: 83,
      artifact: 21,
      pull: 9,
      attempt: 1,
      base: "a".repeat(40),
      head: "b".repeat(40),
      files: ["after.png" as const],
    },
  };
  const data = {
    repo: { ...event.repository, full_name: "demo/qa", archived: false, default_branch: "main" },
    artifact: {
      id: 21,
      name: "hexybot-design-9-1",
      expired: false,
      size_in_bytes: 400,
      workflow_run: { id: 83, repository_id: 12 },
    },
    run: {
      id: 83,
      repository: { id: 12 },
      head_repository: { id: 12 },
      head_branch: "main",
      path: ".github/workflows/design-review.yml",
      event: "workflow_dispatch",
      conclusion: "success",
    },
  };
  assert.deepEqual(verifyDesignMediaArtifact(approved, "demo/qa", data), approved.media);
  assert.deepEqual(
    verifyDesignMediaArtifact(approved, "demo/qa", {
      ...data,
      run: { ...data.run, path: ".github/workflows/design-review.yml@refs/heads/main" },
    }),
    approved.media,
  );
  const source = { run: 83, attempt: 1, base: approved.media.base, head: approved.media.head };
  verifyDesignMediaReport(approved.media, { version: 1, source });
  assert.throws(() =>
    verifyDesignMediaReport(approved.media, {
      version: 1,
      source: { ...source, head: "c".repeat(40) },
    }),
  );
  assert.throws(() =>
    verifyDesignMediaReport(approved.media, {
      version: 1,
      source: { ...source, pull: 10 },
    }),
  );
  for (const invalid of [
    { ...data, artifact: { ...data.artifact, expired: true } },
    { ...data, artifact: { ...data.artifact, workflow_run: { id: 83, repository_id: 13 } } },
    { ...data, run: { ...data.run, path: ".github/workflows/other.yml" } },
    { ...data, run: { ...data.run, head_branch: "feature" } },
  ]) {
    assert.throws(() => verifyDesignMediaArtifact(approved, "demo/qa", invalid));
  }
});
