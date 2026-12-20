import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { https, id, json, limit, record, send, string } from "./connectors/http.ts";
import { requireValue as ok } from "./github/rest.ts";

export type CardAction = {
  label: string;
  command: string;
  style?: "primary" | "danger";
};

export type StatusCard = {
  title: string;
  summary: string;
  phase: string;
  identifier?: string;
  url?: string;
  assignee?: string;
  build?: string;
  pr?: string;
  criteriaText?: string;
  actions?: CardAction[];
};

export type ActionCommand = {
  user: string;
  channel: string;
  root: string;
  post: string;
  receipt: string;
  command: string;
  responseUrl?: string;
};

export type SocketLike = {
  addEventListener(type: string, listener: (event: unknown) => void): void;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  readyState: number;
};

export type WebSocketFactory = (url: string) => SocketLike;

function sameSecret(a: string, b: string) {
  const left = Buffer.from(a),
    right = Buffer.from(b);
  ok(left.length === right.length && timingSafeEqual(left, right));
}

export function verifySlackSignature(raw: string, headers: IncomingHttpHeaders, signing: string) {
  ok(Buffer.byteLength(raw) <= limit);
  const stamp = string(headers["x-slack-request-timestamp"]);
  ok(/^\d{10}$/.test(stamp) && Math.abs(Date.now() / 1000 - Number(stamp)) <= 300);
  sameSecret(
    string(headers["x-slack-signature"]),
    `v0=${createHmac("sha256", signing).update(`v0:${stamp}:${raw}`).digest("hex")}`,
  );
}

export function renderSlackBlocks(card: StatusCard, root: string) {
  const header =
    card.identifier && card.url
      ? `<${card.url}|${card.identifier}> · ${card.title}`
      : `${card.identifier ?? "Draft"} · ${card.title}`;
  const blocks: Record<string, unknown>[] = [
    {
      type: "section",
      text: { type: "mrkdwn", text: `*${header}*\n${card.summary}` },
    },
  ];
  const fields: { type: string; text: string }[] = [
    { type: "mrkdwn", text: `*Phase:*\n${card.phase}` },
  ];
  if (card.assignee) fields.push({ type: "mrkdwn", text: `*Next:*\n${card.assignee}` });
  if (card.build) fields.push({ type: "mrkdwn", text: `*Build:*\n\`${card.build}\`` });
  if (card.pr) fields.push({ type: "mrkdwn", text: `*PR:*\n${card.pr}` });
  blocks.push({ type: "section", fields: fields.slice(0, 10) });
  if (card.criteriaText) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: card.criteriaText.slice(0, 2800) },
    });
  }
  if (card.actions?.length) {
    blocks.push({
      type: "actions",
      elements: card.actions.slice(0, 5).map((a, idx) => ({
        type: "button",
        text: { type: "plain_text", text: a.label.slice(0, 75) },
        action_id: `hexy_action_${idx}`,
        value: JSON.stringify({ root, command: a.command }),
        ...(a.style ? { style: a.style } : {}),
      })),
    });
  }
  return blocks;
}

export function renderMattermostAttachments(card: StatusCard, root: string, actionUrl?: string) {
  const fields: { short: boolean; title: string; value: string }[] = [
    { short: true, title: "Phase", value: card.phase },
  ];
  if (card.assignee) fields.push({ short: true, title: "Next", value: card.assignee });
  if (card.build) fields.push({ short: true, title: "Build", value: `\`${card.build}\`` });
  if (card.pr) fields.push({ short: true, title: "PR", value: card.pr });
  const attachment: Record<string, unknown> = {
    fallback: `${card.title} — ${card.summary}`,
    title: card.identifier ? `${card.identifier} · ${card.title}` : card.title,
    ...(card.url ? { title_link: card.url } : {}),
    text: card.criteriaText ? `${card.summary}\n\n${card.criteriaText}` : card.summary,
    fields,
  };
  if (actionUrl && card.actions?.length) {
    const target = https(actionUrl).href;
    attachment.actions = card.actions.slice(0, 5).map((a, idx) => ({
      id: `hexyaction${idx}`,
      name: a.label.slice(0, 75),
      type: "button",
      ...(a.style ? { style: a.style } : {}),
      integration: {
        url: target,
        context: { root, command: a.command },
      },
    }));
  }
  return [attachment];
}

