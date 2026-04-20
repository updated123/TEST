import fs from "node:fs/promises";
import path from "node:path";

import type { Flags } from "../cli.types";
import {
  readComputerUseSessionProjection,
  readEvalRunProjection,
  syncChangedComputerUseSessionProjections,
  syncChangedEvalRunProjections,
  type StoredComputerUseSessionProjection,
  type StoredEvalRunProjection,
  listEvalRunProjectionRows,
} from "../db/projectors";
import { runReceiptDstAudit, renderReceiptDstAuditText } from "./dst";
import { DATA_DIR, ROOT } from "./runtime";
import { asIntegerFlag, asString } from "./shared";
import { computerUseSessionStream, evalRunStream } from "../services/eval/receipts";
import { listEvalScenarioPaths } from "../services/eval/scenarios";
import { runEvalBatch, runEvalScenario } from "../services/eval/run";

const renderOutput = (value: string | unknown, asJson: boolean): string =>
  asJson ? `${JSON.stringify(value, null, 2)}\n` : `${String(value).replace(/\n?$/, "\n")}`;

const printEvalOutput = async (input: {
  readonly flags: Flags;
  readonly asJson: boolean;
  readonly value: string | unknown;
}): Promise<void> => {
  const payload = renderOutput(input.value, input.asJson);
  const outputFile = asString(input.flags, "output-file");
  if (!outputFile) {
    process.stdout.write(payload);
    return;
  }
  const resolvedPath = path.resolve(outputFile);
  await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
  await fs.writeFile(resolvedPath, payload, "utf-8");
  process.stdout.write(input.asJson
    ? `${JSON.stringify({ ok: true, outputFile: resolvedPath }, null, 2)}\n`
    : `wrote ${resolvedPath}\n`);
};

const renderEvalProjectionText = (run: StoredEvalRunProjection, session?: StoredComputerUseSessionProjection): string => [
  "Receipt Eval Inspect",
  `Run ID: ${run.runId}`,
  `Scenario: ${run.scenarioId}`,
  `Kind: ${run.kind}`,
  `Status: ${run.status}`,
  `Started: ${new Date(run.startedAt).toISOString()}`,
  `Completed: ${run.completedAt ? new Date(run.completedAt).toISOString() : "n/a"}`,
  `Summary: ${run.summary ?? "n/a"}`,
  `Artifacts: ${run.artifactsRoot}`,
  run.workspacePath ? `Workspace: ${run.workspacePath}` : undefined,
  session ? `Computer-use session: ${session.sessionId} state=${session.currentStateId ?? "unknown"} status=${session.status}` : undefined,
].filter((line): line is string => Boolean(line)).join("\n");

const renderEvalReportText = (runs: ReadonlyArray<StoredEvalRunProjection>): string => {
  const passed = runs.filter((run) => run.status === "completed").length;
  const total = runs.length;
  const abstractionMissRate = runs.filter((run) =>
    run.scorecard.hybrid.wrongSubsystemChoice === "weak",
  ).length / Math.max(1, total);
  const revertRate = runs.reduce((sum, run) => sum + run.scorecard.deterministic.revertRate, 0) / Math.max(1, total);
  const handoffCompleteness = runs.filter((run) =>
    run.scorecard.deterministic.handoffCompleteness === "strong",
  ).length / Math.max(1, total);
  return [
    "Receipt Eval Report",
    `Runs: ${total}`,
    `Pass rate: ${passed}/${total}`,
    `Abstraction miss rate: ${abstractionMissRate.toFixed(2)}`,
    `Revert rate: ${revertRate.toFixed(2)}`,
    `Strong handoff completeness rate: ${handoffCompleteness.toFixed(2)}`,
    "",
    ...runs.map((run) =>
      `- ${run.runId} [${run.kind}] status=${run.status} overall=${run.scorecard.overallScore}/${run.scorecard.maxScore} scenario=${run.scenarioId}`),
  ].join("\n");
};

