import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

import {
  connectGolem,
  GOLEM_VERSION,
  KEY_UNCHECKED,
  openUrl,
  readStartError,
  resolveGolemHome,
  resolveSocketPath,
  RpcError,
} from "@golem/client/node";

import type { DaemonStatus } from "../../protocol/gen/daemon-status.ts";

import { costReportLines, entryAvailable, entryInputs, entryParams, findEntry, inputDefault, inputError } from "@golem/view";

import { type AskArgs, parseAskArgs, parseOpenArgs, runAsk, sessionPath } from "./ask.ts";
import { awaitRestart, formatRestarted } from "./await-restart.ts";
import { type DaemonCommand, locateDaemon } from "./daemon-locator.ts";
import { explainDaemonDown, isDaemonDown } from "./daemon-down.ts";
import { type Check, doctorExitCode, formatDoctor, parseChecks, runDoctor, webCheck } from "./doctor.ts";

import { formatConfig } from "./format-config.ts";
import { formatKeys } from "./format-keys.ts";
import { formatModels } from "./format-models.ts";
import { runModelsBench } from "./models-bench.ts";
import { runModelsCheck } from "./models-check.ts";
import { formatSkills } from "./format-skills.ts";
import { formatStatus } from "./format-status.ts";
import { runApprove, runStatusFlags } from "./status-command.ts";
import { formatCliVersion } from "./format-version.ts";
import { runningFromApp } from "./install-kind.ts";
import { DEVICES_USAGE, parseDevicesArgs, runDevicesList, runDevicesPair, runDevicesRename, runDevicesRevoke, type DevicesDeps } from "./devices.ts";
import { DATA_HELP, parseDataArgs } from "./data-command.ts";
import { runDataAdd, runDataDescribe, runDataExport, runDataList, runDataNotes, runDataQuery, runDataRefresh, runDataSnapshot, runQueriesList, runQueriesRemove, runQueriesRun, runQueriesSave, type DataDeps } from "./data-run.ts";
import { parseClaudeCodeArgs, runClaudeCodeHooks, runHook } from "./hook-run.ts";
import { parseMcpArgs, type McpArgs } from "./mcp-command.ts";
import { planAdd } from "./add-plan.ts";
import { exportServers } from "./mcp-export.ts";
import {
  changeToolFilter,
  formatLogLine,
  formatMcpDetail,
  formatMcpList,
  formatMcpTools,
  formatTestResult,
  formatTestStep,
} from "./mcp-format.ts";
import { LOGIN_TIMEOUT_MS, projectSession, runConfigEdit, runMcpEdit, runMcpImport, runMcpLogin, testAfterAdd } from "./mcp-run.ts";
import { editFile, editInEditor } from "./external-editor.ts";
import {
  parseRoutinesArgs,
  ROUTINES_USAGE,
  runRoutinesEdit,
  runRoutinesList,
  runRoutinesPause,
  runRoutinesRun,
  type RoutinesDeps,
} from "./routines-run.ts";
import { parseSkillsNew, runSkillsEdit, runSkillsNew } from "./skills-run.ts";
import { parseWorkflowArgs, runWorkflowList, runWorkflowStarters, runWorkflowAdd, runWorkflowAnswer, runWorkflowCheck, runWorkflowResume, runWorkflowRun, runWorkflowStatus, WORKFLOW_USAGE, type WorkflowDeps } from "./workflows-run.ts";
import { readChoice } from "./read-choice.ts";
import { readSecret } from "./read-secret.ts";
import { type Gate, gateService, type SessionDaemon } from "./service-gate.ts";
import { DEFAULT_WEB_PORT, parseWebArgs, parseWebJobArgs, type WebArgs } from "./web.ts";
import { DEFAULT_WEB_DEPS, launchDeps, runWeb, runWebLogout } from "./web-command.ts";
import { chooseTarget, readOpenIn } from "./open-target.ts";
import { noBrowser, routeDefault, TUI_HINT } from "./dispatch.ts";
import { parseServeArgs, runServe, runServeCheck, runServeKeys, runServeMeasure } from "./serve.ts";
import { findLiveQuietly, type WebDeps } from "./web-live.ts";
import {
  installWebJob,
  jobInstalled,
  jobLoaded,
  kickstart,
  jobProgram,
  restartWebWithDaemon,
  runValueProgram,
  uninstallWebJob,
  webPlistPath,
} from "./web-launchd.ts";
import { runHelpers } from "./eval-helpers-run.ts";
import { parseHelpersArgs } from "./eval-helpers-format.ts";
import { runDataMeasure } from "./eval-data-run.ts";
import { parseDataMeasureArgs } from "./eval-data-format.ts";
import { formatEvalRouting, parseEvalArgs } from "./format-eval.ts";
import { findWorkspaceRoot } from "./workspace.ts";
import { resolveRunDir } from "@golem/gateway/node";

// The first start of a fresh build takes a few seconds while macOS checks its libraries.
const RESTART_TIMEOUT_MS = 15_000;
// The very first start after `brew install` also checks every library once.
const FIRST_START_TIMEOUT_MS = 30_000;
// The web job's gateway, after `golem install`, needs the same first start.
const WEB_START_TIMEOUT_MS = 30_000;
// launchd's job, as golem/launchd.py names it.
const LAUNCH_AGENT = join(homedir(), "Library", "LaunchAgents", "dev.golem.daemon.plist");

