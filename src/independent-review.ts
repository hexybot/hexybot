import { object, requireValue as ok, positiveId } from "./github/rest.ts";
import { rawFile } from "./github.ts";
import { analyze } from "./quality/index.ts";

type Review = { event: "REQUEST_CHANGES"; body: string; commit_id: string };

export async function independentReview(input: {
  repo: string;
  repoId: number;
  branch: string;
  pr: number;
  head: string;
  author: number;
  reviewer: number;
  paths: string[];
  read: (path: string) => Promise<{ data: unknown; next: boolean }>;
  submit: (review: Review) => Promise<unknown>;
}) {
  const { repo, repoId, branch, pr, head, author, reviewer, paths, read, submit } = input;
  ok(
    /^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo) &&
      positiveId(repoId) &&
      positiveId(pr) &&
      positiveId(author) &&
      positiveId(reviewer) &&
      author !== reviewer &&
      /^[a-f0-9]{40}$/.test(head),
  );
  const target = `/repos/${repo}/pulls/${pr}`;
  const current = async () => {
    const pull = object((await read(target)).data);
    const source = object(pull.head);
    const base = object(pull.base);
    const user = object(pull.user);
    return (
      pull.number === pr &&
      pull.state === "open" &&
      pull.draft === true &&
      user.type === "Bot" &&
      user.id === author &&
      source.sha === head &&
      /^hexybot\/draft-[a-f0-9]{32}$/.test(String(source.ref)) &&
      object(source.repo).id === repoId &&
      base.ref === branch &&
      object(base.repo).id === repoId
    );
  };
  if (!(await current())) return false;
  const files = await read(`${target}/files?per_page=100`);
  if (files.next || !Array.isArray(files.data)) return false;
  const scoped = files.data.map(rawFile).filter(({ path }) => paths.includes(path));
  const result = await analyze(scoped);
  if (!result.coverage.complete || !result.findings.length || result.findings.length > 3)
    return false;

  const reviews = await read(`${target}/reviews?per_page=100`);
  if (
    reviews.next ||
    !Array.isArray(reviews.data) ||
    reviews.data.some((entry) => {
      const review = object(entry);
      return review.user && object(review.user).id === reviewer && review.commit_id === head;
    })
  )
    return false;
  if (!(await current())) return false;

  const body = result.findings
    .map(({ path, line, title, suggestion }) => `${path}:${line} — ${title}. ${suggestion}`)
    .join("\n");
  const submitted = object(await submit({ event: "REQUEST_CHANGES", commit_id: head, body }));
  ok(
    submitted.commit_id === head &&
      submitted.state === "CHANGES_REQUESTED" &&
      object(submitted.user).id === reviewer,
  );
  return true;
}