export const commandEval = async (args: ReadonlyArray<string>, flags: Flags): Promise<void> => {
  const subcommand = args[0];
  if (!subcommand) throw new Error("eval subcommand is required");
  const asJson = flags.json === true || flags.json === "true";

  switch (subcommand) {
    case "run": {
      const scenario = args[1];
      if (!scenario) throw new Error("eval run requires a scenario id or path");
      const result = await runEvalScenario({
        dataDir: DATA_DIR,
        repoRoot: ROOT,
        scenarioIdOrPath: scenario,
      });
      await syncChangedEvalRunProjections(DATA_DIR);
      await syncChangedComputerUseSessionProjections(DATA_DIR);
      await printEvalOutput({
        flags,
        asJson,
        value: asJson ? result : `completed ${result.runId} (${result.status})`,
      });
      return;
    }
    case "batch": {
      const scenarioDir = args[1];
      const result = await runEvalBatch({
        dataDir: DATA_DIR,
        repoRoot: ROOT,
        scenarioDir,
      });
      await syncChangedEvalRunProjections(DATA_DIR);
      await syncChangedComputerUseSessionProjections(DATA_DIR);
      await printEvalOutput({
        flags,
        asJson,
        value: asJson
          ? result
          : `ran ${result.scenarioCount} scenario(s): passed=${result.passed} failed=${result.failed}`,
      });
      return;
    }
    case "report": {
      await syncChangedEvalRunProjections(DATA_DIR);
      const limit = Math.max(1, Math.min(asIntegerFlag(flags, "limit") ?? 20, 200));
      const runs = listEvalRunProjectionRows(DATA_DIR, { limit });
      await printEvalOutput({
        flags,
        asJson,
        value: asJson ? { runs } : renderEvalReportText(runs),
      });
      return;
    }
    case "inspect": {
      await syncChangedEvalRunProjections(DATA_DIR);
      await syncChangedComputerUseSessionProjections(DATA_DIR);
      const runId = args[1];
      if (!runId) throw new Error("eval inspect requires a run id");
      const run = readEvalRunProjection(DATA_DIR, runId);
      if (!run) throw new Error(`eval run '${runId}' not found`);
      const session = run.computerUseSessionId
        ? readComputerUseSessionProjection(DATA_DIR, run.computerUseSessionId)
        : undefined;
      await printEvalOutput({
        flags,
        asJson,
        value: asJson ? { run, session } : renderEvalProjectionText(run, session),
      });
      return;
    }
    case "replay": {
      await syncChangedEvalRunProjections(DATA_DIR);
      await syncChangedComputerUseSessionProjections(DATA_DIR);
      const runId = args[1];
      if (!runId) throw new Error("eval replay requires a run id");
      const run = readEvalRunProjection(DATA_DIR, runId);
      if (!run) throw new Error(`eval run '${runId}' not found`);
      const evalDst = await runReceiptDstAudit(DATA_DIR, { prefix: evalRunStream(runId) });
      const sessionDst = run.computerUseSessionId
        ? await runReceiptDstAudit(DATA_DIR, { prefix: computerUseSessionStream(run.computerUseSessionId) })
        : undefined;
      await printEvalOutput({
        flags,
        asJson,
        value: asJson
          ? { run, evalDst, sessionDst }
          : [
              renderEvalProjectionText(run),
              "",
              renderReceiptDstAuditText(evalDst, { limit: 10 }),
              sessionDst ? `\n${renderReceiptDstAuditText(sessionDst, { limit: 10 })}` : "",
            ].join("\n"),
      });
      return;
    }
    case "list-scenarios": {
      const scenarioDir = args[1];
      const scenarios = await listEvalScenarioPaths({
        repoRoot: ROOT,
        scenarioDir,
      });
      await printEvalOutput({
        flags,
        asJson,
        value: asJson ? { scenarios } : scenarios.join("\n"),
      });
      return;
    }
    default:
      throw new Error(`Unknown eval subcommand '${subcommand}'`);
  }
};
