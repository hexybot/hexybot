import { setTimeout as delay } from "node:timers/promises";
import { appSlug } from "./app-identity.ts";
import { summaryMarkdown, withSummary } from "./change-summary.ts";
import { repositoryPolicy } from "./compliance/github.ts";
import {
  instructionOverride,
  protectedPath,
  type RawFile,
  type ReviewFeedback,
  riskyText,
  type Snapshot,
} from "./core.ts";
import { gitHash, sourceText } from "./drafts/tree.ts";
import type { InlineComment } from "./findings.ts";
import { type PeerGrant, permittedPeer } from "./github/peers.ts";
import {
  GitHubStatusError,
  object,
  positiveId,
  Rest,
  requireValue,
  sameName,
} from "./github/rest.ts";
import { completeCoverage, reviewByteLimit, reviewFrame } from "./github/review-body.ts";
import { reviewName } from "./profiles.ts";
import { context as graphScope } from "./quality/graph.ts";
import { selectHints } from "./quality/hints.ts";
import { RejectedContent } from "./security-scan.ts";

export type Context = {
  prSummary?: boolean;
  peer?: PeerGrant;
  automatic?: boolean;
  reviewFailure?: boolean;
  since?: string;
  access?: (pull: Record<string, unknown>) => Promise<string>;
  profile?: string;
  inlineBotId?: number;
  handle?: boolean;
  repo: string;
  actor: string;
  triggeringActor: string;
  event: unknown;
};
export type Authorization = {
  authority?: string;
  number: number;
  head: string;
  base: string;
  commentId: number;
};

const maxFiles = 100;
const pageSize = 100;
const maxCommentPages = 10;

function repositoryPath(repo: string): string {
  requireValue(/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo));
  const name = repo.split("/")[1];
  requireValue(name !== "." && name !== "..");
  return `/repos/${repo}`;
}

function human(user: Record<string, unknown>, login: string): boolean {
  return user.type === "User" && sameName(user.login, login) && positiveId(user.id);
}

export function sameAuthorization(first: Authorization, second: Authorization): boolean {
  return (
    first.authority === second.authority &&
    first.number === second.number &&
    first.commentId === second.commentId &&
    first.head === second.head &&
    first.base === second.base
  );
}