function fitHomeSection(text: string, max = 2800) {
  if (text.length <= max) return text;
  const lines = text.split("\n");
  const kept: string[] = [];
  let used = 0;
  let omitted = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const reserve = 24;
    if (used + line.length + 1 > max - reserve) {
      omitted = lines.length - i;
      break;
    }
    kept.push(line);
    used += line.length + 1;
  }
  if (!kept.length) return `${text.slice(0, max - 24)}…`;
  return omitted > 0 ? `${kept.join("\n")}\n… (+${omitted} more)` : kept.join("\n");
}

export function renderSlackHomeView(input: {
  role: string;
  needsMe: string;
  blocked: string;
  active: string;
}) {
  return {
    type: "home",
    blocks: [
      {
        type: "header",
        text: { type: "plain_text", text: `HexyBot · ${input.role}` },
      },
      {
        type: "section",
        text: { type: "mrkdwn", text: `*Waiting on you*\n${fitHomeSection(input.needsMe)}` },
      },
      { type: "divider" },
      {
        type: "section",
        text: { type: "mrkdwn", text: `*Blocked*\n${fitHomeSection(input.blocked)}` },
      },
      { type: "divider" },
      {
        type: "section",
        text: { type: "mrkdwn", text: `*Active work*\n${fitHomeSection(input.active)}` },
      },
    ],
  };
}

export function parseSlackInteraction(
  raw: string,
  headers: IncomingHttpHeaders,
  signing: string,
  expected: { workspace: string; app: string },
): ActionCommand | undefined {
  verifySlackSignature(raw, headers, signing);
  const params = new URLSearchParams(raw);
  const payloadRaw = params.get("payload");
  ok(payloadRaw);
  const payload = record(JSON.parse(payloadRaw));
  if (payload.type !== "block_actions") return undefined;
  const team = record(payload.team);
  ok(team.id === expected.workspace && payload.api_app_id === expected.app);
  if (payload.is_enterprise_install === true) return undefined;
  const user = id(record(payload.user).id);
  const channel = id(record(payload.channel).id);
  const actions = payload.actions;
  ok(Array.isArray(actions) && actions.length > 0);
  const first = record(actions[0]);
  const actionId = string(first.action_id);
  if (!actionId.startsWith("hexy_action_")) return undefined;
  const value = record(JSON.parse(string(first.value)));
  const root = string(value.root);
  const command = string(value.command).trim();
  const actionTs = string(first.action_ts ?? record(payload.message).ts);
  return {
    user,
    channel,
    root,
    post: actionTs,
    receipt: `action:${actionTs}:${user}:${actionId}`,
    command,
  };
}

export function parseSlackSlashCommand(
  raw: string,
  headers: IncomingHttpHeaders,
  signing: string,
  expected: { workspace: string; app: string },
): ActionCommand {
  verifySlackSignature(raw, headers, signing);
  const params = new URLSearchParams(raw);
  ok(params.get("team_id") === expected.workspace && params.get("api_app_id") === expected.app);
  const user = id(params.get("user_id"));
  const channel = id(params.get("channel_id"));
  const triggerId = id((params.get("trigger_id") ?? "cmd").replace(/[^a-zA-Z0-9_-]/g, "_"));
  const text = (params.get("text") ?? "").trim();
  ok(text.length > 0 && text.length <= 1200);
  const root = `slash_${triggerId}`;
  return {
    user,
    channel,
    root,
    post: root,
    receipt: `slash:${triggerId}`,
    command: text,
  };
}

export function parseMattermostAction(
  raw: string,
  headers: IncomingHttpHeaders,
  signing: string,
  expected: { workspace: string },
): ActionCommand {
  ok(Buffer.byteLength(raw) <= limit);
  const headerToken =
    typeof headers["x-hexybot-action-token"] === "string" ? headers["x-hexybot-action-token"] : "";
  const body = record(JSON.parse(raw));
  const context = record(body.context);
  const token = headerToken || (typeof context.token === "string" ? context.token : "");
  sameSecret(token, signing);
  ok(body.team_id === expected.workspace);
  const user = id(body.user_id);
  const channel = id(body.channel_id);
  const post = id(body.post_id);
  const root = id(context.root);
  const command = string(context.command).trim();
  ok(command.length > 0 && command.length <= 1200);
  const trigger = id(String(body.trigger_id ?? post).replace(/[^a-zA-Z0-9_-]/g, "_"));
  return {
    user,
    channel,
    root,
    post,
    receipt: `mm_action:${trigger}:${post}`,
    command,
  };
}