const USAGE =
  "usage: golem [--port N] [--no-open] [--json] | golem tui\n" +
  "       golem install | golem uninstall\n" +
  "       golem --version | golem --help | golem status [--json] | golem status --watch --json | golem approve <id> allow|deny | golem doctor [--mcp]\n" +
  "       golem claude-code hooks install|remove|status\n" +
  "       golem daemon install|start|stop|restart|uninstall|logs\n" +
  "       golem auth set <provider> [--no-check] | golem auth remove <provider> | golem auth list | golem models [--refresh] | golem models score --reset <ref> | golem models unload <name> | golem models default <ref> | golem models check <model> | golem models check --parallel [--engine <id>] <model> | golem cost\n" +
  "       golem eval routing [--days N] [--session ID]\n" +
  "       golem eval helpers [--arm <name>]… [--model <arm>=<model>]… [--allow-tight] [--own-risk] | golem eval helpers list|asks|show <id> [--ask <name>] [--verbose]|stop [<id>]|resume <id> [--allow-tight] [--own-risk]|apply <id>|delete <id>\n" +
  "       golem eval data [--arm <name>]… [--who chat|analyst|both] [--model <arm>=<model>]… [--allow-tight] [--own-risk] | golem eval data asks|list|show <id> [--ask <name>] [--verbose]|pin <id>|unpin <id>|stop [<id>]|resume <id> [--allow-tight] [--own-risk]|delete <id>\n" +
  "       golem mcp add <name> -- <command…> [--token-env VAR] | golem mcp add <name> --url <url> [--token] [--env K=V] [--header K=V] [--cwd D] [--on-demand] [--project] [--timeout S] [--approval allow] | golem mcp add --catalog <id> [--input <id>=<value>] | golem mcp remove <name> | golem mcp export [--format claude|vscode] [--scope user|project]\n" +
  "       golem mcp list [--json] | show <name> [--json] | test <name> | test --catalog <id> | edit <name> [--project] | import [--from <app>|<file>] [--all] | logs <name> [-f] | enable <name> [--on-demand] | disable <name> | restart <name> | login <name> | logout <name> | tools <name> [--hide <glob>] [--show <glob>]\n" +
  "       golem data [list] [--json] | golem data add <name> --url <https://…> [--refresh daily|weekly] | golem data refresh <name> | golem data snapshot <source> [--tables a,b] [--delete] | golem data describe <source> [<table>] [--json] | golem data notes <source> [--edit] | golem data query <source> [<sql> | -] [--limit N] [--format table|csv|json] | golem help data\n" +
  "       golem devices [list] | golem devices pair [--link] | golem devices rename <phone> <name> | golem devices revoke <phone> [--yes]\n" +
  "       golem ask \"<prompt>\" [--folder <dir>] [--model <profile>] [--skill <name>] [--detach] | golem open <id> [--web | --notified]\n" +
  "       golem config show [--resolved] | golem config edit [--project] | golem skills [list] | golem skills check <path>\n" +
  "       golem skills new <name> [--project] [--description \"…\"] | golem skills edit <name>\n" +
  "       golem routines [list] | golem routines run <name> [--folder <dir>] [--wait] | golem routines pause <name>|--all | golem routines resume <name>|--all | golem routines edit\n" +
  "       golem workflow [list] | golem workflow starters | golem workflow add <starter> [--folder PATH] [--routine] | golem workflow check <name|id> | golem workflow run <name|id> [--input k=v]… [--model NAME] | golem workflow status <workflow_run_id> | golem workflow resume <workflow_run_id> [--model NAME] | golem workflow answer <workflow_run_id> [--key K] [--edit TEXT | --reject]\n" +
  "       golem coding bench <profile-or-model> [--task <name>]\n" +
  "       golem web [--port N] [--no-open] [--json] (the same as golem) | golem web serve [--port N]\n" +
  "       golem web install [--port N] | golem web uninstall | golem web logout\n" +
  "       golem serve (GOLEM_LISTEN, default 0.0.0.0:8080) | golem serve check | golem serve measure [--set <name>] [--min-score 0..1] [--max-usd <n>] [--json] [--home <dir>]\n" +
  "       golem serve keys create --name <name> | golem serve keys list | golem serve keys revoke <id-or-name>";

// exitCode, not exit(): exit() drops output a pipe has not read yet.
process.exitCode = await run(process.argv.slice(2));