function sha(value: unknown): value is string {
  return typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function rawFile(value: unknown): RawFile {
  const file = object(value);
  requireValue(
    typeof file.filename === "string" &&
      file.filename.length > 0 &&
      (file.previous_filename === undefined || typeof file.previous_filename === "string") &&
      (file.patch === undefined || typeof file.patch === "string") &&
      count(file.additions) &&
      count(file.deletions),
  );
  return {
    path: file.filename,
    additions: file.additions,
    deletions: file.deletions,
    ...(file.previous_filename !== undefined && { previousPath: file.previous_filename }),
    ...(file.patch !== undefined && { patch: file.patch }),
  };
}

export class ReviewAuthorizationError extends Error {
  constructor(check: string) {
    super(`GitHub review request is not authorized. Check ${check}.`);
  }
}

export class GitHub {
  private readonly rest: Rest;
  private readonly request: typeof fetch;
  private readonly receiptAppId?: number;
  private readonly app?: { id: number; token: () => Promise<string> };

  constructor(
    token: string,
    privateRequest: typeof fetch = fetch,
    app?: { id: number; token: () => Promise<string> },
    receiptAppId = app?.id,
  ) {
    this.request = privateRequest;
    this.app = app;
    this.receiptAppId = receiptAppId;
    this.rest = new Rest(token, privateRequest);
  }

  async authorize(ctx: Context): Promise<Authorization> {
    let check = "event identity";
    try {
      const path = repositoryPath(ctx.repo);
      const event = object(ctx.event);
      const repo = object(event.repository);
      const sender = object(event.sender);
      const peer = permittedPeer(sender, ctx.actor, ctx.peer);
      requireValue(
        (peer || human(sender, ctx.actor)) &&
          sameName(repo.full_name, ctx.repo) &&
          positiveId(repo.id),
      );
      check = "requester permission";
      if (peer) {
        const command = object(event.comment).body;
        requireValue(
          !ctx.automatic &&
            sameName(ctx.triggeringActor, ctx.actor) &&
            (command === `@${appSlug} review` || command === `/${appSlug} review`),
        );
      } else {
        for (const actor of new Set([ctx.actor.toLowerCase(), ctx.triggeringActor.toLowerCase()])) {
          requireValue(/^[a-z0-9-]+$/.test(actor));
          const { data } = await this.rest.json(`${path}/collaborators/${actor}/permission`);
          const permission = object(data);
          const user = object(permission.user);
          requireValue(
            human(user, actor) &&
              (actor !== ctx.actor.toLowerCase() || user.id === sender.id) &&
              (permission.permission === "admin" || permission.permission === "write"),
          );
        }
      }

      check = "automatic event";
      if (ctx.automatic) {
        const pr = object(event.pull_request);
        requireValue(
          ["opened", "ready_for_review", "synchronize"].includes(String(event.action)) &&
            positiveId(pr.number) &&
            pr.draft === false,
        );
        const number = pr.number;
        const expectedHead = object(pr.head).sha;
        const expectedBase = object(pr.base).sha;
        requireValue(sha(expectedHead) && sha(expectedBase));
        const readReady = async () => {
          check = "pull request metadata";
          const live = await this.pull(ctx, number);
          check = "pull request draft state";
          requireValue(live.raw.draft === false);
          return live;
        };
        let pull = await readReady();
        // A push event can arrive before the REST view catches up. Never
        // follow a new revision or retry an identity or readiness failure.
        if (pull.head !== expectedHead || pull.base !== expectedBase) {
          await delay(750);
          pull = await readReady();
        }
        check = "pull request head revision";
        requireValue(pull.head === expectedHead);
        check = "pull request base revision";
        requireValue(pull.base === expectedBase);
        check = "repository policy and workflow revision";
        return {
          number: pr.number,
          commentId: 0,
          head: pull.head,
          base: pull.base,
          ...(ctx.access ? { authority: await ctx.access(pull.raw) } : {}),
        };
      }
      check = "command event";
      const issue = object(event.issue);
      const comment = object(event.comment);
      const author = object(comment.user);
      const matches = (user: Record<string, unknown>) =>
        user.id === sender.id &&
        (peer ? permittedPeer(user, ctx.actor, ctx.peer) : human(user, ctx.actor));

      requireValue(
        event.action === "created" &&
          sameName(repo.full_name, ctx.repo) &&
          positiveId(repo.id) &&
          positiveId(issue.number) &&
          object(issue.pull_request) &&
          positiveId(comment.id) &&
          reviewName(comment.body) === (ctx.profile ?? "default") &&
          matches(author) &&
          typeof comment.created_at === "string" &&
          comment.created_at.length > 0 &&
          comment.created_at === comment.updated_at,
      );

      check = "live command";
      const { data } = await this.rest.json(`${path}/issues/comments/${comment.id}`);
      const current = object(data);
      const currentAuthor = object(current.user);
      requireValue(
        current.id === comment.id &&
          current.body === comment.body &&
          current.created_at === comment.created_at &&
          current.updated_at === comment.created_at &&
          matches(currentAuthor) &&
          sameName(current.issue_url, `https://api.github.com${path}/issues/${issue.number}`),
      );
      check = "pull request revision";
      const pull = await this.pull(ctx, issue.number);
      check = "repository policy and workflow revision";
      return {
        number: issue.number,
        commentId: comment.id,
        head: pull.head,
        base: pull.base,
        ...(ctx.access ? { authority: await ctx.access(pull.raw) } : {}),
      };
    } catch (error) {
      if (error instanceof GitHubStatusError)
        throw new GitHubStatusError(error.status, "authorization read");
      throw new ReviewAuthorizationError(check);
    }
  }

  private async pull(ctx: Context, number: number) {
    requireValue(positiveId(number));
    const { data, etag } = await this.rest.json(`${repositoryPath(ctx.repo)}/pulls/${number}`);
    const pull = object(data);
    const head = object(pull.head);
    const base = object(pull.base);
    const headRepo = object(head.repo);
    const baseRepo = object(base.repo);
    const repoId = object(object(ctx.event).repository).id;
    requireValue(
      positiveId(repoId) &&
        pull.number === number &&
        pull.state === "open" &&
        headRepo.id === repoId &&
        baseRepo.id === repoId &&
        sameName(headRepo.full_name, ctx.repo) &&
        sameName(baseRepo.full_name, ctx.repo) &&
        typeof baseRepo.default_branch === "string" &&
        baseRepo.default_branch.length > 0 &&
        base.ref === baseRepo.default_branch &&
        sha(head.sha) &&
        sha(base.sha) &&
        count(pull.changed_files),
    );
    return { head: head.sha, base: base.sha, count: pull.changed_files, raw: pull, etag };
  }

  async files(ctx: Context, auth: Authorization): Promise<RawFile[]> {
    const before = await this.pull(ctx, auth.number);
    requireValue(
      before.head === auth.head && before.base === auth.base && before.count <= maxFiles,
    );
    const path = `${repositoryPath(ctx.repo)}/pulls/${auth.number}/files?per_page=${maxFiles}&page=1`;
    const { data, next } = await this.rest.json(path);
    requireValue(Array.isArray(data) && !next && data.length === before.count);
    const files = data.map(rawFile);
    requireValue(new Set(files.map((file) => file.path)).size === files.length);
    const after = await this.pull(ctx, auth.number);
    requireValue(
      after.head === auth.head && after.base === auth.base && after.count === before.count,
    );
    delete ctx.since;
    if (ctx.automatic) {
      const event = object(ctx.event);
      const previous = event.before;
      if (event.action === "synchronize" && sha(previous) && previous !== auth.head) {
        const root = repositoryPath(ctx.repo);
        const marker = `<!-- hexybot-review:0:${previous}:${auth.base} -->`;
        const coverage = `${completeCoverage}\n\n${marker}`;
        const reviewed =
          (await this.alreadyPublished(`${root}/issues/${auth.number}/comments`, coverage)) ||
          (ctx.inlineBotId &&
            (await this.alreadyPublished(`${root}/pulls/${auth.number}/reviews`, coverage, {
              bot: ctx.inlineBotId,
              head: previous,
            })));
        if (reviewed) {
          const comparison = object(
            (await this.rest.json(`${root}/compare/${previous}...${auth.head}?per_page=1`)).data,
          );
          if (
            comparison.status === "ahead" &&
            Array.isArray(comparison.files) &&
            comparison.files.length < 300
          ) {
            const changed = new Set(
              comparison.files.map((item) => {
                const name = object(item).filename;
                requireValue(typeof name === "string");
                return name;
              }),
            );
            ctx.since = previous;
            return files.filter((file) => changed.has(file.path));
          }
        }
      }
    }
    return files;
  }

  async reviewFeedback(ctx: Context, auth: Authorization, input: Snapshot) {
    const [owner, name] = ctx.repo.split("/");
    const query = `query($owner:String!,$name:String!,$number:Int!){
      repository(owner:$owner,name:$name){pullRequest(number:$number){
        headRefOid baseRefOid
        comments(last:12){nodes{body bodyText isMinimized}}
        reviews(last:12){nodes{body bodyText state commit{oid}}}
        reviewThreads(last:12){nodes{path line diffSide isResolved isOutdated
          comments(last:3){nodes{body bodyText isMinimized state}}
        }}
      }}
    }`;
    const { data } = await this.rest.json(
      "/graphql",
      { query, variables: { owner, name, number: auth.number } },
      AbortSignal.timeout(2_000),
    );
    const response = object(data);
    const pull = object(object(object(response.data).repository).pullRequest);
    if (pull.headRefOid !== auth.head || pull.baseRefOid !== auth.base) return [];

    function newest(connection: unknown) {
      const nodes = (connection as { nodes?: unknown } | null)?.nodes;
      return Array.isArray(nodes)
        ? nodes
            .slice(-12)
            .reverse()
            .flatMap((node) =>
              node && typeof node === "object" && !Array.isArray(node) ? [object(node)] : [],
            )
        : [];
    }
    const feedback: ReviewFeedback[] = [];
    const seen = new Set<string>();
    function add(item: Record<string, unknown>, anchor?: { path: string; line: number }) {
      const { body: markdown, bodyText } = item;
      if (
        typeof markdown !== "string" ||
        typeof bodyText !== "string" ||
        /<!-- hexybot-(?:review|finding|topic|reply|progress):/i.test(markdown) ||
        riskyText.test(markdown) ||
        riskyText.test(bodyText)
      )
        return false;
      // GitHub renders the Markdown. Preserve visible literal syntax as escaped text.
      const visibleText = bodyText.replaceAll("<!--", "&lt;!--");
      if (instructionOverride(visibleText)) return false;
      const body = visibleText.replace(/\s+/g, " ").trim().slice(0, 450);
      const key = JSON.stringify([body, anchor?.path, anchor?.line]);
      if (!body || seen.has(key)) return false;
      seen.add(key);
      feedback.push({ body, ...anchor });
      return true;
    }

    for (const thread of newest(pull.reviewThreads)) {
      const { path, line } = thread;
      if (
        thread.isResolved !== false ||
        thread.isOutdated !== false ||
        thread.diffSide !== "RIGHT" ||
        typeof path !== "string" ||
        !positiveId(line) ||
        !input.files.some((file) => file.path === path && file.lines.includes(line))
      )
        continue;
      for (const comment of newest(thread.comments)) {
        if (comment.isMinimized === false && comment.state === "SUBMITTED")
          add(comment, { path, line });
        if (feedback.length === 4) break;
      }
      if (feedback.length === 4) break;
    }
    let summaries = 0;
    for (const review of newest(pull.reviews)) {
      if (
        ["APPROVED", "CHANGES_REQUESTED", "COMMENTED"].includes(String(review.state)) &&
        review.commit &&
        object(review.commit).oid === auth.head &&
        add(review)
      )
        summaries++;
      if (summaries === 2) break;
    }
    let comments = 0;
    for (const comment of newest(pull.comments)) {
      if (comment.isMinimized === false && add(comment)) comments++;
      if (comments === 2) break;
    }
    return feedback;
  }

  async reviewHints(
    ctx: Context,
    auth: Authorization,
    raw: RawFile[],
    input: Snapshot,
    profile: unknown,
    includeExcerpt = false,
  ) {
    const config = object(profile);
    const repoId = object(object(ctx.event).repository).id;
    requireValue(positiveId(repoId) && config.repositoryId === repoId && config.repo === ctx.repo);
    const root = repositoryPath(ctx.repo);
    const read = async (path: string) => object((await this.rest.json(root + path)).data);
    let map = config.map;
    if (config.blob !== undefined) {
      requireValue(sha(config.blob));
      const response = await read(`/git/blobs/${config.blob}`);
      requireValue(
        response.sha === config.blob &&
          response.encoding === "base64" &&
          typeof response.content === "string" &&
          response.content.length <= 1500000,
      );
      map = JSON.parse(Buffer.from(response.content, "base64").toString("utf8"));
    }
    const hints = await selectHints(input, raw, profile, map, async () => {
      const comparison = await read(`/compare/${auth.base}...${auth.head}?per_page=1`);
      const tree = object(object(object(comparison.merge_base_commit).commit).tree).sha;
      requireValue(sha(tree));
      if (tree === object(config.scope).tree) return { tree };
      const response = await read(`/git/trees/${tree}?recursive=1`);
      requireValue(
        response.sha === tree && response.truncated === false && Array.isArray(response.tree),
      );
      const blobs = new Map<string, string>();
      for (const entry of response.tree) {
        const item = object(entry);
        if (
          item.type === "blob" &&
          (item.mode === "100644" || item.mode === "100755") &&
          sha(item.sha) &&
          typeof item.path === "string"
        )
          blobs.set(item.path, item.sha);
      }
      return { tree, blobs };
    });
    const hint = hints?.[0];
    if (!includeExcerpt || !hints || !hint || protectedPath(hint.callerPath)) return hints;
    try {
      const { approved } = graphScope(config.scope);
      const pathIndex = [...approved].sort().indexOf(hint.callerPath);
      const { contents } = object(map);
      if (typeof contents !== "string") return hints;
      const indexed = object(JSON.parse(contents)).blobs;
      const expected: unknown = Array.isArray(indexed) ? indexed[pathIndex] : undefined;
      if (!sha(expected)) return hints;
      const path = hint.callerPath.split("/").map(encodeURIComponent).join("/");
      const result = await read(`/contents/${path}?ref=${auth.head}`);
      if (
        result.type !== "file" ||
        result.path !== hint.callerPath ||
        result.encoding !== "base64" ||
        result.sha !== expected ||
        typeof result.content !== "string" ||
        result.content.length > 45000
      )
        return hints;
      const bytes = Buffer.from(result.content, "base64");
      if (
        bytes.length > 32768 ||
        gitHash("blob", bytes, expected.length === 64 ? "sha256" : "sha1") !== expected
      )
        return hints;
      const text = sourceText(bytes);
      if (riskyText.test(text) || instructionOverride(text)) return hints;
      const lines = text.split("\n");
      if (hint.line < 1 || hint.line > lines.length) return hints;
      const start = Math.max(1, hint.line - 3);
      const content = lines.slice(start - 1, hint.line + 3).join("\n");
      if (!content.trim() || Buffer.byteLength(content) > 1200) return hints;
      const withExcerpt = [{ ...hint, excerpt: { start, content } }, ...hints.slice(1)];
      return Buffer.byteLength(JSON.stringify(withExcerpt)) <= 2048 ? withExcerpt : hints;
    } catch {
      return hints;
    }
  }

  async compliance(ctx: Context, auth: Authorization) {
    return repositoryPolicy(
      async (path) => object((await this.rest.json(repositoryPath(ctx.repo) + path)).data),
      auth.base,
    );
  }

  async compareReviewWorkflow(
    ctx: Context,
    auth: Authorization,
  ): Promise<"pins" | "other" | "unavailable"> {
    const path = ".github/workflows/hexybot.yml";
    const read = async (ref: string) => {
      requireValue(sha(ref));
      const file = object(
        (await this.rest.json(`${repositoryPath(ctx.repo)}/contents/${path}?ref=${ref}`)).data,
      );
      requireValue(
        file.type === "file" &&
          file.path === path &&
          file.encoding === "base64" &&
          typeof file.content === "string" &&
          file.content.length <= 96000,
      );
      const bytes = Buffer.from(file.content, "base64");
      requireValue(bytes.length === file.size && bytes.length <= 65536);
      return bytes.toString("latin1");
    };
    try {
      // Compare bytes without interpreting YAML or evaluating expressions.
      const before = await read(auth.base);
      const after = await read(auth.head);
      const pin = /^ {8}uses: hexybot\/hexybot@([0-9a-f]{40})$/m;
      const oldSha = pin.exec(before)?.[1];
      const newSha = pin.exec(after)?.[1];
      if (!oldSha || !newSha || oldSha === newSha) return "other";
      let actions = 0,
        refs = 0,
        mixed = false;
      const expected = before.replace(
        /^( {8}uses: hexybot\/hexybot@| {10}repository: hexybot\/hexybot\n {10}ref: )([0-9a-f]{40})$/gm,
        (line, prefix: string, value: string) => {
          if (value !== oldSha) {
            mixed = true;
            return line;
          }
          if (prefix.includes("uses:")) actions++;
          else refs++;
          return prefix + newSha;
        },
      );
      return !mixed && (actions === 4 || actions === 6) && refs === 2 && expected === after
        ? "pins"
        : "other";
    } catch {
      return "unavailable";
    }
  }

  async nodeMajor(ctx: Context, auth: Authorization): Promise<number | undefined> {
    try {
      const { data } = await this.rest.json(
        `${repositoryPath(ctx.repo)}/contents/.node-version?ref=${auth.base}`,
      );
      const file = object(data);
      if (
        file.encoding !== "base64" ||
        typeof file.content !== "string" ||
        file.content.length > 128
      )
        return;
      const major = /^v?(\d{1,3})(?:\.\d+){0,2}$/.exec(
        Buffer.from(file.content, "base64").toString("utf8").trim(),
      )?.[1];
      return major ? Number(major) : undefined;
    } catch (error) {
      if (error instanceof GitHubStatusError && error.status === 404) return;
      throw error;
    }
  }

  private async alreadyPublished(
    path: string,
    marker: string,
    review?: { bot: number; head: string },
  ): Promise<boolean> {
    for (let page = 1; page <= maxCommentPages; page++) {
      const { data, next } = await this.rest.json(`${path}?per_page=${pageSize}&page=${page}`);
      requireValue(Array.isArray(data) && data.length <= pageSize);
      for (const value of data) {
        const comment = object(value);
        if (!comment.user) continue;
        const user = object(comment.user);
        if (
          (review
            ? user.id === review.bot &&
              comment.commit_id === review.head &&
              comment.state === "COMMENTED"
            : user.login === "github-actions[bot]" ||
              (this.receiptAppId &&
                comment.performed_via_github_app &&
                object(comment.performed_via_github_app).id === this.receiptAppId)) &&
          user.type === "Bot" &&
          typeof comment.body === "string" &&
          comment.body.endsWith(`\n\n${marker}`)
        ) {
          return true;
        }
      }
      if (!next && data.length < pageSize) return false;
      requireValue(data.length === pageSize);
    }
    throw new Error("GitHub comment listing exceeded its limit.");
  }

  async threadHistory(ctx: Context, auth: Authorization) {
    if (!ctx.automatic || !positiveId(ctx.inlineBotId)) return;
    const history = new Map<string, boolean>();
    if (object(ctx.event).action !== "synchronize") return history;
    const [owner, name] = ctx.repo.split("/");
    const query = `query($owner:String!,$name:String!,$number:Int!,$after:String){
      repository(owner:$owner,name:$name){ pullRequest(number:$number){
        headRefOid baseRefOid reviewThreads(first:50,after:$after){
          pageInfo{hasNextPage endCursor}
          nodes{path line isOutdated isResolved diffSide
            comments(first:1){nodes{author{... on Bot{databaseId}} body}}
          }
        }
      }}
    }`;
    let after: string | null = null;
    for (let page = 0; page < maxCommentPages; page++) {
      const response = object(
        (
          await this.rest.json("/graphql", {
            query,
            variables: { owner, name, number: auth.number, after },
          })
        ).data,
      );
      requireValue(!response.errors);
      const pr = object(object(object(response.data).repository).pullRequest);
      requireValue(pr.headRefOid === auth.head && pr.baseRefOid === auth.base);
      const threads = object(pr.reviewThreads);
      requireValue(Array.isArray(threads.nodes) && threads.nodes.length <= 50);
      for (const value of threads.nodes) {
        const t = object(value);
        if (
          typeof t.isOutdated !== "boolean" ||
          t.diffSide !== "RIGHT" ||
          (!t.isOutdated && !positiveId(t.line)) ||
          typeof t.path !== "string" ||
          typeof t.isResolved !== "boolean"
        )
          continue;
        const nodes = object(t.comments).nodes;
        if (!Array.isArray(nodes) || !nodes[0]) continue;
        const root = object(nodes[0]);
        if (
          !root.author ||
          object(root.author).databaseId !== ctx.inlineBotId ||
          typeof root.body !== "string"
        )
          continue;
        for (const match of root.body.matchAll(/^<!-- hexybot-topic:([a-f0-9]{64}) -->$/gm)) {
          const key = JSON.stringify([
            t.path,
            t.isOutdated ? "outdated" : t.line,
            "topic",
            match[1],
          ]);
          history.set(key, t.isResolved && history.get(key) !== false);
        }
        if (t.isOutdated) continue;
        for (const match of root.body.matchAll(/^<!-- hexybot-finding:([a-f0-9]{64}) -->$/gm)) {
          const key = JSON.stringify([t.path, t.line, match[1]]);
          history.set(key, t.isResolved && history.get(key) !== false);
        }
      }
      const info = object(threads.pageInfo);
      if (info.hasNextPage === false) return history;
      requireValue(
        info.hasNextPage === true && typeof info.endCursor === "string" && info.endCursor !== after,
      );
      after = info.endCursor;
    }
    // Keep coverage when the bounded history is incomplete.
    return new Map<string, boolean>();
  }

  async publish(
    ctx: Context,
    auth: Authorization,
    body: string,
    comments?: InlineComment[],
    fullCoverage = false,
    changes?: unknown,
  ): Promise<void> {
    requireValue(sameAuthorization(await this.authorize(ctx), auth));
    let target: { bot: number; head: string } | undefined;
    if (comments?.length) {
      requireValue(
        this.app &&
          positiveId(ctx.inlineBotId) &&
          comments.length <= 3 &&
          comments.every(
            (c) =>
              c.side === "RIGHT" &&
              positiveId(c.line) &&
              c.body.length > 0 &&
              Buffer.byteLength(c.body) <= reviewByteLimit,
          ),
      );
      target = { bot: ctx.inlineBotId, head: auth.head };
    }
    const path =
      repositoryPath(ctx.repo) +
      (target ? `/pulls/${auth.number}/reviews` : `/issues/${auth.number}/comments`);
    const sender = object(object(ctx.event).sender);
    const peer = permittedPeer(sender, ctx.actor, ctx.peer);
    const requestId = peer ? `peer-${sender.id}` : auth.commentId;
    const { marker, prefix, suffix } = reviewFrame(ctx, auth, requestId, fullCoverage);
    if (await this.alreadyPublished(path, marker, target)) return;
    // On replay, changed thread state can move the same review between surfaces.
    if ((ctx.automatic || peer) && ctx.inlineBotId) {
      const root = repositoryPath(ctx.repo);
      if (
        target
          ? await this.alreadyPublished(`${root}/issues/${auth.number}/comments`, marker)
          : await this.alreadyPublished(`${root}/pulls/${auth.number}/reviews`, marker, {
              bot: ctx.inlineBotId,
              head: auth.head,
            })
      )
        return;
    }
    requireValue(sameAuthorization(await this.authorize(ctx), auth));
    const markedBody = prefix + body + suffix;
    requireValue(Buffer.byteLength(markedBody, "utf8") <= reviewByteLimit);
    const writer = this.app ? new Rest(await this.app.token(), this.request) : this.rest;
    try {
      const { data } = await writer.json(
        path,
        target
          ? { body: markedBody, commit_id: auth.head, event: "COMMENT", comments }
          : { body: markedBody },
      );
      if (target)
        requireValue(
          object(data).commit_id === auth.head &&
            object(data).state === "COMMENTED" &&
            object(object(data).user).id === target.bot,
        );
      requireValue(positiveId(object(data).id));
    } catch (error) {
      if (error instanceof RejectedContent) throw error;
      if (!(await this.alreadyPublished(path, marker, target))) {
        if (error instanceof GitHubStatusError) throw error;
        throw new Error("GitHub review publication could not be confirmed.");
      }
    }

    // Only automatic reviews of the whole PR may update its description.
    // Keep the published review even if this optional follow-up fails.
    if (this.app && ctx.prSummary && ctx.automatic && !ctx.since) {
      const summary = summaryMarkdown(changes);
      if (!summary) return;
      try {
        const original = (await this.pull(ctx, auth.number)).raw.body;
        const updated = withSummary(original, summary, ctx.repo, auth.head, fullCoverage);
        if (!updated || !sameAuthorization(await this.authorize(ctx), auth)) return;
        const live = await this.pull(ctx, auth.number);
        if (
          live.head !== auth.head ||
          live.base !== auth.base ||
          live.raw.draft !== false ||
          live.raw.body !== original
        )
          return;
        await writer.json(
          repositoryPath(ctx.repo) + "/pulls/" + auth.number,
          { body: updated },
          AbortSignal.timeout(5000),
          "PATCH",
          live.etag,
        );
      } catch {
        console.warn("Could not update the optional PR description summary.");
      }
    }
  }
}
