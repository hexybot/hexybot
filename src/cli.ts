#!/usr/bin/env node
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { feedback, inspectPatch, reviewScope } from "./compliance/index.ts";
import { localPolicy } from "./compliance/local.ts";
import { riskyText, snapshot } from "./core.ts";
import { renderComment } from "./findings.ts";
import { localKnowledge, research, selectKnowledge } from "./knowledge/index.ts";
import { stagedFiles } from "./local/staged.ts";
import { readPersonality } from "./personality.ts";
import { count } from "./presentation.ts";
import { chat, defaults, isPiProvider, review, route } from "./review.ts";

const help = `HexyBot · advisory review
  hexybot route MODE CONFIG.json --staged [--dry-run] [--panda]
  hexybot route MODE CONFIG.json TASK INPUT.json [--dry-run] [--panda]
  hexybot compliance list|plan|scan
  hexybot compliance audit [HISTORY.sqlite OWNER_ID/REPO_ID]
  hexybot compliance status HISTORY.sqlite OWNER_ID/REPO_ID
  hexybot compliance status-sync HISTORY.sqlite OWNER_ID/REPO_ID OWNER/REPO default|PR_NUMBER
  hexybot compliance record|due|history|release-history HISTORY.sqlite OWNER_ID/REPO_ID
  hexybot compliance portfolio HISTORY.sqlite OWNER_ID/REPO_ID [...]
  hexybot compliance gate BASE_SHA HEAD_SHA
  hexybot compliance release BASE_SHA HEAD_SHA [TRUST.json EVIDENCE_DIR [HISTORY.sqlite OWNER_ID/REPO_ID]]
  hexybot compliance release-gate BASE_SHA HEAD_SHA TRUST.json EVIDENCE_DIR
  hexybot recommend scan POLICY.json HEAD [BASE] [--json]
  hexybot recommend record POLICY.json HISTORY.sqlite HEAD [--json]
  hexybot recommend observe POLICY.json HISTORY.sqlite EVENTS.json
  hexybot recommend weekly POLICY.json HISTORY.sqlite [--json]
  hexybot recommend dismiss|snooze|restore POLICY.json HISTORY.sqlite ID
  hexybot recommend issue POLICY.json HISTORY.sqlite HEAD ID --write
  hexybot recipes list
  hexybot recipes try CONFIG.json
  hexybot recipes run CONFIG.json [EVIDENCE.json] [--github]
  hexybot recipes scan CONFIG.json BASE_SHA HEAD_SHA
  hexybot recipes gate CONFIG.json PR HEAD_SHA --github
  hexybot recipes record CONFIG.json HISTORY.sqlite [EVIDENCE.json] [--github]
  hexybot recipes history|chat|notify CONFIG.json HISTORY.sqlite
  hexybot shadow TASK INPUT.json [--provider jev|flash|luna]
  hexybot skill SKILL.md
  hexybot visual BEFORE.png AFTER.png
  hexybot review --staged --dry-run [--graph PROFILE.json] [--json]
  hexybot review --staged --provider codex|command-code|openai [--model ID] [--credentials NAME,NAME] [--json]
  hexybot login|logout|status codex [NAME [POLICY.json]]
  hexybot review --staged --acp PROFILE.json [--session NAME [--restart]] [--json]
  hexybot propose-skills OWNER_ID REPO_ID FEEDBACK.json
  hexybot compare-strategies OWNER_ID REPO_ID TRIAL.json
  hexybot intelligence SCOPE.json
  hexybot evaluate-learning OWNER_ID REPO_ID TRIAL.json
  hexybot learn OWNER_ID REPO_ID FEEDBACK.json
  hexybot analyze --staged [--pages] [DIAGNOSTICS.json]
  hexybot map SCOPE.json PATHS.json
  hexybot graph SCOPE.json GORTEX.json
  hexybot callers SCOPE.json MAP.json TRUSTED_SHA256|@MANIFEST.json SYMBOL
  hexybot inspect app POLICY.json
  hexybot inspect ci|dependencies|security|security-inbox|code-scanning|upstream-scan CONFIG.json
  hexybot connect ticket|webhook|mcp CONFIG.json INPUT.json
  hexybot gateway POLICY.json STATE.sqlite
  hexybot gateway POLICY_DIRECTORY DATA_DIRECTORY
  hexybot chat CONFIG.json STATE.sqlite
  hexybot admin add-plan|plans|pilot|track|linked|prerequisite|deliveries|health|redact|config|status|cost|pending|cancel|retry|restart|pause|resume|export|rollback|delete POLICY.json STATE.sqlite [ID]
  hexybot orchestration SETTINGS.json [--github]
  hexybot models pi/PROVIDER
  hexybot preflight
  hexybot doctor [--json]
  hexybot init --github [--dry-run]
  hexybot init --pipelines [PLAN.json [--write]]
Choose friendly (default), concise, professional, mentor or direct with HEXYBOT_PERSONALITY.\nDry runs stay offline. Live reviews send selected patches to the named provider.`;
function invalid() {
  console.error(help);
  return 2;
}
function options() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        credentials: { type: "string" },
        graph: { type: "string" },
        acp: { type: "string" },
        session: { type: "string" },
        restart: { type: "boolean" },
        staged: { type: "boolean" },
        pages: { type: "boolean" },
        "dry-run": { type: "boolean" },
        panda: { type: "boolean" },
        json: { type: "boolean" },
        provider: { type: "string" },
        model: { type: "string" },
        github: { type: "boolean" },
        pipelines: { type: "boolean" },
        write: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch {
    return undefined;
  }
}
async function main() {
  const parsed = options();
  if (!parsed) return invalid();
  const { values: v, positionals: args } = parsed;
  const [command] = args;
  if (v.help || !command) {
    console.log(help);
    return 0;
  }
  const only = (...keys: string[]) => Object.keys(v).every((k) => keys.includes(k));
  if (command === "visual" && only() && args.length === 3 && args[1] && args[2]) {
    const { compare } = await import("./visual.ts");
    const load = (path: string) => {
      const file = lstatSync(path);
      if (!file.isFile() || file.size > 2097152) throw Error("Expected a PNG up to 2 MiB.");
      return readFileSync(path);
    };
    console.log(await compare(load(args[1]), load(args[2]), process.env));
    return 0;
  }
  if (command === "skill" && only() && args.length === 2 && args[1]) {
    const file = lstatSync(args[1]);
    if (!file.isFile() || file.size > 16384) return invalid();
    const { importSkill } = await import("./knowledge/skill.ts");
    console.log(JSON.stringify(importSkill(readFileSync(args[1], "utf8")), null, 2));
    return 0;
  }
  if (command === "compliance" && only()) {
    const { compliance } = await import("./compliance/cli.ts");
    return compliance(args.slice(1));
  }
  if (command === "recommend" && only("write", "json")) {
    const { recommend } = await import("./recommend-cli.ts");
    return recommend(args.slice(1), !!v.write, !!v.json);
  }
  if (command === "recipes") {
    if (!only("github")) return invalid();
    const { recipes } = await import("./recipes/cli.ts");
    return recipes(args.slice(1), !!v.github);
  }
  if (command === "shadow" || command === "route") {
    const { load } = await import("./commands.ts");
    if (command === "shadow") {
      if (args.length !== 3 || !args[1] || !only("provider")) return invalid();
      const { providers, shadow } = await import("./shadow.ts");
      const name = v.provider ?? "jev";
      if (name !== "jev" && name !== "flash" && name !== "luna") return invalid();
      const key = process.env[providers[name].key];
      if (!key?.trim()) {
        console.error(`Missing ${providers[name].key}`);
        return 1;
      }
      try {
        console.log(JSON.stringify(await shadow(args[1], load(args[2]), name, key)));
      } catch {
        console.error(
          "Shadow evaluation failed. Check the task input, provider access and response format.",
        );
        return 1;
      }
      return 0;
    }
    const [, mode, file, task, path] = args;
    if (
      !only("staged", "dry-run", "panda") ||
      !mode ||
      !file ||
      (v.staged ? args.length !== 3 : args.length !== 5)
    )
      return invalid();
    const { routes, dispatch, preview } = await import("./router.ts");
    const config = load(file);
    const input = v.staged
      ? snapshot(stagedFiles(process.cwd()))
      : { task: task ?? "", input: load(path) };
    const policy = "files" in input ? localPolicy() : undefined;
    const compliance =
      policy?.review.pullRequests && "files" in input ? inspectPatch(policy, input) : undefined;
    if (policy?.review.pullRequests && "files" in input)
      input.compliance = reviewScope(policy, input);
    const shadowResult = async () =>
      v.panda ? { panda: (await import("./panda.ts")).pandaShadow(input) } : {};
    if (v["dry-run"]) {
      const { simulate, isMode } = await import("./decision.ts");
      const menu = routes(config, mode);
      const data =
        "task" in input
          ? {
              task: input.task,
              ...(await import("./shadow.ts")).plan(input.task, input.input).state,
            }
          : { task: "review", files: input.files, callers: input.callers };
      console.log(
        JSON.stringify({
          ...preview(menu),
          compliance,
          ...(await shadowResult()),
          ...(isMode(mode) ? { simulation: simulate(menu.plans, mode, data) } : {}),
        }),
      );
      return 0;
    }
    if ("files" in input && input.files.length) {
      const plan = localKnowledge(process.env, process.cwd());
      if (plan)
        input.knowledge = await research(
          selectKnowledge(plan, input.files),
          process.env,
          fetch,
          undefined,
          input,
          false, // The router has already allocated every model turn.
        );
    }
    const { codex, account } = await import("./codex.ts");
    const menu = routes(config, mode);
    const jevKey = process.env.TYPESAFE_API_KEY;
    const health =
      menu.jev && jevKey && !process.env.CI && !process.env.GITHUB_ACTIONS
        ? (await import("./health.ts")).breaker(
            resolve((await import("node:os")).homedir(), ".hexybot", "health"),
            JSON.stringify([process.cwd(), resolve(file)]),
            (message) => console.warn(message),
          )
        : undefined;
    const connected =
      menu.plans.some((p) => p.members.some((m) => m.subscription)) || menu.planner?.subscription;
    const signedIn = connected && (await account("status").catch(() => undefined)) === "connected";
    console.log(
      JSON.stringify({
        compliance,
        ...(await dispatch(
          config,
          mode,
          input,
          (p) => (p.subscription ? codex(p.model) : chat(p, process.env[p.secret] ?? "")),
          (p) => (p.subscription ? !!signedIn : !!process.env[p.secret]?.trim()),
          readPersonality(process.env.HEXYBOT_PERSONALITY || undefined),
          health,
        )),
        ...(await shadowResult()),
      }),
    );
    return 0;
  }
  if (command === "chat") {
    if (args.length !== 3 || !args[1] || !args[2] || args[2] === ":memory:" || !only())
      return invalid();
    const port = Number(process.env.CHAT_PORT ?? 8490);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return invalid();
    process.umask(0o077);
    const { startTeamChatServer } = await import("./team-chat-server.ts");
    const running = await startTeamChatServer({
      configPath: args[1],
      dbPath: args[2],
      port,
    });
    await new Promise<void>((resolve) => {
      const stop = () => {
        void running.close().finally(resolve);
      };
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
    });
    return 0;
  }
  if (command === "login" || command === "logout" || command === "status") {
    if (args.length > 4 || args[1] !== "codex" || args.slice(2).some((x) => !x) || !only())
      return invalid();
    try {
      const { account, vault } = await import("./codex.ts");
      const tenant = args[3]
        ? (await import("./automation/policy.ts")).policy(
            (await import("./commands.ts")).load(args[3]),
          ).tenant
        : "local";
      const state = await account(
        command,
        args[2] ? vault(tenant, args[2], process.env.HEXYBOT_CODEX_SECRET ?? "") : undefined,
      );
      if (command === "status") {
        console.log(state);
        return state === "connected" ? 0 : 1;
      }
    } catch {
      console.error(
        "Codex account operation failed. Use a local POSIX terminal, a private ~/.hexybot directory and device login.",
      );
      return 1;
    }
    console.log(command === "login" ? "Codex account connected." : "Local Codex login removed.");
    return 0;
  }
  if (
    [
      "learn",
      "propose-skills",
      "compare-strategies",
      "intelligence",
      "evaluate-learning",
      "analyze",
      "graph",
      "callers",
      "map",
      "inspect",
      "connect",
      "gateway",
      "admin",
    ].includes(command)
  ) {
    if (!(command === "analyze" ? only("staged", "pages") : only("staged"))) return invalid();
    try {
      const result = await (await import("./commands.ts")).command(args, !!v.staged, !!v.pages);
      if (result !== undefined) console.log(JSON.stringify(result, null, 2));
      if (
        command === "admin" &&
        args[1] === "health" &&
        result &&
        typeof result === "object" &&
        "alert" in result &&
        result.alert
      )
        return 2;
      return 0;
    } catch (error) {
      if (command === "gateway") {
        const { GatewayConfigError } = await import("./automation/gateway-config.ts");
        if (error instanceof GatewayConfigError) {
          console.error(error.message);
          return 1;
        }
      }
      console.error(
        "HexyBot command failed. Check input, policy, credentials and state permissions.",
      );
      return 1;
    }
  }
  if (command === "orchestration" && args.length === 2 && args[1] && only("github")) {
    try {
      const settings = JSON.parse(readFileSync(args[1], "utf8"));
      if (
        !settings ||
        typeof settings !== "object" ||
        Array.isArray(settings) ||
        ["provider", "model"].some(
          (k) => k in settings && (typeof settings[k] !== "string" || !settings[k]),
        ) ||
        [
          settings.profiles,
          settings.orchestration,
          settings.orchestration?.routes,
          settings.orchestration?.teams,
        ].some((x) => x !== undefined && (!x || typeof x !== "object" || Array.isArray(x))) ||
        Object.keys(settings).some(
          (k) => !["provider", "model", "profiles", "council", "orchestration"].includes(k),
        )
      )
        throw new Error();
      const base = route(settings.provider ?? "command-code", settings.model);
      const variables = {
        HEXYBOT_PROVIDER: base.provider,
        HEXYBOT_MODEL: base.model,
        HEXYBOT_REVIEW_PROFILES: JSON.stringify(settings.profiles),
        HEXYBOT_COUNCIL: JSON.stringify(settings.council),
        HEXYBOT_ORCHESTRATION: JSON.stringify(settings.orchestration),
      };
      const { setup } = await import("./teams.ts");
      const plan = setup(variables);
      if (
        riskyText.test(base.model) ||
        Object.values(settings.profiles ?? {}).some((p) =>
          riskyText.test((p as { model: string }).model),
        )
      )
        throw new Error();
      if (v.github) {
        const profiles = Object.values(settings.profiles ?? {}) as { secret: string }[];
        if (profiles.some((p) => !/^HEXYBOT_MODEL_KEY(_(FAST|DEEP|SECONDARY))?$/.test(p.secret)))
          throw new Error();
        const lines = Object.entries(variables)
          .filter(([, value]) => value !== undefined)
          .map(([key, value]) => {
            if (!value || /['\r\n]/.test(value)) throw new Error();
            return `${key}='${value}'`;
          });
        console.log(lines.join("\n"));
        return 0;
      }
      console.log(
        JSON.stringify(
          {
            review: plan.resolve("review"),
            handle: plan.resolve("handle"),
            draft: plan.draft ?? "Use the draft policy",
            teams: plan.teams,
            variables,
          },
          null,
          2,
        ),
      );
      return 0;
    } catch {
      console.error(
        "Invalid orchestration settings. Check profile names, teams, routes and credential references.",
      );
      return 1;
    }
  }
  if (command === "models" && args.length === 2 && args[1] && isPiProvider(args[1]) && only()) {
    console.log((await import("./pi.ts")).piCatalog(args[1].slice(3)).join("\n"));
    return 0;
  }
  if (command === "init" && v.pipelines && only("pipelines", "write") && args.length <= 2) {
    const file = args[1];
    if (v.write && !file) return invalid();
    const load = (path: string) => {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size > 64 * 1024)
        throw Error("Expected a setup plan up to 64 KiB.");
      return JSON.parse(readFileSync(path, "utf8")) as unknown;
    };
    const { bootstrapPipelines } = await import("./automation/pipeline-bootstrap.ts");
    try {
      const plan = bootstrapPipelines(
        process.cwd(),
        file ? load(file) : undefined,
        v.write,
        readFileSync(new URL("../examples/governance.yml", import.meta.url), "utf8"),
      );
      console.log(JSON.stringify(plan, null, 2));
      return 0;
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Pipeline setup failed.");
      return 1;
    }
  }
  if (args.length !== 1) return invalid();
  if (command === "preflight" && only()) {
    const report = await (await import("./drafts/preflight.ts")).preflight();
    console.log(JSON.stringify(report, null, 2));
    return report.eligible ? 0 : 1;
  }
  if (command === "doctor" && only("json") && args.length === 1) {
    const codexLoginFile = (await import("./codex.ts")).loggedIn() ? "present" : "absent";
    const state = (value: string | undefined) => (value?.trim() ? "configured" : "unconfigured");
    const commandCode = state(process.env.CMD_API_KEY);
    const openAI = state(process.env.OPENAI_API_KEY);
    const pi = state(process.env.HEXYBOT_PI_API_KEY);
    const keyStatus = (value: ReturnType<typeof state>) =>
      value === "configured" ? "set" : "unset";
    console.log(
      v.json
        ? JSON.stringify({ node: process.versions.node, codexLoginFile, commandCode, openAI, pi })
        : [
            `Node ${process.versions.node}`,
            `Codex login file ${codexLoginFile}`,
            `Command Code key ${keyStatus(commandCode)}`,
            `OpenAI key ${keyStatus(openAI)}`,
            `Pi API key ${keyStatus(pi)}`,
          ].join("\n"),
    );
    return 0;
  }
  if (command === "init" && v.github && only("github", "dry-run")) {
    const workflow = readFileSync(new URL("../examples/review.yml", import.meta.url), "utf8");
    if (v["dry-run"]) {
      console.log(workflow);
      return 0;
    }
    for (const path of [".github", ".github/workflows"]) {
      const dir = resolve(path);
      if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir);
      if (!lstatSync(dir).isDirectory()) throw new Error();
    }
    writeFileSync(".github/workflows/hexybot.yml", workflow, { flag: "wx" });
    console.log(
      "Created .github/workflows/hexybot.yml. Review it and configure HEXYBOT_REPOSITORIES and HEXYBOT_MODEL_KEY before enabling.",
    );
    return 0;
  }
  if (command !== "review" || !v.staged || v.github) return invalid();
  const dry = v["dry-run"];
  const provider = v.provider;
  if (v.credentials !== undefined && provider !== "codex") return invalid();
  const names =
    v.credentials === undefined
      ? undefined
      : (await import("./automation/models.ts")).credentialNames(v.credentials.split(","));
  if ((v.session !== undefined && (!v.acp || !v.session)) || (v.restart && !v.session))
    return invalid();
  if (
    v.acp !== undefined &&
    (!v.acp || !only("staged", "graph", "acp", "json", "session", "restart"))
  )
    return invalid();
  if (!provider && !v.acp && (!dry || v.model)) return invalid();
  if (provider && !Object.hasOwn(defaults, provider) && !isPiProvider(provider)) return invalid();
  if (v.model !== undefined && !/^[\w~][\w./:~-]{0,127}$/.test(v.model)) return invalid();
  if (provider && isPiProvider(provider) && !v.model) return invalid();
  const model = v.model ?? (provider ? defaults[provider as keyof typeof defaults] : undefined);
  const raw = stagedFiles(process.cwd());
  const input = snapshot(raw);
  const policy = localPolicy();
  const compliance = policy?.review.pullRequests ? inspectPatch(policy, input) : undefined;
  if (policy?.review.pullRequests) input.compliance = reviewScope(policy, input);
  if (v.graph) {
    try {
      const { load } = await import("./commands.ts");
      const profile = load(v.graph) as {
        root: string;
        scope: unknown;
        map: string;
        manifest?: string;
      };
      if (
        !profile.root.startsWith("/") ||
        realpathSync(profile.root) !== process.cwd() ||
        typeof profile.map !== "string" ||
        !profile.map.startsWith("/")
      )
        throw new Error();
      const { reviewBase } = await import("./quality/git-graph.ts");
      const { selectHints } = await import("./quality/hints.ts");
      const settings = profile.manifest
        ? { ...profile, ...readManifest(profile.manifest) }
        : profile;
      function readManifest(file: string) {
        if (!file.startsWith("/")) throw new Error();
        const { checksum, tree } = load(file) as { checksum: string; tree: string };
        return { checksum, scope: { ...(profile.scope as object), tree } };
      }
      input.callers = await selectHints(input, raw, settings, load(profile.map), async () =>
        reviewBase(settings.scope),
      );
    } catch {
      console.error("Caller map unavailable. Reviewing the staged diff alone.");
    }
  }
  const plan = localKnowledge(process.env, process.cwd());
  const selected = plan && selectKnowledge(plan, input.files);
  if (dry) {
    const knowledge = selected?.entries.map(({ id, kind }) => ({ id, kind }));
    if (v.json)
      console.log(
        JSON.stringify({
          dryRun: true,
          compliance,
          knowledge,
          provider: provider ?? null,
          model: model ?? null,
          snapshot: input,
        }),
      );
    else {
      console.log(
        `HexyBot · offline preview · ${input.bytes} bytes · ${provider ? `${provider}/${model}` : "no destination selected"}`,
      );
      for (const f of input.files)
        console.log(
          `\n${f.path} · ${count(f.lines.length, "added line")}\n${f.patch.replaceAll("\r", "")}`,
        );
      if (compliance) console.log(feedback(compliance));
      if (knowledge?.length)
        console.log("Planned context · " + knowledge.map((s) => s.id).join(", "));
      if (input.callers) console.log(JSON.stringify(input.callers));
      for (const s of input.skipped) console.log(`Skipped ${s.path} (${s.reason})`);
      if (!input.files.length) console.log("No eligible staged changes.");
    }
    return 0;
  }
  if (!input.files.length) {
    console.error("No eligible changes. Use --dry-run to inspect exclusions.");
    return 1;
  }
  const style = readPersonality(process.env.HEXYBOT_PERSONALITY || undefined);
  if (selected?.entries.length)
    input.knowledge = await research(selected, process.env, fetch, undefined, input);
  const findings = await runReview();
  async function runReview() {
    if (v.acp) {
      const config = (await import("./commands.ts")).load(v.acp);
      const { acpEngine } = await import("./connectors/acp.ts");
      if (!v.session) return review(input, acpEngine(config, process.env), style);
      try {
        const { withSession } = await import("./connectors/session.ts");
        return await withSession(v.session, !!v.restart, (invoke) =>
          review(input, acpEngine(config, process.env, invoke), style),
        );
      } catch {
        console.error(
          "ACP session unavailable or incomplete. Retry with unchanged inputs or use --restart for a new session.",
        );
        throw new Error();
      }
    }
    if (provider === "codex") {
      const { codex, vault } = await import("./codex.ts");
      return review(
        input,
        codex(
          model ?? defaults.codex,
          names?.map((name) => vault("local", name, process.env.HEXYBOT_CODEX_SECRET ?? "")),
        ),
        style,
      );
    }
    const engine = chat(
      route(provider ?? "", model),
      (provider === "command-code"
        ? process.env.CMD_API_KEY
        : provider === "openai"
          ? process.env.OPENAI_API_KEY
          : process.env.HEXYBOT_PI_API_KEY) ?? "",
    );
    return review(input, engine, style);
  }
  console.log(
    v.json
      ? JSON.stringify({
          provider: v.acp ? "acp" : provider,
          model,
          findings,
          digest: input.digest,
          skipped: input.skipped,
          compliance,
          knowledge: input.knowledge?.usage,
        })
      : renderComment(input, findings, undefined, undefined, undefined, { style }) +
          (compliance ? "\n\n" + feedback(compliance) : ""),
  );
  return 0;
}

try {
  process.exitCode = await main();
} catch {
  console.error(
    "HexyBot stopped. Check the command inputs and configuration. For a live review, check your provider login and model settings.",
  );
  process.exitCode = 1;
}