async function run(args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if (command === "--help" || command === "-h") {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (command === "--version") {
    return runVersion();
  }
  const route = routeDefault(args, process.env);
  if (route?.kind === "tui") {
    return openTui();
  }
  if (route?.kind === "web") {
    if (route.hint) process.stderr.write(`${TUI_HINT}\n`);
    return openWeb(route.args);
  }
  if (command === "approve") {
    return runApprove(rest);
  }
  if (command === "status" && rest.length > 0) {
    return runStatusFlags(rest);
  }
  if (command === "status") {
    return runStatus();
  }
  if (command === "doctor" && (rest.length === 0 || (rest.length === 1 && rest[0] === "--mcp"))) {
    return runDoctorCommand(rest.length === 1);
  }
  if (command === "install" && rest.length === 0) {
    return runInstall(false);
  }
  if (command === "uninstall" && rest.length === 0) {
    return runUninstall();
  }
  if (command === "daemon") {
    return runDaemon(rest);
  }
  if (command === "auth") {
    return runAuth(rest);
  }
  if (command === "mcp") {
    return runMcp(rest);
  }
  if (command === "data") {
    return runData(rest);
  }
  if (command === "help" && rest[0] === "data" && rest.length === 1) {
    process.stdout.write(`${DATA_HELP}\n`);
    return 0;
  }
  if (command === "devices") {
    return runDevices(rest);
  }
  if (command === "hook") {
    return runHook(rest[0] ?? "", {
      readStdin: readHookStdin,
      connect: (connectTimeoutMs) =>
        connectGolem({ socketPath: resolveSocketPath(), clientName: "cli", reconnect: false, connectTimeoutMs, heartbeatMs: 60_000 }),
      write: (text) => void process.stdout.write(text),
    });
  }
  if (command === "claude-code") {
    const parsed = parseClaudeCodeArgs(rest);
    if (parsed.kind === "error") {
      process.stderr.write(`${parsed.message}\n`);
      return 1;
    }
    return runWithClient((client) => runClaudeCodeHooks(client, parsed.action, (line) => process.stdout.write(`${line}\n`)));
  }
  if (command === "models" && (rest.length === 0 || (rest.length === 1 && rest[0] === "--refresh"))) {
    return runModels(rest[0] === "--refresh");
  }
  if (command === "models" && rest[0] === "score") {
    const ref = rest.length === 3 && rest[1] === "--reset" ? rest[2] : undefined;
    if (ref === undefined || ref.startsWith("-")) {
      process.stderr.write(`${USAGE}\n`);
      return 1;
    }
    return runWithClient(async (client) => {
      const done = await client.resetModelScore(ref);
      process.stdout.write(`The score of ${done.ref} starts from nothing.\n`);
      return 0;
    });
  }
  if (command === "models" && (rest[0] === "unload" || rest[0] === "default")) {
    const name = rest.length === 2 ? rest[1] : undefined;
    if (name === undefined || name.startsWith("-")) {
      process.stderr.write(`${USAGE}\n`);
      return 1;
    }
    return runWithClient(async (client) => {
      if (rest[0] === "unload") {
        const done = await client.unloadModel(name);
        process.stdout.write(`${done.ref} is out of memory.\n`);
      } else {
        const done = await client.setDefaultModel(name);
        process.stdout.write(`The default model is ${done.default}.\n`);
      }
      return 0;
    });
  }
  if (command === "models" && rest[0] === "check" && rest[1] === "--parallel") {
    const engined = rest[2] === "--engine";
    const engine = engined ? rest[3] : undefined;
    const name = rest[engined ? 4 : 2];
    if (name === undefined || name.startsWith("-") || rest.length !== (engined ? 5 : 3) || (engined && (engine === undefined || engine.startsWith("-")))) {
      process.stderr.write(`${USAGE}\n`);
      return 1;
    }
    return runWithClient((client) =>
      runModelsBench(
        client,
        name,
        engine,
        (line) => process.stdout.write(`${line}\n`),
        (line) => process.stderr.write(`${line}\n`),
      ),
    );
  }
  if (command === "models" && rest[0] === "check") {
    const name = rest.length === 2 ? rest[1] : undefined;
    if (name === undefined || name.startsWith("-")) {
      process.stderr.write(`${USAGE}\n`);
      return 1;
    }
    return runWithClient((client) =>
      runModelsCheck(
        client,
        name,
        (line) => process.stdout.write(`${line}\n`),
        (line) => process.stderr.write(`${line}\n`),
      ),
    );
  }
  if (command === "cost" && rest.length === 0) {
    return runCost();
  }
  if (command === "eval" && rest[0] === "routing") {
    return runEvalRouting(rest.slice(1));
  }
  if (command === "eval" && rest[0] === "helpers") {
    return runEvalHelpers(rest.slice(1));
  }
  if (command === "eval" && rest[0] === "data") {
    return runEvalData(rest.slice(1));
  }
  if (command === "eval" && ["list", "show", "stop", "resume", "apply", "delete"].includes(rest[0] ?? "")) {
    return runEvalHelpers(rest);
  }
  if (command === "skills" && (rest.length === 0 || (rest.length === 1 && rest[0] === "list"))) {
    return runSkillsList();
  }
  if (command === "skills" && rest[0] === "check" && rest.length === 2 && rest[1] !== undefined) {
    return runSkillsCheck(rest[1]);
  }
  if (command === "coding" && rest[0] === "bench") {
    return runCodingBench(rest.slice(1));
  }
  if (command === "skills" && (rest[0] === "new" || rest[0] === "edit")) {
    const deps = { ...SKILLS_DEPS, cwd: process.cwd() };
    if (rest[0] === "new") {
      const parsed = parseSkillsNew(rest.slice(1));
      if (parsed !== null) return runWithClient((client) => runSkillsNew(client, parsed, deps));
    } else if (rest.length === 2 && rest[1] !== undefined && !rest[1].startsWith("-")) {
      const name = rest[1];
      return runWithClient((client) => runSkillsEdit(client, name, deps));
    }
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  if (command === "routines") {
    return runRoutines(rest);
  }
  if (command === "workflow") {
    return runWorkflow(rest);
  }
  if (command === "ask") {
    return runAskCommand(rest);
  }
  if (command === "open") {
    return runOpen(rest);
  }
  if (command === "serve") {
    const parsed = parseServeArgs(rest);
    if (parsed !== null && typeof parsed === "object" && "keys" in parsed) return runServeKeys(parsed);
    if (parsed !== null) {
      const daemon = locateOrSay();
      if (daemon === null) return typeof parsed === "object" ? 2 : 1;
      if (typeof parsed === "object") return runServeMeasure(daemon, parsed.measure);
      return parsed === "check" ? runServeCheck(daemon) : runServe(daemon);
    }
  }
  if (command === "web" && rest.length === 1 && rest[0] === "logout") {
    return runWebLogout();
  }
  const job = command === "web" ? parseWebJobArgs(rest) : null;
  if (job !== null) {
    return runWebJob(job.kind, job.port, false);
  }
  if (command === "web") {
    const parsed = parseWebArgs(rest);
    // `serve` is what the web job runs: no service gate and no daemon check, because the gateway
    // answers "daemon down" itself and the daemon's own job may not be up yet at boot.
    if (parsed !== null) return parsed.serve ? runWeb(parsed) : openWeb(noBrowser(process.env) ? { ...parsed, open: false } : parsed);
  }
  if (command === "config" && rest[0] === "show" && (rest.length === 1 || (rest.length === 2 && rest[1] === "--resolved"))) {
    return runConfigShow();
  }
  if (command === "config" && rest[0] === "edit" && (rest.length === 1 || (rest.length === 2 && rest[1] === "--project"))) {
    return runWithClient((client) => runConfigEdit(client, rest[1] === "--project", RUN_DEPS));
  }
  process.stderr.write(`${USAGE}\n`);
  return 1;
}

const SKILLS_DEPS = {
  editFile: (path: string) => editFile(path),
  check: runSkillsCheck,
  write: (line: string): void => {
    process.stdout.write(`${line}\n`);
  },
  error: (line: string): void => {
    process.stderr.write(`${line}\n`);
  },
};

function routinesDeps(): RoutinesDeps {
  const fromEnv = process.env["GOLEM_HOME"]?.trim() ?? "";
  const app = process.env["GOLEM_APP"]?.trim() ?? "";
  const home = fromEnv.length > 0 ? fromEnv : join(homedir(), ".golem");
  return {
    cwd: process.cwd(),
    now: () => new Date(),
    configPath: join(app.length > 0 ? app : home, "config.toml"),
    ...(process.stdout.columns === undefined ? {} : { columns: process.stdout.columns }),
    editFile: (path: string, line?: number) => editFile(path, undefined, process.env, line),
    readFile: (path: string) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    sleep: (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
    write: (line: string): void => {
      process.stdout.write(`${line}\n`);
    },
    error: (line: string): void => {
      process.stderr.write(`${line}\n`);
    },
  };
}

/** `golem devices list|pair|rename|revoke`: the phones paired with this Mac. */
/** What Claude Code wrote to a hook's stdin. "" for a terminal, which has nothing to read. */
async function readHookStdin(): Promise<string> {
  if (process.stdin.isTTY === true) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

async function runDevices(given: string[]): Promise<number> {
  const parsed = parseDevicesArgs(given);
  if (parsed.kind === "error") {
    process.stderr.write(`${parsed.message === DEVICES_USAGE ? USAGE : parsed.message}\n`);
    return 1;
  }
  const deps: DevicesDeps = {
    write: (line) => process.stdout.write(`${line}\n`),
    error: (line) => process.stderr.write(`${line}\n`),
    tty: process.stdout.isTTY === true,
    async ask(question, signal) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(question, signal === undefined ? {} : { signal });
      } catch {
        return null;
      } finally {
        rl.close();
      }
    },
    onInterrupt(handler) {
      process.on("SIGINT", handler);
      return () => void process.off("SIGINT", handler);
    },
    now: () => new Date(),
  };
  return runWithClient((client) => {
    switch (parsed.kind) {
      case "list":
        return runDevicesList(client, deps);
      case "pair":
        return runDevicesPair(client, parsed, deps);
      case "rename":
        return runDevicesRename(client, parsed, deps);
      case "revoke":
        return runDevicesRevoke(client, parsed, deps);
    }
  });
}

/** `golem routines [list]|run|pause|resume|edit`: the routines in `config.toml`, from a shell. */
async function runRoutines(given: string[]): Promise<number> {
  const parsed = parseRoutinesArgs(given, process.cwd());
  if (parsed.kind === "error") {
    process.stderr.write(`${parsed.message === ROUTINES_USAGE ? USAGE : parsed.message}\n`);
    return 1;
  }
  const deps = routinesDeps();
  return runWithClient((client) => {
    switch (parsed.kind) {
      case "list":
        return runRoutinesList(client, deps);
      case "run":
        return runRoutinesRun(client, parsed, deps);
      case "pause":
      case "resume":
        return runRoutinesPause(client, parsed.name, parsed.kind === "pause", deps);
      case "edit":
        return runRoutinesEdit(client, deps);
    }
  });
}

function workflowDeps(): WorkflowDeps {
  return {
    cwd: process.cwd(),
    write: (line: string): void => {
      process.stdout.write(`${line}\n`);
    },
    error: (line: string): void => {
      process.stderr.write(`${line}\n`);
    },
    onInterrupt: (handler: () => void) => {
      process.on("SIGINT", handler);
      return () => {
        process.off("SIGINT", handler);
      };
    },
  };
}

/** `golem workflow [list]|starters|add|run|status|resume|answer`: the workflows golem found, started from a shell with their steps shown live. */
async function runWorkflow(given: string[]): Promise<number> {
  const parsed = parseWorkflowArgs(given);
  if (parsed.kind === "error") {
    process.stderr.write(`${parsed.message === WORKFLOW_USAGE ? USAGE : parsed.message}\n`);
    return 1;
  }
  const deps = workflowDeps();
  return runWithClient((client) => {
    switch (parsed.kind) {
      case "list":
        return runWorkflowList(client, deps);
      case "starters":
        return runWorkflowStarters(client, deps);
      case "add":
        return runWorkflowAdd(client, parsed, deps);
      case "check":
        return runWorkflowCheck(client, parsed, deps);
      case "run":
        return runWorkflowRun(client, parsed, deps);
      case "status":
        return runWorkflowStatus(client, parsed.runId, deps);
      case "resume":
        return runWorkflowResume(client, parsed.runId, deps, parsed.model);
      case "answer":
        return runWorkflowAnswer(client, parsed, deps);
    }
  });
}

/** `golem ask`: a session with origin `cli`. It waits for the answer, or with `--detach` prints the id. */
async function runAskCommand(given: string[]): Promise<number> {
  const parsed = parseAskArgs(given);
  if (parsed.kind === "error") {
    process.stderr.write(`${parsed.message}\n`);
    return 1;
  }
  const args: AskArgs = parsed.args;
  const gate = await daemonDown();
  if (gate !== null) {
    process.stderr.write(`${gate}\n`);
    return 1;
  }
  return runWithClient((client) =>
    runAsk(client, args, { out: (text) => process.stdout.write(text), err: (text) => process.stderr.write(text) }),
  );
}

/**
 * `golem open <id>`: the terminal chat on that session, or with `--web` the page at that session.
 * With `--notified` (a click on a notification) `[notifications] open_in` picks, and a web page that
 * has no web job behind it opens the terminal instead.
 */
async function runOpen(given: string[]): Promise<number> {
  const parsed = parseOpenArgs(given);
  if (parsed === null) {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  // With a daemon up, an unknown id is said here, not inside the chat screen.
  let openIn: "web" | "terminal" = "web";
  if ((await daemonDown()) === null) {
    const known = await runWithClient(async (client) => {
      await client.inspectSession(parsed.sessionId);
      if (parsed.notified) openIn = readOpenIn((await client.getConfig()).notifications_open_in);
      return 0;
    });
    if (known !== 0) return known;
  }
  if (parsed.notified) {
    const target = chooseTarget(parsed.sessionId, openIn, jobInstalled(launchDeps()));
    return target.kind === "web" ? openSessionPage(target.path) : openTui(parsed.sessionId);
  }
  if (parsed.web) {
    return openSessionPage(sessionPath(parsed.sessionId));
  }
  return openTui(parsed.sessionId);
}

/** The web page at `path` on the gateway, in the browser. */
function openSessionPage(path: string): Promise<number> {
  const args: WebArgs = { port: DEFAULT_WEB_PORT, portGiven: false, open: true, json: false, serve: false, path };
  return openWeb(noBrowser(process.env) ? { ...args, open: false } : args);
}

/** Runs `body` with a client, says what went wrong, and always closes the client. */
async function runWithClient(body: (client: ReturnType<typeof connectOnce>) => Promise<number>): Promise<number> {
  const client = connectOnce();
  try {
    return await body(client);
  } catch (error) {
    process.stderr.write(`${explainClient(error)}\n`);
    return 1;
  } finally {
    client.close();
  }
}

const RUN_DEPS = {
  restartDaemon: async (): Promise<void> => {
    await runDaemon(["restart"]);
  },
};

/** What `golem web` needs beyond the defaults: a first run is a daemon with no default model yet. */
function webDeps(): WebDeps {
  return {
    ...DEFAULT_WEB_DEPS,
    firstRun: async () => {
      const client = connectOnce();
      try {
        return (await client.getConfig(process.cwd())).default_model === null;
      } finally {
        client.close();
      }
    },
  };
}

async function runConfigShow(): Promise<number> {
  const client = connectOnce();
  try {
    process.stdout.write(`${formatConfig(await client.getConfig(process.cwd()))}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${explainClient(error)}\n`);
    return 1;
  } finally {
    client.close();
  }
}

async function runSkillsList(): Promise<number> {
  const client = connectOnce();
  try {
    const listed = await client.listSkills(process.cwd());
    const columns = process.stdout.isTTY ? process.stdout.columns : undefined;
    process.stdout.write(`${formatSkills(listed.skills, homedir(), columns)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${explainClient(error)}\n`);
    return 1;
  } finally {
    client.close();
  }
}

/** Run by the daemon executable, so it works with no daemon running. */
async function runSkillsCheck(path: string): Promise<number> {
  let located;
  try {
    located = locate();
  } catch (error) {
    process.stderr.write(`${explain(error)}\n`);
    return 1;
  }
  return runLocated(located.command, [...located.args, "skills", "check", resolve(path)]);
}

/** Run by the daemon executable too: it talks to the model itself and needs no daemon. */
async function runCodingBench(args: string[]): Promise<number> {
  let located;
  try {
    located = locate();
  } catch (error) {
    process.stderr.write(`${explain(error)}\n`);
    return 1;
  }
  return runLocated(located.command, [...located.args, "coding", "bench", ...args]);
}

async function runModels(refresh: boolean): Promise<number> {
  const client = connectOnce();
  try {
    process.stdout.write(`${formatModels(await client.listModels(refresh))}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${explainClient(error)}\n`);
    return 1;
  } finally {
    client.close();
  }
}

async function runCost(): Promise<number> {
  const client = connectOnce();
  try {
    process.stdout.write(`${costReportLines(await client.getCost()).join("\n")}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${explainClient(error)}\n`);
    return 1;
  } finally {
    client.close();
  }
}

/** What the recorded sessions would have cost on each route. The daemon calculates it, no model runs. */
async function runEvalRouting(given: string[]): Promise<number> {
  const parsed = parseEvalArgs(given);
  if (parsed === null) {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  const client = connectOnce();
  try {
    process.stdout.write(`${formatEvalRouting(await client.evalRouting(parsed.days, parsed.sessionId))}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${explainClient(error)}\n`);
    return 1;
  } finally {
    client.close();
  }
}

/** `golem data list|describe|query`: the data sources, and SQL on them. */
async function runData(given: string[]): Promise<number> {
  const parsed = parseDataArgs(given);
  if (parsed.kind === "help") {
    process.stdout.write(`${DATA_HELP}\n`);
    return 0;
  }
  if (parsed.kind === "error") {
    process.stderr.write(`${parsed.message}\n`);
    return 1;
  }
  const deps: DataDeps = {
    write: (text) => process.stdout.write(text),
    error: (line) => process.stderr.write(`${line}\n`),
    stdinIsTty: process.stdin.isTTY === true,
    readStdin: async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks).toString("utf8");
    },
    onInterrupt(handler) {
      process.on("SIGINT", handler);
      return () => void process.off("SIGINT", handler);
    },
    edit: (text, fileName) => editInEditor(text, fileName),
    ...(process.stdin.isTTY === true ? { readPassword: readSecret } : {}),
  };
  return runWithClient((client) => {
    switch (parsed.kind) {
      case "add":
        return runDataAdd(client, parsed, deps);
      case "refresh":
        return runDataRefresh(client, parsed, deps);
      case "snapshot":
        return runDataSnapshot(client, parsed, deps);
      case "list":
        return runDataList(client, parsed.json, deps);
      case "describe":
        return runDataDescribe(client, parsed.source, parsed.table, parsed.json, deps);
      case "notes":
        return runDataNotes(client, parsed.source, parsed.edit, deps);
      case "query":
        return runDataQuery(client, parsed, deps);
      case "export":
        return runDataExport(client, parsed, deps);
      case "queries-list":
        return runQueriesList(client, parsed.source, parsed.json, deps);
      case "queries-run":
        return runQueriesRun(client, parsed, deps);
      case "queries-save":
        return runQueriesSave(client, parsed, deps);
      case "queries-remove":
        return runQueriesRemove(client, parsed, deps);
    }
  });
}

/** Data questions measured in the service: the plan, a measurement with progress, and the kept ones. */
async function runEvalData(given: string[]): Promise<number> {
  const parsed = parseDataMeasureArgs(given);
  if (parsed.kind === "error") {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  return runWithClient((client) =>
    runDataMeasure(client, parsed, {
      now: () => new Date(),
      write: (line) => process.stdout.write(`${line}\n`),
      error: (line) => process.stderr.write(`${line}\n`),
      onInterrupt(handler) {
        process.on("SIGINT", handler);
        return () => void process.off("SIGINT", handler);
      },
    }),
  );
}

/** The helper rules measured in the service: the plan, a measurement with progress, and the kept ones. */
async function runEvalHelpers(given: string[]): Promise<number> {
  const parsed = parseHelpersArgs(given);
  if (parsed.kind === "error") {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  return runWithClient((client) =>
    runHelpers(client, parsed, {
      now: () => new Date(),
      write: (line) => process.stdout.write(`${line}\n`),
      error: (line) => process.stderr.write(`${line}\n`),
      onInterrupt(handler) {
        process.on("SIGINT", handler);
        return () => void process.off("SIGINT", handler);
      },
    }),
  );
}

async function runAuth(given: string[]): Promise<number> {
  const check = !given.includes("--no-check");
  const args = given.filter((arg) => arg !== "--no-check");
  const [action, provider, ...extra] = args;
  const named = provider !== undefined && provider.length > 0 && extra.length === 0;
  if (!(action === "list" && provider === undefined) && !((action === "set" || action === "remove") && named)) {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  let key = "";
  if (action === "set") {
    try {
      key = await readSecret(`${provider} API key: `);
    } catch (error) {
      process.stderr.write(`${explain(error)}\n`);
      return 1;
    }
    if (key.length === 0) {
      process.stderr.write("no key given\n");
      return 1;
    }
  }
  const client = connectOnce();
  try {
    if (action === "list") {
      const listed = await client.listKeys();
      process.stdout.write(`${formatKeys(listed.providers)}\n`);
    } else if (action === "set") {
      const stored = await client.setKey(provider ?? "", key, { check });
      const opens =
        stored.models === undefined || stored.models === null
          ? ""
          : ` · it works, ${stored.models} ${stored.models === 1 ? "model" : "models"}`;
      process.stdout.write(`${provider} key saved in the Keychain${opens}\n`);
    } else {
      const removed = await client.removeKey(provider ?? "");
      process.stdout.write(
        removed.removed ? `${provider} key removed from the Keychain\n` : `no ${provider} key was stored\n`,
      );
    }
    return 0;
  } catch (error) {
    process.stderr.write(`${explainClient(error)}\n`);
    if (error instanceof RpcError && error.code === KEY_UNCHECKED) {
      process.stderr.write(`to store it anyway: golem auth set ${provider} --no-check\n`);
    }
    return 1;
  } finally {
    client.close();
  }
}

/** Open an address in the default browser. The address is printed too, so a failure here costs nothing. */
function openInBrowser(url: string): void {
  openUrl(url);
}

async function runMcp(given: string[]): Promise<number> {
  const parsed = parseMcpArgs(given);
  if (parsed.kind === "error") {
    process.stderr.write(`${parsed.message}\n`);
    return 1;
  }
  if (parsed.kind === "catalog") {
    return runMcpCatalogAdd(parsed);
  }
  if (parsed.kind === "export") {
    return runMcpExport(parsed);
  }
  if (parsed.kind === "testCatalog") {
    return runMcpTestCatalog(parsed);
  }
  if (parsed.kind === "add" && parsed.options !== undefined) {
    return runMcpAddWithOptions(parsed);
  }
  if (parsed.kind !== "add" && parsed.kind !== "remove") {
    return runMcpServer(parsed);
  }
  let token = "";
  const wantsToken = parsed.kind === "add" && ("url" in parsed ? parsed.token : parsed.tokenEnv !== null);
  if (wantsToken) {
    try {
      token = await readSecret(`token for ${parsed.name}: `);
    } catch (error) {
      process.stderr.write(`${explain(error)}\n`);
      return 1;
    }
    if (token.length === 0) {
      process.stderr.write("no token given\n");
      return 1;
    }
  }
  const client = connectOnce();
  try {
    if (parsed.kind === "remove") {
      await client.removeMcpServer(parsed.name);
      process.stdout.write(`removed ${parsed.name}\n`);
    } else {
      const tokenParam = token.length > 0 ? { token } : {};
      const added = await client.addMcpServer(
        "url" in parsed
          ? { name: parsed.name, url: parsed.url, ...tokenParam }
          : {
              name: parsed.name,
              command: parsed.command,
              args: parsed.args,
              ...(parsed.tokenEnv === null ? {} : { token_env: parsed.tokenEnv }),
              ...tokenParam,
            },
      );
      process.stdout.write(`added ${parsed.name} · ${added.state}\n`);
      await testAfterAdd(client, parsed.name);
    }
    return 0;
  } catch (error) {
    process.stderr.write(`${explainClient(error)}\n`);
    return 1;
  } finally {
    client.close();
  }
}

type ServerCommand = Exclude<McpArgs, { kind: "add" | "remove" | "catalog" | "testCatalog" | "export" | "error" }>;

/** `golem mcp list|show|test|logs|enable|disable|restart|tools`: read and control the servers that are there. */
async function runMcpServer(parsed: ServerCommand): Promise<number> {
  const client = connectOnce();
  try {
    switch (parsed.kind) {
      case "list": {
        const { servers } = await client.listMcp();
        process.stdout.write(`${parsed.json ? JSON.stringify(servers, null, 2) : formatMcpList(servers)}\n`);
        return 0;
      }
      case "show": {
        const detail = await client.mcpGet(parsed.name);
        process.stdout.write(`${parsed.json ? JSON.stringify(detail, null, 2) : formatMcpDetail(detail)}\n`);
        return 0;
      }
      case "test": {
        const result = await client.mcpTest({ name: parsed.name }, (progress) => {
          const line = formatTestStep(progress);
          if (line !== null) process.stdout.write(`${line}\n`);
        });
        process.stdout.write(`${formatTestResult(result)}\n`);
        return result.ok ? 0 : 1;
      }
      case "logs":
        return await runMcpLogs(client, parsed.name, parsed.follow);
      case "edit":
        return await runMcpEdit(client, parsed.name, parsed.project, RUN_DEPS);
      case "import":
        return await runMcpImport(client, parsed.from, parsed.all, parsed.project);
      case "enable":
      case "disable": {
        const enabled = parsed.kind === "disable" ? false : parsed.onDemand ? "on_demand" : true;
        const server = await client.setMcpEnabled(parsed.name, enabled);
        const how = enabled === "on_demand" ? "on demand" : enabled ? "on" : "off";
        process.stdout.write(`${parsed.name} is ${how} · ${server.state}\n`);
        return 0;
      }
      case "restart": {
        const server = await client.restartMcp(parsed.name);
        process.stdout.write(`${parsed.name} · ${server.state}\n`);
        return 0;
      }
      case "login":
        return await runMcpLogin(client, parsed.name, {
          open: openInBrowser,
          write: (line) => process.stdout.write(`${line}\n`),
          error: (line) => process.stderr.write(`${line}\n`),
          timeoutMs: LOGIN_TIMEOUT_MS,
        });
      case "logout": {
        const server = await client.mcpLogout(parsed.name);
        process.stdout.write(`signed out of ${parsed.name} · ${server.state === "needs_auth" ? "needs sign-in" : server.state}\n`);
        return 0;
      }
      case "tools": {
        if (parsed.hide.length === 0 && parsed.show.length === 0) {
          process.stdout.write(`${formatMcpTools(await client.mcpTools(parsed.name))}\n`);
          return 0;
        }
        const detail = await client.mcpGet(parsed.name);
        const change = changeToolFilter(detail.config, parsed.hide, parsed.show);
        if (!change.ok) {
          process.stderr.write(`${change.message}\n`);
          return 1;
        }
        await client.updateMcpServer({ name: parsed.name, config: change.config });
        process.stdout.write(`${formatMcpTools(await client.mcpTools(parsed.name))}\n`);
        return 0;
      }
    }
  } catch (error) {
    process.stderr.write(`${explainClient(error)}\n`);
    return 1;
  } finally {
    client.close();
  }
}

/** The last lines of a server's log, then with `-f` the new ones until Ctrl-C. */
async function runMcpLogs(client: ReturnType<typeof connectOnce>, name: string, follow: boolean): Promise<number> {
  const stop = follow
    ? client.onMcpLog((batch) => {
        if (batch.name === name) for (const line of batch.lines) process.stdout.write(`${formatLogLine(line)}\n`);
      })
    : () => undefined;
  const { lines } = await client.mcpLogs(name);
  for (const line of lines) process.stdout.write(`${formatLogLine(line)}\n`);
  if (!follow) return 0;
  await new Promise<void>((done) => process.once("SIGINT", () => done()));
  stop();
  return 0;
}

/** `golem mcp export`: print the servers as another app's JSON. Secret values never leave the Keychain. */
async function runMcpExport(parsed: Extract<McpArgs, { kind: "export" }>): Promise<number> {
  const client = connectOnce();
  let sessionId: string | undefined;
  try {
    if (parsed.scope === "project") {
      sessionId = (await client.createSession({ cwd: process.cwd() })).session_id;
    }
    const { servers } = await client.listMcp(sessionId);
    const details = [];
    for (const server of servers) {
      const detail = await client.mcpGet(server.name, sessionId);
      if (detail.scope === parsed.scope) details.push(detail);
    }
    const made = exportServers(details, parsed.format);
    process.stdout.write(`${made.json}\n`);
    if (details.length === 0) process.stderr.write(`no ${parsed.scope} servers to export\n`);
    for (const note of made.notes) process.stderr.write(`${note}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${explainClient(error)}\n`);
    return 1;
  } finally {
    if (sessionId !== undefined) await client.closeSession(sessionId).catch(() => undefined);
    client.close();
  }
}

/** The answers a catalog entry asks for: typed values from `--input` or their defaults, and each secret, hidden. */
async function catalogAnswers(
  client: ReturnType<typeof connectOnce>,
  id: string,
  name: string | null,
  given: Record<string, string>,
): Promise<ReturnType<typeof entryParams> | null> {
  const { entries } = await client.mcpCatalog();
  const entry = findEntry(entries, id);
  if (entry === null) {
    process.stderr.write(`${id} is not in the catalog. It has: ${entries.map((each) => each.id).join(", ")}\n`);
    return null;
  }
  if (!entryAvailable(entry)) {
    process.stderr.write(`${entry.title}: ${entry.reason ?? "not available"}\n`);
    return null;
  }
  const unknown = Object.keys(given).filter((key) => !entryInputs(entry).some((input) => input.id === key));
  if (unknown.length > 0) {
    process.stderr.write(`${entry.id} has no input ${unknown.join(", ")}\n`);
    return null;
  }
  const values: Record<string, string> = {};
  for (const input of entryInputs(entry)) {
    if (input.kind === "secret") {
      values[input.id] = await readSecret(`${input.label.toLowerCase()} for ${name ?? entry.name}: `);
    } else {
      values[input.id] = given[input.id] ?? inputDefault(input, process.cwd());
    }
    const error = inputError(input, values[input.id] ?? "");
    if (error !== null) {
      process.stderr.write(`${error}${input.kind === "secret" ? "" : ` Give it with --input ${input.id}=<value>.`}\n`);
      return null;
    }
  }
  const params = entryParams(entry, values);
  return name === null ? params : { ...params, name };
}

/** `golem mcp add --catalog <id>`: the daemon fills the entry's template. Secrets are asked for, hidden. Then the server is tested. */
async function runMcpCatalogAdd(parsed: Extract<McpArgs, { kind: "catalog" }>): Promise<number> {
  return runWithClient(async (client) => {
    const params = await catalogAnswers(client, parsed.id, parsed.name, parsed.inputs);
    if (params === null) return 1;
    const added = await client.addMcpServer(params);
    process.stdout.write(`added ${added.name} · ${added.state}\n`);
    await testAfterAdd(client, added.name);
    return 0;
  });
}

/** `golem mcp test --catalog <id>`: start a catalog entry without saving it. */
async function runMcpTestCatalog(parsed: Extract<McpArgs, { kind: "testCatalog" }>): Promise<number> {
  return runWithClient(async (client) => {
    const params = await catalogAnswers(client, parsed.id, parsed.name, parsed.inputs);
    if (params === null) return 1;
    const result = await client.mcpTest(
      { catalogId: parsed.id, inputs: params.inputs ?? {}, secrets: params.secrets ?? {}, ...(parsed.name === null ? {} : { name: parsed.name }) },
      (progress) => {
        const line = formatTestStep(progress);
        if (line !== null) process.stdout.write(`${line}\n`);
      },
    );
    process.stdout.write(`${formatTestResult(result)}\n`);
    return result.ok ? 0 : 1;
  });
}

/** `golem mcp add` with `--env`, `--header`, `--cwd`, `--on-demand`, `--project`, `--timeout`, or `--approval`. */
async function runMcpAddWithOptions(parsed: Extract<McpArgs, { kind: "add" }>): Promise<number> {
  const made = planAdd(parsed);
  if (!made.ok) {
    process.stderr.write(`${made.message}\n`);
    return 1;
  }
  const { plan } = made;
  if (plan.secrets.some((slot) => slot.value !== null)) {
    process.stderr.write("a value on the command line shows in your shell's history: give just the name (--env NAME) to be asked, hidden\n");
  }
  const secrets: Record<string, string> = {};
  for (const slot of plan.secrets) {
    const value = slot.value ?? (await readSecret(`${slot.label}: `));
    if (value.length === 0) {
      process.stderr.write(`no value given for ${slot.label}\n`);
      return 1;
    }
    secrets[slot.ref] = value;
  }
  return runWithClient(async (client) => {
    const sessionId = plan.scope === "project" ? await projectSession(client) : undefined;
    try {
      const added = await client.addMcpServer({
        name: parsed.name,
        config: plan.config,
        secrets,
        scope: plan.scope,
        ...(sessionId === undefined ? {} : { session_id: sessionId }),
      });
      process.stdout.write(`added ${added.name} · ${added.state}\n`);
      await testAfterAdd(client, parsed.name, sessionId);
      return 0;
    } finally {
      if (sessionId !== undefined) await client.closeSession(sessionId).catch(() => undefined);
    }
  });
}

async function runVersion(): Promise<number> {
  process.stdout.write(`${formatCliVersion(GOLEM_VERSION, await readDaemonVersion(), runningFromApp() ? "app" : null)}\n`);
  return 0;
}

async function readDaemonVersion(): Promise<string | null> {
  return (await readDaemonStatus())?.version ?? null;
}

async function readDaemonStatus(): Promise<DaemonStatus | null> {
  const client = connectOnce();
  try {
    return await client.status();
  } catch {
    return null;
  } finally {
    client.close();
  }
}

function connectOnce() {
  return connectGolem({
    socketPath: resolveSocketPath(),
    clientName: "cli",
    reconnect: false,
    connectTimeoutMs: 2_000,
    heartbeatMs: 60_000,
  });
}

async function runStatus(): Promise<number> {
  const client = connectOnce();
  try {
    const status = await client.status();
    process.stdout.write(`${formatStatus(status)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${explainClient(error)}\n`);
    return 1;
  } finally {
    client.close();
  }
}

async function runDoctorCommand(mcp: boolean): Promise<number> {
  let located: DaemonCommand | { error: string };
  try {
    located = locate();
  } catch (error) {
    located = { error: explain(error) };
  }
  const checks = await runDoctor({
    cliVersion: GOLEM_VERSION,
    located,
    daemonChecks: async (daemon) =>
      parseChecks(
        await captureLocated(daemon.command, [...daemon.args, "doctor", ...(mcp ? ["--mcp"] : [])]),
      ),
    readStatus: readDaemonStatus,
    web: webJobCheck,
    ...(runningFromApp() ? { install: "app (the desktop app)" } : {}),
  });
  process.stdout.write(`${formatDoctor(checks)}\n`);
  return doctorExitCode(checks);
}

function locate(): DaemonCommand {
  return locateDaemon({
    golemDaemon: process.env["GOLEM_DAEMON"],
    // Homebrew's bin/golem is a link into the keg, where libexec/ sits.
    execPath: realpathSync(process.execPath),
    startDir: import.meta.dirname,
    exists: existsSync,
    workspaceRoot: (start) => {
      try {
        return findWorkspaceRoot(start);
      } catch {
        return null;
      }
    },
  });
}

async function runDaemon(args: string[]): Promise<number> {
  let located;
  try {
    located = locate();
  } catch (error) {
    process.stderr.write(`${explain(error)}\n`);
    return 1;
  }
  const restarting = args.length === 1 && args[0] === "restart";
  const previous = restarting ? await readDaemonStatus() : null;
  const exitCode = await runLocated(located.command, [...located.args, "daemon", ...args]);
  if (!restarting || exitCode !== 0) {
    return exitCode;
  }
  const restarted = await awaitRestart(previous?.pid ?? null, {
    readStatus: readDaemonStatus,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    timeoutMs: RESTART_TIMEOUT_MS,
    pollMs: 200,
  });
  const report = formatRestarted(restarted, RESTART_TIMEOUT_MS);
  if (restarted === null) {
    process.stderr.write(`${report}\n`);
    return 1;
  }
  process.stdout.write(`${report}\n`);
  await restartWebJobIfInstalled();
  return 0;
}

/** After the daemon restarted, an installed web job restarts too, so the page is never an old one. */
function restartWebJobIfInstalled(): Promise<void> {
  const deps = launchDeps();
  return restartWebWithDaemon(
    () => Promise.resolve(kickstart(deps)),
    () => jobInstalled(deps),
    (line) => process.stderr.write(`${line}\n`),
  );
}

/** `golem install`: the service, then the web page's job. `quiet` leaves the web job's own line out. */
async function runInstall(quiet: boolean): Promise<number> {
  const exitCode = await runDaemon(["install"]);
  return exitCode === 0 ? runWebJob("install", null, quiet) : exitCode;
}

/** `golem uninstall`: the web page's job, then the service. `~/.golem` stays. */
async function runUninstall(): Promise<number> {
  const web = await runWebJob("uninstall", null, false);
  const daemon = await runDaemon(["uninstall"]);
  return web === 0 && daemon === 0 ? 0 : 1;
}

/** `golem web install [--port N]` and `golem web uninstall`. */
async function runWebJob(kind: "install" | "uninstall", port: number | null, quiet: boolean): Promise<number> {
  const deps = launchDeps();
  const result = kind === "install" ? await installWebJob(deps, port) : uninstallWebJob(deps);
  if (!quiet && result.out.length > 0) {
    process.stdout.write(`${result.out.join("\n")}\n`);
  }
  if (result.err.length > 0) {
    process.stderr.write(`${result.err.join("\n")}\n`);
  }
  return result.ok ? 0 : 1;
}

/** The `web` line of `golem doctor`. */
async function webJobCheck(): Promise<Check> {
  const deps = launchDeps();
  const path = webPlistPath(deps);
  const plist = jobInstalled(deps);
  let program: string[] | null = null;
  try {
    if (deps.service === "run-key") program = runValueProgram(deps);
    else program = plist ? jobProgram(deps, readFileSync(path, "utf8")) : null;
  } catch {
    program = null;
  }
  const found = plist ? await findLiveQuietly(resolveRunDir()) : null;
  return webCheck({
    cliVersion: GOLEM_VERSION,
    plist,
    program: program?.[0] ?? null,
    programExists: program !== null && existsSync(program[0] ?? ""),
    loaded: plist && jobLoaded(deps),
    manager: deps.service === "systemd" || deps.service === "run-key" ? deps.service : "launchd",
    live: found === null ? null : { port: found.port, version: found.health.version },
  });
}

/** Waits until the web job's gateway answers, for the question's Enter. */
async function waitForWebJob(): Promise<boolean> {
  const runDir = resolveRunDir();
  const deadline = Date.now() + WEB_START_TIMEOUT_MS;
  for (;;) {
    if ((await findLiveQuietly(runDir))?.health.kept === true) {
      return true;
    }
    if (Date.now() >= deadline) {
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** `golem daemon restart` for the chat screen: no output, and an error when it does not come back. */
async function restartQuietly(): Promise<void> {
  const located = locate();
  const previous = await readDaemonStatus();
  await captureLocated(located.command, [...located.args, "daemon", "restart"]);
  const restarted = await awaitRestart(previous?.pid ?? null, {
    readStatus: readDaemonStatus,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    timeoutMs: RESTART_TIMEOUT_MS,
    pollMs: 200,
  });
  if (restarted === null) {
    throw new Error(formatRestarted(null, RESTART_TIMEOUT_MS));
  }
  await restartWebJobIfInstalled();
}

async function runLocated(command: string, args: string[]): Promise<number> {
  const child = spawn(command, args, { stdio: "inherit" });
  return await new Promise((resolve) => {
    child.on("error", (error) => {
      process.stderr.write(`${error.message}\n`);
      resolve(1);
    });
    child.on("exit", (exitCode) => {
      resolve(exitCode ?? 1);
    });
  });
}

/** Run the daemon executable and return what it printed. Throws when it fails. */
async function captureLocated(command: string, args: string[]): Promise<string> {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
  const exitCode = await new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      resolve(code ?? 1);
    });
  });
  if (exitCode !== 0) {
    const detail = Buffer.concat(err).toString("utf8").trim().split("\n").at(-1) ?? "";
    throw new Error(detail.length > 0 ? detail : `exit code ${exitCode}`);
  }
  return Buffer.concat(out).toString("utf8");
}

/**
 * The chat screen. With no service it opens on the setup window, which asks
 * whether golem may start one. A daemon it starts for this terminal stops when golem quits.
 */
async function openTui(sessionId?: string): Promise<number> {
  const owned: { session: SessionDaemon | null } = { session: null };
  const daemon = async (...args: string[]): Promise<void> => {
    const located = locate();
    await captureLocated(located.command, [...located.args, "daemon", ...args]);
  };
  try {
    const tui = await import("@golem/tui");
    await tui.runTui({
      ...(sessionId === undefined ? {} : { sessionId }),
      service: {
        startError: readStartError,
        installed: () => existsSync(LAUNCH_AGENT),
        agentLoaded: launchAgentLoaded,
        restart: restartQuietly,
        install: async () => {
          await daemon("install");
          const web = await installWebJob(launchDeps(), null);
          if (!web.ok) {
            throw new Error(web.err.join("\n"));
          }
        },
        uninstall: async () => {
          await daemon("uninstall");
          const web = uninstallWebJob(launchDeps());
          if (!web.ok) {
            throw new Error(web.err.join("\n"));
          }
        },
        serve: () => {
          owned.session?.stop();
          owned.session = serveForThisWindow(locate());
          return owned.session;
        },
        windowDaemon: () => (owned.session === null || owned.session.exited() ? null : owned.session),
        logTail: () => logTail(join(resolveGolemHome(), "logs", "launchd.stderr.log"), 8),
      },
    });
    return 0;
  } finally {
    owned.session?.stop();
  }
}

/** launchd has the job loaded, and the program its plist names is still there. */
function launchAgentLoaded(): boolean {
  if (!existsSync(LAUNCH_AGENT)) {
    return false;
  }
  const program = spawnSync("plutil", ["-extract", "ProgramArguments.0", "raw", "-o", "-", LAUNCH_AGENT], {
    encoding: "utf8",
  });
  if (program.status !== 0 || !existsSync(program.stdout.trim())) {
    return false;
  }
  const job = spawnSync("launchctl", ["print", `gui/${process.getuid?.() ?? 0}/dev.golem.daemon`], { stdio: "ignore" });
  return job.status === 0;
}

/** The last `count` lines of a log file, or none when it can't be read. */
function logTail(file: string, count: number): string[] {
  try {
    return readFileSync(file, "utf8").trimEnd().split("\n").slice(-count);
  } catch {
    return [];
  }
}

/**
 * `golem web` checks the daemon first, so the page does not open on "daemon down".
 * In a terminal it asks the question `golem` asks. With `--no-open` or `--json`
 * it never asks: with no daemon it says why or what to run, and exits 1.
 */
async function openWeb(args: WebArgs): Promise<number> {
  if (!args.open) {
    const down = await daemonDown();
    if (down !== null) {
      process.stderr.write(`${down}\n`);
      return 1;
    }
    return runWeb(args, webDeps());
  }
  const gate = await gateService(serviceGate());
  if (gate.kind === "exit") {
    return gate.code;
  }
  try {
    return await runWeb(args, webDeps());
  } finally {
    gate.session?.stop();
  }
}

/** Null when a daemon answers. Otherwise what a command that needs one prints. */
async function daemonDown(): Promise<string | null> {
  const client = connectOnce();
  try {
    await client.status();
    return null;
  } catch (error) {
    return explainClient(error);
  } finally {
    client.close();
  }
}

function serviceGate(): Gate {
  return {
    answers: async () => (await readDaemonStatus()) !== null,
    installed: () => existsSync(LAUNCH_AGENT),
    interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
    ask: readChoice,
    install: async () => (await runInstall(true)) === 0,
    waitForPage: waitForWebJob,
    serve: () => {
      const located = locateOrSay();
      return located === null ? null : serveForThisWindow(located);
    },
    waitUntilAnswers: async (giveUp) =>
      (await awaitRestart(null, {
        readStatus: readDaemonStatus,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        now: () => Date.now(),
        timeoutMs: FIRST_START_TIMEOUT_MS,
        pollMs: 200,
        giveUp,
      })) !== null,
    write: (text) => process.stdout.write(text),
  };
}

function locateOrSay(): DaemonCommand | null {
  try {
    return locate();
  } catch (error) {
    process.stderr.write(`${explain(error)}\n`);
    return null;
  }
}

/**
 * The daemon as a child of this process. It logs to ~/.golem/logs itself; stderr
 * is kept only for a crash before it answers, and read all along so it never blocks.
 */
function serveForThisWindow(located: DaemonCommand): SessionDaemon {
  const child = spawn(located.command, [...located.args, "run"], { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-4_000);
  });
  let failed = false;
  child.on("error", (error) => {
    failed = true;
    stderr += `${error.message}\n`;
  });
  // SIGTERM lets the daemon cancel running answers, keep what they said, and release its lock.
  const stop = (): void => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
    }
  };
  // Closing the terminal sends SIGHUP, and nothing runs on "exit" after a signal: stop it here too.
  const onSignal = (signal: NodeJS.Signals): void => {
    stop();
    process.exit(signal === "SIGHUP" ? 129 : 143);
  };
  process.on("exit", stop);
  process.once("SIGHUP", onSignal);
  process.once("SIGTERM", onSignal);
  return {
    stop: () => {
      process.off("exit", stop);
      process.off("SIGHUP", onSignal);
      process.off("SIGTERM", onSignal);
      stop();
    },
    output: () => stderr,
    exited: () => child.exitCode !== null || child.signalCode !== null || failed,
  };
}

function explain(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return isDaemonDown(message) ? `daemon is not running (${message})` : message;
}

/** For a command that talks to the daemon: when none answers, why, or the one command that starts it. */
function explainClient(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return isDaemonDown(message)
    ? explainDaemonDown(message, readStartError(), existsSync(LAUNCH_AGENT))
    : message;
}