export function defaultWebSocketFactory(): WebSocketFactory {
  return (url: string) => new WebSocket(url) as unknown as SocketLike;
}

export async function connectSlackSocketMode(options: {
  appToken: string;
  request: typeof fetch;
  onEvent: (envelope: { type: string; payload: Record<string, unknown> }) => Promise<void> | void;
  webSocket?: WebSocketFactory;
  onError?: (err: unknown) => void;
}) {
  const open = record(
    await json(
      await send(options.request, "https://slack.com/api/apps.connections.open", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.appToken}`,
          "Content-Type": "application/json",
        },
      }),
    ),
  );
  ok(open.ok === true);
  const wssUrl = string(open.url);
  ok(wssUrl.startsWith("wss://"));
  const ws = (options.webSocket ?? defaultWebSocketFactory())(wssUrl);
  ws.addEventListener("message", (evt: unknown) => {
    void (async () => {
      try {
        const raw =
          typeof (evt as { data?: unknown })?.data === "string"
            ? (evt as { data: string }).data
            : "";
        if (!raw) return;
        const frame = record(JSON.parse(raw));
        if (typeof frame.envelope_id === "string" && frame.envelope_id) {
          ws.send(JSON.stringify({ envelope_id: frame.envelope_id }));
        }
        if (
          typeof frame.type === "string" &&
          frame.payload &&
          typeof frame.payload === "object" &&
          !Array.isArray(frame.payload)
        ) {
          await options.onEvent({
            type: frame.type,
            payload: frame.payload as Record<string, unknown>,
          });
        }
      } catch (err) {
        options.onError?.(err);
      }
    })();
  });
  return {
    close() {
      ws.close();
    },
  };
}

export type MattermostPostedEvent = {
  channelId: string;
  channelType: string;
  teamId?: string;
  postId: string;
  rootId: string;
  userId: string;
  message: string;
  fileIds: string[];
};

export function connectMattermostWebSocket(options: {
  origin: string;
  token: string;
  botId: string;
  onPost: (event: MattermostPostedEvent) => Promise<void> | void;
  webSocket?: WebSocketFactory;
  onError?: (err: unknown) => void;
}) {
  const base = https(options.origin);
  const wsUrl = `wss://${base.host}/api/v4/websocket`;
  const ws = (options.webSocket ?? defaultWebSocketFactory())(wsUrl);
  ws.addEventListener("open", () => {
    ws.send(
      JSON.stringify({
        seq: 1,
        action: "authentication_challenge",
        data: { token: options.token },
      }),
    );
  });
  ws.addEventListener("message", (evt: unknown) => {
    void (async () => {
      try {
        const raw =
          typeof (evt as { data?: unknown })?.data === "string"
            ? (evt as { data: string }).data
            : "";
        if (!raw) return;
        const frame = record(JSON.parse(raw));
        if (frame.event !== "posted") return;
        const data = record(frame.data);
        const post = record(JSON.parse(string(data.post)));
        const userId = string(post.user_id);
        if (userId === options.botId || post.delete_at !== 0) return;
        const postId = id(post.id);
        const rootId = typeof post.root_id === "string" && post.root_id ? id(post.root_id) : postId;
        const channelId = id(post.channel_id);
        const channelType = typeof data.channel_type === "string" ? data.channel_type : "O";
        const teamId = typeof data.team_id === "string" && data.team_id ? data.team_id : undefined;
        const message = typeof post.message === "string" ? post.message : "";
        const fileIds = Array.isArray(post.file_ids)
          ? post.file_ids.filter(
              (f): f is string => typeof f === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(f),
            )
          : [];
        await options.onPost({
          channelId,
          channelType,
          teamId,
          postId,
          rootId,
          userId,
          message,
          fileIds,
        });
      } catch (err) {
        options.onError?.(err);
      }
    })();
  });
  return {
    close() {
      ws.close();
    },
  };
}
