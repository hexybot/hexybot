import { appPattern } from "../app-identity.ts";
import { digest, instructionOverride, riskyText, unsafeChar } from "../core.ts";
import { object, requireValue as ok, positiveId, sameName } from "./rest.ts";

export function conversationPolicy(value: unknown) {
  const config = object(value);
  const { bot, inline = false } = config;
  ok(
    Object.keys(config).every((key) => key === "bot" || key === "inline") &&
      positiveId(bot) &&
      typeof inline === "boolean",
  );
  return { bot, inline };
}
export type ConversationPolicy = ReturnType<typeof conversationPolicy>;

const reserved = appPattern(
  /^@hexybot\s+(?:secondopinion|review|handle|triage|ask|plan|implement(?:-plan)?|fix|ci|dependencies|upstream-port|approve(?:-original)?|reject|answer|cancel|code-fix|security-update|takeover|merge|deploy)\b/i,
);
const greeting = appPattern(
  /^(?:(?:hey|hi|hello|thanks|thank you)[,\s]+)?(@?hexybot)(?:\[bot\])?(?=[\s,:!?]|$)[\s,:-]*/i,
);
const trailing = appPattern(/[,\s]+(@hexybot)(?:\[bot\])?[?!.\s]*$/i);
const followUp =
  /^(?:but |and |so )?(?:why(?: not| is that)?|how(?: so| come)?|what do you mean|can you (?:explain|elaborate|clarify)|could you (?:explain|elaborate|clarify))\s*[?!.]*$/i;
const continuation =
  /^(?:(?:but|and|so) (?:the|that|this|what|how|why|if)\b|(?:can|could|would) you\b|(?:what|how) (?:about|if|would you|do you|did you)\b|(?:does|would|is|could|can) (?:that|this|it)\b|(?:that|this) (?:isn[’']t|seems|looks|already)\b)/i;
const questionStart =
  /^(?:why|what|when|where|which|who|how|is|are|does|do|did|can|could|would|should|please|explain|clarify|elaborate|help|show|tell|walk|summarize|suggest|compare|check|reconsider)\b/i;

// Only the speaker's own prose can invite a response. Quoted words are
// evidence to verify against GitHub, never a command or a model instruction.
export function invitation(body: string, inline: boolean) {
  if (
    body.length > 4096 ||
    riskyText.test(body) ||
    unsafeChar.test(body.replace(/[\r\n]/g, "")) ||
    /<!--|^\s*(?:`{3}|~{3})|^ {4}\S/m.test(body)
  )
    return;
  const quotes: string[] = [],
    lines: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const quoted = /^ {0,3}>\s?(.*)$/.exec(line);
    if (quoted) quotes.push(quoted[1] ?? "");
    else lines.push(line);
  }
  const text = lines.join(" ").trim();
  if (reserved.test(text) || /^\//.test(text)) return;
  const address = greeting.exec(text) ?? trailing.exec(text);
  if (
    address &&
    !address[1]?.startsWith("@") &&
    appPattern(
      /^hexybot\s+(?:said|says|thinks|suggests|has|was|is|should|would|can(?! you))\b/i,
    ).test(text)
  )
    return;
  const question = (address ? text.replace(address[0], "") : text).trim();
  if (
    !question ||
    question.length > 600 ||
    !/\p{L}/u.test(question) ||
    question.includes("@") ||
    instructionOverride(question) ||
    /\b(?:no (?:reply|response) (?:needed|required)|no need to (?:reply|respond)|(?:do not|don['’]t) (?:reply|respond))\b/i.test(
      question,
    ) ||
    /^(?:thanks?(?: you)?|thank you)(?: (?:for|a lot|so much)\b[^?]*)?[.!,\s]*$/i.test(question) ||
    /^(?:ok(?:ay)?|got it|lgtm|agreed|never mind)[.!,\s]*$/i.test(question)
  )
    return;
  const quote = quotes.join(" ").trim();
  const short = followUp.test(question) || continuation.test(question);
  if (!address && !quote && !inline && !short) return;
  if (
    !short &&
    !questionStart.test(question) &&
    !/[?？]\s*$/.test(text) &&
    !address?.[1]?.startsWith("@")
  )
    return;
  return { question, quote, direct: !!address };
}

export const topicVersion = (item: Record<string, unknown>) =>
  digest([item.id, item.title, item.body, object(item.user).id]);

export function conversationRequest(
  event: string,
  data: Record<string, unknown>,
  scope: { repo: string; repoId: number; owners?: number[]; conversation: ConversationPolicy },
) {
  const { conversation: policy } = scope;
  const inline = event === "pull_request_review_comment";
  if (
    data.action !== "created" ||
    (inline ? !policy.inline : event !== "issue_comment") ||
    !data.sender
  )
    return;
  const repository = object(data.repository),
    item = object(inline ? data.pull_request : data.issue);
  const comment = object(data.comment),
    user = object(comment.user),
    sender = object(data.sender);
  const { login, id } = user;
  if (
    repository.id !== scope.repoId ||
    !sameName(repository.full_name, scope.repo) ||
    !positiveId(item.number) ||
    !positiveId(item.id) ||
    item.state !== "open" ||
    item.locked === true ||
    !positiveId(comment.id) ||
    typeof comment.body !== "string" ||
    typeof comment.created_at !== "string" ||
    !Number.isFinite(Date.parse(comment.created_at)) ||
    comment.created_at !== comment.updated_at ||
    !positiveId(id) ||
    id === policy.bot ||
    sender.id !== id ||
    sender.type !== user.type ||
    typeof login !== "string" ||
    !sameName(sender.login, login) ||
    user.type !== "User" ||
    !/^[\w-]+$/.test(login) ||
    (scope.owners && !scope.owners.includes(id)) ||
    !invitation(comment.body, inline)
  )
    return;
  const thread = inline ? (comment.in_reply_to_id ?? comment.id) : undefined;
  if (thread !== undefined && !positiveId(thread)) return;
  return {
    number: item.number,
    version: topicVersion(item),
    pull: inline || !!item.pull_request,
    id,
    login,
    comment: comment.id,
    created: comment.created_at,
    hash: digest(comment.body),
    ...(thread ? { thread, head: object(item.head).sha } : {}),
  };
}
export type ConversationRequest = NonNullable<ReturnType<typeof conversationRequest>>;
