import type { GolemClient } from "@golem/client";

import {
  DATA_BASE,
  formatDataAsks,
  formatDataEnd,
  formatDataLine,
  formatDataList,
  formatDataMeasurement,
  formatDataPlan,
  type DataArgs,
} from "./eval-data-format.ts";
import { costLine, memoryLine, refusals, riskLines } from "./eval-helpers-format.ts";
import { follow, type HelpersDeps } from "./eval-helpers-run.ts";

/** What `golem eval data` needs from the service: a scripted client stands in for it in the tests. */
export type DataClient = Pick<
  GolemClient,
  "evalsDataPlan" | "evalsDataStart" | "evalsDataList" | "evalsDataGet" | "evalsDataPin" | "evalsStop" | "evalsResume" | "evalsDelete" | "onEval"
>;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The hooks that follow a data measurement: a line for each question, then the summary. */
function hooks(client: DataClient, deps: HelpersDeps) {
  return {
    async line(progress: Parameters<typeof formatDataLine>[0]): Promise<string | null> {
      if (progress.state === "running") return null;
      // The line says right or wrong, so the run is read once it has ended.
      return formatDataLine(progress, (await client.evalsDataGet(progress.id)).measurement);
    },
    async finish(id: string): Promise<number> {
      const found = (await client.evalsDataGet(id)).measurement;
      deps.write("");
      for (const line of formatDataEnd(found, deps.now())) deps.write(line);
      deps.write("");
      deps.write(`${DATA_BASE} show ${id}   the questions and the answers`);
      return found.state === "done" ? 0 : 1;
    },
  };
}

async function runStart(client: DataClient, args: Extract<DataArgs, { kind: "start" }>, deps: HelpersDeps): Promise<number> {
  const models = Object.keys(args.models).length > 0 ? args.models : undefined;
  const plan = await client.evalsDataPlan(args.arms.length > 0 ? args.arms : undefined, models, args.who);
  if (args.arms.length === 0) {
    deps.write(formatDataPlan(plan.arms, plan.questions ?? [], plan.running, args.who));
    return 0;
  }
  const refused = refusals(plan.arms, args.arms, args.allowTight, args.ownRisk);
  if (refused.length > 0) {
    for (const line of refused) deps.error(line);
    deps.error("nothing was started.");
    return 1;
  }
  const chosen = plan.arms.filter((arm) => args.arms.includes(arm.name));
  for (const arm of chosen) {
    if (arm.kind === "local") deps.write(memoryLine(arm));
  }
  if (args.ownRisk) for (const line of riskLines(plan.arms, args.arms)) deps.write(line);
  const cost = costLine(plan.arms, args.arms);
  if (cost !== null) {
    deps.write(cost);
    deps.write("        the questions and the query results go to that provider");
  }
  const [first, ...more] = args.arms;
  if (first === undefined) return 1;
  const total = plan.questions?.length ?? 0;
  return follow(
    client,
    async () =>
      (
        await client.evalsDataStart({
          arms: [first, ...more],
          ...(models === undefined ? {} : { models }),
          who: args.who,
          allow_tight: args.allowTight,
          ...(args.ownRisk ? { own_risk: true } : {}),
        })
      ).id,
    deps,
    (id) => [`started in the golem service as measurement ${id} (${total} questions). Ctrl-C leaves it running.`, ""],
    hooks(client, deps),
    DATA_BASE,
  );
}

async function runResume(client: DataClient, args: Extract<DataArgs, { kind: "resume" }>, deps: HelpersDeps): Promise<number> {
  try {
    return await follow(
      client,
      async () => (await (args.ownRisk ? client.evalsResume(args.id, args.allowTight, true) : client.evalsResume(args.id, args.allowTight))).id,
      deps,
      (id) => [`resumed measurement ${id} in the golem service. Ctrl-C leaves it running.`, ""],
      hooks(client, deps),
      DATA_BASE,
    );
  } catch (error) {
    const text = message(error);
    const hint =
      /own risk|--own-risk/i.test(text) && !args.ownRisk
        ? " Save your work, then add --own-risk to run it anyway."
        : /tight/i.test(text) && !args.allowTight
          ? " Save your work in other apps, then add --allow-tight."
          : "";
    deps.error(`${text}${hint}`);
    return 1;
  }
}

async function runStop(client: DataClient, id: string | undefined, deps: HelpersDeps): Promise<number> {
  let target = id;
  if (target === undefined) {
    const running = (await client.evalsDataPlan()).running;
    if (running === null || running === undefined) {
      deps.error("no measurement is running");
      return 1;
    }
    target = running;
  }
  const { stopped } = await client.evalsStop(target);
  if (!stopped) {
    deps.error(`measurement ${target} is not running`);
    return 1;
  }
  deps.write(`stopped measurement ${target}. The runs done are kept: ${DATA_BASE} resume ${target} plays the rest.`);
  return 0;
}

/** `golem eval data …`: the plan, a measurement and its progress, and the ones kept on this Mac. Returns the exit code. */
export async function runDataMeasure(client: DataClient, args: DataArgs, deps: HelpersDeps): Promise<number> {
  try {
    switch (args.kind) {
      case "start":
        return await runStart(client, args, deps);
      case "list":
        deps.write(formatDataList((await client.evalsDataList()).measurements ?? [], deps.now()));
        return 0;
      case "asks":
        deps.write(formatDataAsks((await client.evalsDataPlan()).questions ?? []));
        return 0;
      case "show":
        deps.write(
          formatDataMeasurement((await client.evalsDataGet(args.id)).measurement, deps.now(), {
            ...(args.ask === undefined ? {} : { ask: args.ask }),
            verbose: args.verbose,
          }),
        );
        return 0;
      case "stop":
        return await runStop(client, args.id, deps);
      case "resume":
        return await runResume(client, args, deps);
      case "pin": {
        const found = (await client.evalsDataGet(args.id)).measurement;
        const { pinned } = await client.evalsDataPin(args.id, args.pinned);
        const models = found.arms.map((arm) => arm.model).join(", ");
        deps.write(
          pinned
            ? `pinned measurement ${args.id}. Later measurements of ${models} compare with it.`
            : `unpinned measurement ${args.id}. Later measurements of ${models} compare with the last one that finished.`,
        );
        return 0;
      }
      case "delete": {
        const { deleted } = await client.evalsDelete(args.id);
        if (!deleted) {
          deps.error(`measurement ${args.id} was not deleted`);
          return 1;
        }
        deps.write(`deleted measurement ${args.id}`);
        return 0;
      }
      case "error":
        return 1;
    }
  } catch (error) {
    deps.error(message(error));
    return 1;
  }
}
