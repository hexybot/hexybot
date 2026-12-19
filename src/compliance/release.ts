import { createHash } from "node:crypto";
import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { digest } from "../core.ts";
import { requireValue as ok } from "../github/rest.ts";
import {
  authenticate,
  EvidenceError,
  inventory,
  provenance,
  sha256,
  type Trust,
  testResults,
  trustPolicy,
} from "./attestations.ts";
import { checkoutRoot, type Scan } from "./local.ts";
import type { Release, Trace } from "./trace.ts";

const MiB = 1024 * 1024;
function outside(root: string, path: string) {
  const rel = relative(root, path);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}
function external(path: string, root: string, directory: boolean) {
  ok(isAbsolute(path));
  const file = lstatSync(path);
  ok(directory ? file.isDirectory() : file.isFile());
  const resolved = realpathSync(path);
  ok(outside(root, resolved));
  return resolved;
}
function identity(file: BigIntStats) {
  return [file.dev, file.ino, file.nlink, file.size, file.ctimeNs, file.mtimeNs].join(":");
}
function stillStaged(path: string, expected: string) {
  try {
    return identity(lstatSync(path, { bigint: true })) === expected;
  } catch {
    return false;
  }
}
// Only the operator supplies paths. Bound reads even if a producer is still
// writing a file, and hash the binary incrementally without loading it all.
function read(path: string, limit: number, consume: (bytes: Buffer) => void) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd, { bigint: true });
    ok(info.isFile() && info.nlink === 1n && info.size > 0 && info.size <= limit);
    const chunk = Buffer.alloc(Math.min(MiB, Number(info.size)));
    let remaining = Number(info.size);
    while (remaining) {
      const n = readSync(fd, chunk, 0, Math.min(remaining, chunk.length), null);
      ok(n > 0);
      consume(chunk.subarray(0, n));
      remaining -= n;
    }
    const stamp = identity(info);
    ok(identity(fstatSync(fd, { bigint: true })) === stamp);
    return stamp;
  } finally {
    closeSync(fd);
  }
}
function bytes(path: string, limit: number) {
  const chunks: Buffer[] = [];
  read(path, limit, (chunk) => chunks.push(Buffer.from(chunk)));
  return Buffer.concat(chunks);
}
function inspect<T extends object>(file: string, run: () => T) {
  try {
    return { ...run(), status: "verified" as const };
  } catch (error) {
    if (error instanceof EvidenceError) return { status: error.status, fix: error.message };
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { status: "missing", fix: `Supply ${file} for this build.` };
    return {
      status: "invalid",
      fix: `Check the format, size and regular file requirements for ${file}.`,
    };
  }
}
export function releaseEvidence(
  policy: Release,
  trace: Trace,
  head: string,
  basePartial: boolean,
  trustFile?: string,
  directory?: string,
) {
  const root = realpathSync(checkoutRoot());
  let trust: Trust | undefined, bundle: string | undefined;
  let inputError: { status: "invalid"; fix: string } | undefined;
  if (trustFile && directory) {
    try {
      const trusted = external(trustFile, root, false);
      bundle = external(directory, root, true);
      ok(outside(bundle, trusted));
      trust = trustPolicy(bytes(trusted, 64 * 1024));
      ok(!policy.requirements.length || trust.keys.tests);
    } catch {
      bundle = undefined;
      trust = undefined;
      inputError = {
        status: "invalid",
        fix: "Check the external trust file, public keys, source, build parameters and separate evidence directory.",
      };
    }
  }
  let artifactStamp: string | undefined;
  const artifact = inspect("artifact", () => {
    if (inputError) throw new EvidenceError("unverified", inputError.fix);
    if (!bundle)
      throw new EvidenceError(
        "missing",
        "Supply the trusted policy and a separate release evidence directory.",
      );
    const hash = createHash("sha256");
    artifactStamp = read(join(bundle, "artifact"), 4096 * MiB, (b) => hash.update(b));
    return { sha256: hash.digest("hex") };
  });
  function claim<T extends object>(
    kind: keyof Trust["keys"],
    evaluate: (statement: ReturnType<typeof authenticate>, trust: Trust, digest: string) => T,
  ) {
    const file = `${kind}.json`;
    return inspect(file, () => {
      if (!bundle || !trust || !("sha256" in artifact))
        throw new EvidenceError(
          "unverified",
          `Supply the release artifact and trusted policy before checking ${file}.`,
        );
      const key = trust.keys[kind];
      ok(key);
      const data = bytes(join(bundle, file), 8 * MiB);
      const statement = authenticate(data, key, policy.artifact, artifact.sha256);
      return {
        signer: statement.signer,
        statementDigest: statement.statementDigest,
        envelopeDigest: sha256(data),
        ...evaluate(statement, trust, artifact.sha256),
      };
    });
  }
  const build = claim("provenance", (s, t) => provenance(s, t, head));
  const sbom = claim("sbom", (s, _t, digest) => inventory(s, digest, policy.sbom));
  let passed: Set<string> | undefined;
  const tests = policy.requirements.length
    ? claim("tests", (s, t) => {
        passed = testResults(s, t, head);
        return { format: "in-toto test-result v0.1", commit: head };
      })
    : undefined;
  // Recheck the staged path after all statement reads, including atomic renames
  // that would leave the original open descriptor unchanged.
  const changed = !!(
    bundle &&
    artifactStamp &&
    !stillStaged(join(bundle, "artifact"), artifactStamp)
  );
  const requirements = trace.report(passed, basePartial, !changed && build.status === "verified");
  const verified = requirements.filter((r) => r.status === "verified").length;
  return {
    version: 1,
    checkedAt: new Date().toISOString(),
    method: "DSSE v1 / Ed25519 / SHA-256",
    trust: inputError,
    trustDigest: trust?.digest,
    source: trust?.source,
    artifact: changed
      ? {
          name: policy.artifact,
          status: "changed",
          fix: "Stage immutable artifact bytes and rerun verification.",
        }
      : {
          name: policy.artifact,
          ...artifact,
          status: artifact.status === "verified" ? "hashed" : artifact.status,
        },
    provenance: build,
    sbom,
    tests,
    requirements,
    coverage: { required: requirements.length, verified },
    complete:
      !changed &&
      build.status === "verified" &&
      sbom.status === "verified" &&
      verified === requirements.length,
  };
}

export function validateJournalPath(path: string, directory: string) {
  ok(isAbsolute(path) && path === resolve(path));
  const parent = realpathSync(dirname(path));
  ok(outside(realpathSync(checkoutRoot()), parent) && outside(realpathSync(directory), parent));
}

export async function checkpointRelease(
  path: string,
  repo: string,
  directory: string,
  evidence: ReturnType<typeof releaseEvidence>,
  report: Scan,
  accepted: boolean,
) {
  ok(evidence.source && evidence.trustDigest);
  validateJournalPath(path, directory);
  const { journal } = await import("./history.ts");
  const log = journal(path, [repo], true);
  try {
    const { artifact, checkedAt, trustDigest } = evidence;
    const current =
      accepted && evidence.complete && "sha256" in artifact
        ? {
            checkedAt,
            trustDigest,
            sha256: artifact.sha256,
            commit: report.commit,
            policyDigest: report.policyDigest,
            evidenceDigest: digest(evidence),
          }
        : undefined;
    const result = log.checkpoint(repo, digest([evidence.source, artifact.name]), current);
    if (current && !result.recorded)
      return {
        ...result,
        status: "conflict",
        fix: "A checkpoint with an equal or later verification time already exists. Check the clock and retry.",
      };
    return result;
  } finally {
    log.close();
  }
}
