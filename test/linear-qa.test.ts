import assert from "node:assert/strict";
import { test } from "node:test";
import { linearQa, type QaProvider } from "../src/linear-qa.ts";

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
