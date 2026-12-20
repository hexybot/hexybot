import { requireValue as ok } from "../src/github/rest.ts";
import { startTeamChatServer } from "../src/team-chat-server.ts";

process.umask(0o077);
const [file, path] = process.argv.slice(2);
const port = Number(process.env.CHAT_PORT ?? 8490);
ok(file && path && path !== ":memory:" && Number.isInteger(port) && port >= 1024 && port <= 65535);
const running = await startTeamChatServer({ configPath: file, dbPath: path, port });
const shutdown = () => {
  void running.close().finally(() => process.exit(0));
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
