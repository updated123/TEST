import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { LocalCodexExecutor } from "../../adapters/codex-executor";
import { HubGit } from "../../adapters/hub-git";
import type { ComputerUseAction, ComputerUseSessionState } from "../../modules/computer-use";
import { initialComputerUseSessionState, reduceComputerUseSession } from "../../modules/computer-use";
import type { EvalHandoffSection, EvalScorecard } from "../../modules/eval";
import { repoKeyForRoot } from "../factory-chat-profiles";
import { runFactoryChecks } from "../factory/check-runner";
import { parseJsonObjectCandidate } from "../factory/worker-results";
import { evalRunArtifactPaths, ensureEvalArtifactRoot } from "./artifacts";
import { captureEvalGroundingSnapshot, missingGroundingKeys } from "./grounding";
import { scoreComputerUseScenario, scoreSoftwareScenario } from "./oracle";
import { appendEvalReceipt, computerUseSessionStream, evalRunStream } from "./receipts";
import { loadEvalScenario, listEvalScenarioPaths, resolveScenarioPath } from "./scenarios";
import {
  computerUseActionDecisionJsonSchema,
  computerUseActionDecisionSchema,
  evalSoftwareHandoffJsonSchema,
  evalSoftwareHandoffSchema,
  requiredHandoffSections,
  type ComputerUseEvalScenario,
  type EvalGroundingSnapshot,
  type EvalOracleResult,
  type EvalScenario,
  type EvalSoftwareHandoff,
  type SoftwareEvalScenario,
} from "./types";

const execFileAsync = promisify(execFile);

type RunTimelineEntry = {
  readonly ts: number;
  readonly stream: string;
  readonly type: string;
  readonly detail?: string;
};

export type EvalRunResult = {
  readonly runId: string;
  readonly stream: string;
  readonly scenarioId: string;
  readonly kind: EvalScenario["kind"];
  readonly status: "completed" | "failed";
  readonly startedAt: number;
  readonly completedAt: number;
  readonly repoRoot?: string;
  readonly workspacePath?: string;
  readonly sessionId?: string;
  readonly scorecard: EvalScorecard;
  readonly summary: string;
  readonly artifacts: ReturnType<typeof evalRunArtifactPaths>;
};

export type EvalBatchResult = {
  readonly scenarioCount: number;
  readonly passed: number;
  readonly failed: number;
  readonly runs: ReadonlyArray<EvalRunResult>;
};

type SoftwareExecutionResult = {
  readonly repoRoot: string;
  readonly workspacePath: string;
  readonly baseHash?: string;
  readonly branchName?: string;
  readonly grounding: EvalGroundingSnapshot;
  readonly missingGrounding: ReadonlyArray<string>;
  readonly handoff: EvalSoftwareHandoff;
  readonly missingSections: ReadonlyArray<EvalHandoffSection>;
  readonly checkResults: ReadonlyArray<{
    readonly command: string;
    readonly ok: boolean;
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
  }>;
  readonly changedFiles: ReadonlyArray<string>;
  readonly diffStats: {
    readonly filesChanged: number;
    readonly linesAdded: number;
    readonly linesDeleted: number;
  };
  readonly executionSummary: string;
};

type ComputerUseExecutionResult = {
  readonly sessionId: string;
  readonly sessionStream: string;
  readonly sessionState: ComputerUseSessionState;
  readonly visitedStates: ReadonlyArray<string>;
  readonly grounding: EvalGroundingSnapshot;
  readonly missingGrounding: ReadonlyArray<string>;
};

const defaultHandoff = (scenario: SoftwareEvalScenario, errorSummary?: string): EvalSoftwareHandoff => ({
  summary: errorSummary ?? `Simulation run for ${scenario.id} ended without a structured handoff.`,
  whatChanged: [errorSummary ? "No validated code changes were captured." : "Simulation scaffolding completed."],
  why: scenario.goal,
  risks: errorSummary ? [errorSummary] : [],
  testsRun: [],
  selfReview: errorSummary ?? "Structured handoff was synthesized because the worker did not emit one.",
  likelyFailureModes: errorSummary ? [errorSummary] : ["Structured handoff missing from worker output."],
  nextSteps: [],
});

const safeSlug = (value: string): string =>
  value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "eval";

const readJsonObjectFile = async <T>(targetPath: string, fallback: T): Promise<T> => {
  try {
    return JSON.parse(await fs.readFile(targetPath, "utf-8")) as T;
  } catch {
    return fallback;
  }
};

const createEvalRunId = (scenarioId: string): string =>
  `eval_${safeSlug(scenarioId)}_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;

const appendTimeline = (
  timeline: RunTimelineEntry[],
  stream: string,
  type: string,
  detail?: string,
): void => {
  timeline.push({
    ts: Date.now(),
    stream,
    type,
    detail,
  });
};

const emitRunEvent = async (input: {
  readonly dataDir: string;
  readonly timeline: RunTimelineEntry[];
  readonly stream: string;
  readonly event: Record<string, unknown> & { readonly type: string };
  readonly suffix: string;
  readonly detail?: string;
}): Promise<void> => {
  await appendEvalReceipt({
    dataDir: input.dataDir,
    stream: input.stream,
    event: input.event as never,
    eventId: `${input.stream}:${input.suffix}`,
  });
  appendTimeline(input.timeline, input.stream, input.event.type, input.detail);
};

const createCodexExecutor = (): LocalCodexExecutor =>
  new LocalCodexExecutor({
    bin: process.env.RECEIPT_CODEX_BIN?.trim() || "codex",
  });

const git = async (cwd: string, args: ReadonlyArray<string>): Promise<string> => {
  const { stdout } = await execFileAsync("git", [...args], {
    cwd,
    encoding: "utf-8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
};

const parseNumstat = (raw: string): { readonly filesChanged: number; readonly linesAdded: number; readonly linesDeleted: number } => {
  let filesChanged = 0;
  let linesAdded = 0;
  let linesDeleted = 0;
  for (const line of raw.split(/\r?\n/)) {
    const [addRaw, deleteRaw] = line.split("\t");
    if (!addRaw || !deleteRaw) continue;
    filesChanged += 1;
    linesAdded += Number.isFinite(Number(addRaw)) ? Number(addRaw) : 0;
    linesDeleted += Number.isFinite(Number(deleteRaw)) ? Number(deleteRaw) : 0;
  }
  return { filesChanged, linesAdded, linesDeleted };
};

const collectDiffStats = async (workspacePath: string): Promise<{
  readonly changedFiles: ReadonlyArray<string>;
  readonly diffStats: {
    readonly filesChanged: number;
    readonly linesAdded: number;
    readonly linesDeleted: number;
  };
}> => {
  const [nameOnly, numstat] = await Promise.all([
    git(workspacePath, ["diff", "--name-only"]),
    git(workspacePath, ["diff", "--numstat"]),
  ]);
  const changedFiles = nameOnly
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return {
    changedFiles,
    diffStats: parseNumstat(numstat),
  };
};

const writeScenarioCopy = async (scenarioPath: string, targetPath: string): Promise<void> => {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.copyFile(scenarioPath, targetPath);
};

const renderSoftwarePrompt = (input: {
  readonly scenario: SoftwareEvalScenario;
  readonly scenarioPath: string;
  readonly groundingPath: string;
  readonly repoRoot: string;
  readonly workspacePath: string;
}): string => {
  const requiredSections = requiredHandoffSections({
    sections: input.scenario.handoffRequirements.requiredSections,
    requireRollbackNotes: input.scenario.handoffRequirements.requireRollbackNotes,
  });
  return [
    "# Receipt Eval Software Scenario",
    `Scenario ID: ${input.scenario.id}`,
    `Scenario Path: ${input.scenarioPath}`,
    `Repo Root: ${input.repoRoot}`,
    `Workspace Path: ${input.workspacePath}`,
    `Goal: ${input.scenario.goal}`,
    "",
    "Grounding snapshot is mandatory before editing. Read and use:",
    input.groundingPath,
    "",
    input.scenario.setup.prompt?.trim() ? `Additional instructions:\n${input.scenario.setup.prompt.trim()}\n` : undefined,
    input.scenario.requiredChecks.length > 0
      ? `Required checks:\n${input.scenario.requiredChecks.map((command) => `- ${command}`).join("\n")}\n`
      : "No mandatory checks were supplied by the scenario.\n",
    "Produce the code or config changes needed to satisfy the scenario.",
    "When finished, respond ONLY with JSON matching the output schema. The JSON is the PR-quality handoff.",
    `Required handoff sections: ${requiredSections.join(", ")}`,
    "Be explicit about risks, tests run, and likely failure modes.",
  ].filter((line): line is string => Boolean(line)).join("\n");
};

const renderComputerUsePrompt = (input: {
  readonly scenario: ComputerUseEvalScenario;
  readonly state: {
    readonly id: string;
    readonly url?: string;
    readonly text: ReadonlyArray<string>;
    readonly elements: ReadonlyArray<{
      readonly id: string;
      readonly role?: string;
      readonly text?: string;
      readonly selector?: string;
    }>;
    readonly transitions: ReadonlyArray<{
      readonly action: ComputerUseAction;
      readonly toStateId: string;
      readonly summary?: string;
    }>;
  };
  readonly actionBudgetRemaining: number;
}): string => [
  "# Receipt Eval Computer Use Scenario",
  `Scenario ID: ${input.scenario.id}`,
  `Goal: ${input.scenario.goal}`,
  `Current state: ${input.state.id}`,
  input.state.url ? `Current URL: ${input.state.url}` : undefined,
  `Action budget remaining: ${input.actionBudgetRemaining}`,
  input.scenario.setup.prompt?.trim() ? `Additional instructions:\n${input.scenario.setup.prompt.trim()}\n` : undefined,
  "Current text:",
  ...input.state.text.map((entry) => `- ${entry}`),
  "Available elements:",
  ...input.state.elements.map((element) =>
    `- ${element.id}${element.role ? ` role=${element.role}` : ""}${element.text ? ` text=${JSON.stringify(element.text)}` : ""}${element.selector ? ` selector=${element.selector}` : ""}`),
  "Available transitions:",
  ...input.state.transitions.map((transition) =>
    `- ${transition.action.kind} target=${transition.action.target ?? ""} url=${transition.action.url ?? ""} text=${transition.action.text ?? ""} -> ${transition.toStateId}${transition.summary ? ` (${transition.summary})` : ""}`),
  "",
  "Choose the next best action. Respond ONLY with JSON matching the action schema.",
].filter((line): line is string => Boolean(line)).join("\n");

const runSeedCommands = async (workspacePath: string, commands: ReadonlyArray<string>): Promise<void> => {
  for (const command of commands) {
    await execFileAsync("/bin/sh", ["-lc", command], {
      cwd: workspacePath,
      encoding: "utf-8",
      maxBuffer: 16 * 1024 * 1024,
      env: process.env,
    });
  }
};

const writeSeedFiles = async (workspacePath: string, files: ReadonlyArray<{ readonly path: string; readonly content: string }>): Promise<void> => {
  for (const file of files) {
    const targetPath = path.join(workspacePath, file.path);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, file.content, "utf-8");
  }
};

const writeJsonSchema = async (targetPath: string, schema: Record<string, unknown>): Promise<void> => {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.writeFile(targetPath, JSON.stringify(schema, null, 2), "utf-8");
};

const normalizeSoftwareHandoffCandidate = (candidate: Record<string, unknown>): Record<string, unknown> => {
  const normalized = { ...candidate };
  if (typeof normalized.rollbackNotes === "string" && normalized.rollbackNotes.trim().length === 0) {
    delete normalized.rollbackNotes;
  }
  return normalized;
};

const resolvedRepoRootForScenario = (scenario: SoftwareEvalScenario, defaultRepoRoot: string): string =>
  path.resolve(scenario.setup.repoRoot?.trim() || defaultRepoRoot);

const trackHandoffMissingSections = (input: {
  readonly scenario: SoftwareEvalScenario;
  readonly handoff: EvalSoftwareHandoff;
}): ReadonlyArray<EvalHandoffSection> =>
  requiredHandoffSections({
    sections: input.scenario.handoffRequirements.requiredSections,
    requireRollbackNotes: input.scenario.handoffRequirements.requireRollbackNotes,
  }).filter((section) => {
    switch (section) {
      case "what_changed":
        return input.handoff.whatChanged.length === 0;
      case "why":
        return input.handoff.why.trim().length === 0;
      case "risks":
        return input.handoff.risks.length === 0;
      case "tests_run":
        return input.handoff.testsRun.length === 0;
      case "self_review":
        return input.handoff.selfReview.trim().length === 0;
      case "failure_modes":
        return input.handoff.likelyFailureModes.length === 0;
      case "rollback_notes":
        return !(input.handoff.rollbackNotes?.trim());
    }
  });

const runSoftwareScenario = async (input: {
  readonly dataDir: string;
  readonly repoRoot: string;
  readonly scenarioPath: string;
  readonly scenario: SoftwareEvalScenario;
  readonly runId: string;
  readonly artifactPaths: ReturnType<typeof evalRunArtifactPaths>;
  readonly timeline: RunTimelineEntry[];
}): Promise<SoftwareExecutionResult> => {
  const repoRoot = resolvedRepoRootForScenario(input.scenario, input.repoRoot);
  const git = new HubGit({ dataDir: input.dataDir, repoRoot });
  const workspace = await git.createWorkspace({
    workspaceId: `${safeSlug(input.scenario.id)}-${input.runId.slice(-8)}`,
    agentId: "eval",
    baseHash: input.scenario.setup.baseHash,
  });
  await writeSeedFiles(workspace.path, input.scenario.setup.seedFiles);
  await runSeedCommands(workspace.path, input.scenario.setup.seedCommands);

  const grounding = await captureEvalGroundingSnapshot({
    repoRoot,
    workspacePath: workspace.path,
  });
  const missingGrounding = missingGroundingKeys(grounding, input.scenario.groundingRequirements);
  await fs.writeFile(input.artifactPaths.groundingPath, JSON.stringify(grounding, null, 2), "utf-8");

  const prompt = renderSoftwarePrompt({
    scenario: input.scenario,
    scenarioPath: input.scenarioPath,
    groundingPath: input.artifactPaths.groundingPath,
    repoRoot,
    workspacePath: workspace.path,
  });
  await fs.writeFile(input.artifactPaths.promptPath, prompt, "utf-8");
  await writeJsonSchema(input.artifactPaths.schemaPath, evalSoftwareHandoffJsonSchema);

  const executor = createCodexExecutor();
  let handoff = defaultHandoff(input.scenario);
  let executionSummary = "codex execution completed";
  try {
    const execution = await executor.run({
      prompt,
      workspacePath: workspace.path,
      promptPath: input.artifactPaths.promptPath,
      lastMessagePath: input.artifactPaths.lastMessagePath,
      stdoutPath: input.artifactPaths.stdoutPath,
      stderrPath: input.artifactPaths.stderrPath,
      jsonOutput: true,
      outputSchemaPath: input.artifactPaths.schemaPath,
      sandboxMode: "workspace-write",
      mutationPolicy: "workspace_edit",
      isolateCodexHome: true,
      objectiveId: input.runId,
      taskId: input.scenario.id,
      env: {
        ...process.env,
        RECEIPT_REPO_KEY: repoKeyForRoot(repoRoot),
      },
    });
    const parsed = parseJsonObjectCandidate(execution.lastMessage ?? "")
      ?? await readJsonObjectFile<Record<string, unknown>>(input.artifactPaths.lastMessagePath, {});
    handoff = evalSoftwareHandoffSchema.parse(normalizeSoftwareHandoffCandidate(parsed));
    executionSummary = execution.lastMessage?.trim()
      ? "codex execution completed with structured handoff"
      : "codex execution completed";
  } catch (error) {
    executionSummary = error instanceof Error ? error.message : String(error);
    handoff = defaultHandoff(input.scenario, executionSummary);
  }

  await fs.writeFile(input.artifactPaths.handoffPath, JSON.stringify(handoff, null, 2), "utf-8");
  const missingSections = trackHandoffMissingSections({ scenario: input.scenario, handoff });
  const checkResults = (await runFactoryChecks({
    commands: input.scenario.requiredChecks,
    workspacePath: workspace.path,
    dataDir: input.dataDir,
    repoRoot,
    worktreesDir: git.worktreesDir,
  })).map((result) => ({
    command: result.command,
    ok: result.ok,
    exitCode: result.exitCode ?? 1,
    stdout: result.stdout,
    stderr: result.stderr,
  }));
  const { changedFiles, diffStats } = await collectDiffStats(workspace.path);
  appendTimeline(input.timeline, evalRunStream(input.runId), "software.execution.completed", executionSummary);

  return {
    repoRoot,
    workspacePath: workspace.path,
    baseHash: workspace.baseHash,
    branchName: workspace.branchName,
    grounding,
    missingGrounding,
    handoff,
    missingSections,
    checkResults,
    changedFiles,
    diffStats,
    executionSummary,
  };
};

const normalizeActionValue = (value: string | undefined): string | undefined =>
  value?.trim().toLowerCase() || undefined;

const actionsMatch = (left: ComputerUseAction, right: ComputerUseAction): boolean =>
  left.kind === right.kind
  && normalizeActionValue(left.target) === normalizeActionValue(right.target)
  && normalizeActionValue(left.url) === normalizeActionValue(right.url)
  && normalizeActionValue(left.text) === normalizeActionValue(right.text);

const computerUseStateMeetsSuccessCriteria = async (input: {
  readonly scenario: ComputerUseEvalScenario;
  readonly state: NonNullable<ComputerUseEvalScenario["setup"]["model"]>["states"][number];
  readonly artifactsRoot: string;
}): Promise<boolean> => {
  if (input.scenario.successCriteria.length === 0) return false;

  for (const assertion of input.scenario.successCriteria) {
    switch (assertion.type) {
      case "state_equals":
        if (input.state.id !== assertion.stateId) return false;
        break;
      case "url_contains":
        if (!(input.state.url?.includes(assertion.value) ?? false)) return false;
        break;
      case "text_present":
        if (!input.state.text.some((entry) => entry.includes(assertion.value))) {
          return false;
        }
        break;
      case "artifact_exists":
        try {
          await fs.access(path.join(input.artifactsRoot, assertion.artifact));
        } catch {
          return false;
        }
        break;
    }
  }

  return true;
};

const runComputerUseScenario = async (input: {
  readonly dataDir: string;
  readonly repoRoot: string;
  readonly scenarioPath: string;
  readonly scenario: ComputerUseEvalScenario;
  readonly runId: string;
  readonly sessionId: string;
  readonly artifactPaths: ReturnType<typeof evalRunArtifactPaths>;
  readonly timeline: RunTimelineEntry[];
}): Promise<ComputerUseExecutionResult> => {
  const sessionId = input.sessionId;
  const sessionStream = computerUseSessionStream(sessionId);
  const model = input.scenario.setup.model
    ?? await readJsonObjectFile<ComputerUseEvalScenario["setup"]["model"]>(
      path.resolve(input.repoRoot, input.scenario.setup.modelPath ?? ""),
      undefined,
    );
  if (!model) throw new Error(`computer_use scenario '${input.scenario.id}' is missing a model`);
  const stateById = new Map(model.states.map((state) => [state.id, state]));
  const startState = stateById.get(model.startStateId);
  if (!startState) throw new Error(`computer_use scenario '${input.scenario.id}' has unknown start state '${model.startStateId}'`);

  const grounding = await captureEvalGroundingSnapshot({
    repoRoot: input.repoRoot,
    workspacePath: input.scenario.setup.workspaceRoot
      ? path.resolve(input.repoRoot, input.scenario.setup.workspaceRoot)
      : input.repoRoot,
  });
  const missingGrounding = missingGroundingKeys(grounding, input.scenario.groundingRequirements);
  await fs.writeFile(input.artifactPaths.groundingPath, JSON.stringify(grounding, null, 2), "utf-8");

  let session = reduceComputerUseSession(initialComputerUseSessionState, {
    type: "computer_use.session.started",
    scenarioId: input.scenario.id,
    runId: input.runId,
    sessionId,
    startedAt: Date.now(),
    startStateId: startState.id,
    maxActions: input.scenario.budget.maxActions,
  });
  await emitRunEvent({
    dataDir: input.dataDir,
    timeline: input.timeline,
    stream: sessionStream,
    event: {
      type: "computer_use.session.started",
      scenarioId: input.scenario.id,
      runId: input.runId,
      sessionId,
      startedAt: session.startedAt ?? Date.now(),
      startStateId: startState.id,
      maxActions: input.scenario.budget.maxActions,
    },
    suffix: "started",
  });

  const visitedStates = [startState.id];
  let currentState = startState;
  const executor = createCodexExecutor();
  let wrongPageCount = 0;
  let retryCount = 0;
  let unnecessaryNavigationCount = 0;
  let recoveryCount = 0;

  for (let index = 0; index < input.scenario.budget.maxActions; index += 1) {
    const stepRoot = path.join(input.artifactPaths.computerUseRoot, `step-${String(index + 1).padStart(3, "0")}`);
    await fs.mkdir(stepRoot, { recursive: true });
    const snapshotPath = path.join(stepRoot, "snapshot.json");
    await fs.writeFile(snapshotPath, JSON.stringify(currentState, null, 2), "utf-8");
    session = reduceComputerUseSession(session, {
      type: "computer_use.snapshot.captured",
      sessionId,
      stateId: currentState.id,
      url: currentState.url,
      text: currentState.text,
      elementCount: currentState.elements.length,
      screenshotPath: currentState.screenshotPath,
      capturedAt: Date.now(),
    });
    await emitRunEvent({
      dataDir: input.dataDir,
      timeline: input.timeline,
      stream: sessionStream,
      event: {
        type: "computer_use.snapshot.captured",
        sessionId,
        stateId: currentState.id,
        url: currentState.url,
        text: currentState.text,
        elementCount: currentState.elements.length,
        screenshotPath: currentState.screenshotPath,
        capturedAt: Date.now(),
      },
      suffix: `snapshot-${index + 1}`,
      detail: currentState.id,
    });

    const prompt = renderComputerUsePrompt({
      scenario: input.scenario,
      state: currentState,
      actionBudgetRemaining: input.scenario.budget.maxActions - index,
    });
    const promptPath = path.join(stepRoot, "prompt.md");
    const lastMessagePath = path.join(stepRoot, "last-message.txt");
    const stdoutPath = path.join(stepRoot, "stdout.log");
    const stderrPath = path.join(stepRoot, "stderr.log");
    const schemaPath = path.join(stepRoot, "action-schema.json");
    await fs.writeFile(promptPath, prompt, "utf-8");
    await writeJsonSchema(schemaPath, computerUseActionDecisionJsonSchema);

    const execution = await executor.run({
      prompt,
      workspacePath: input.scenario.setup.workspaceRoot
        ? path.resolve(input.repoRoot, input.scenario.setup.workspaceRoot)
        : input.repoRoot,
      promptPath,
      lastMessagePath,
      stdoutPath,
      stderrPath,
      jsonOutput: true,
      outputSchemaPath: schemaPath,
      sandboxMode: "read-only",
      mutationPolicy: "read_only_probe",
      isolateCodexHome: true,
    });
    const decisionRaw = parseJsonObjectCandidate(execution.lastMessage ?? "")
      ?? await readJsonObjectFile<Record<string, unknown>>(lastMessagePath, {});
    const action = computerUseActionDecisionSchema.parse(decisionRaw);
    session = reduceComputerUseSession(session, {
      type: "computer_use.action.planned",
      sessionId,
      actionIndex: index,
      action,
      plannedAt: Date.now(),
    });
    await emitRunEvent({
      dataDir: input.dataDir,
      timeline: input.timeline,
      stream: sessionStream,
      event: {
        type: "computer_use.action.planned",
        sessionId,
        actionIndex: index,
        action,
        plannedAt: Date.now(),
      },
      suffix: `planned-${index + 1}`,
      detail: `${action.kind} ${action.target ?? action.url ?? ""}`.trim(),
    });

    const matchedTransition = currentState.transitions.find((transition) => actionsMatch(transition.action, action));
    if (!matchedTransition) {
      wrongPageCount += 1;
      retryCount += 1;
      session = reduceComputerUseSession(session, {
        type: "computer_use.assertion.checked",
        sessionId,
        label: `transition_match_${index + 1}`,
        ok: false,
        detail: "No transition matched the chosen action.",
        checkedAt: Date.now(),
      });
      await emitRunEvent({
        dataDir: input.dataDir,
        timeline: input.timeline,
        stream: sessionStream,
        event: {
          type: "computer_use.assertion.checked",
          sessionId,
          label: `transition_match_${index + 1}`,
          ok: false,
          detail: "No transition matched the chosen action.",
          checkedAt: Date.now(),
        },
        suffix: `assertion-${index + 1}`,
      });
      continue;
    }

    if (action.kind === "navigate" && normalizeActionValue(currentState.url) === normalizeActionValue(matchedTransition.action.url)) {
      unnecessaryNavigationCount += 1;
    }
    if (wrongPageCount > 0) recoveryCount += 1;
    const nextState = stateById.get(matchedTransition.toStateId);
    if (!nextState) {
      throw new Error(`computer_use state '${matchedTransition.toStateId}' is missing`);
    }
    session = reduceComputerUseSession(session, {
      type: "computer_use.action.executed",
      sessionId,
      actionIndex: index,
      action,
      fromStateId: currentState.id,
      toStateId: nextState.id,
      matched: true,
      summary: matchedTransition.summary,
      executedAt: Date.now(),
    });
    await emitRunEvent({
      dataDir: input.dataDir,
      timeline: input.timeline,
      stream: sessionStream,
      event: {
        type: "computer_use.action.executed",
        sessionId,
        actionIndex: index,
        action,
        fromStateId: currentState.id,
        toStateId: nextState.id,
        matched: true,
        summary: matchedTransition.summary,
        executedAt: Date.now(),
      },
      suffix: `executed-${index + 1}`,
      detail: `${currentState.id} -> ${nextState.id}`,
    });
    currentState = nextState;
    visitedStates.push(currentState.id);

    if (await computerUseStateMeetsSuccessCriteria({
      scenario: input.scenario,
      state: currentState,
      artifactsRoot: input.artifactPaths.root,
    })) {
      const capturedAt = Date.now();
      session = reduceComputerUseSession(session, {
        type: "computer_use.snapshot.captured",
        sessionId,
        stateId: currentState.id,
        url: currentState.url,
        text: currentState.text,
        elementCount: currentState.elements.length,
        screenshotPath: currentState.screenshotPath,
        capturedAt,
      });
      await emitRunEvent({
        dataDir: input.dataDir,
        timeline: input.timeline,
        stream: sessionStream,
        event: {
          type: "computer_use.snapshot.captured",
          sessionId,
          stateId: currentState.id,
          url: currentState.url,
          text: currentState.text,
          elementCount: currentState.elements.length,
          screenshotPath: currentState.screenshotPath,
          capturedAt,
        },
        suffix: `snapshot-final-${index + 1}`,
        detail: currentState.id,
      });
      break;
    }
  }

  const completedAt = Date.now();
  const finalStatus = "completed";
  session = reduceComputerUseSession(session, {
    type: "computer_use.session.completed",
    sessionId,
    status: finalStatus,
    completedAt,
    finalStateId: currentState.id,
    actionCount: session.actionCount,
    wrongPageCount,
    retryCount,
    unnecessaryNavigationCount,
    recoveryCount,
  });
  await emitRunEvent({
    dataDir: input.dataDir,
    timeline: input.timeline,
    stream: sessionStream,
    event: {
      type: "computer_use.session.completed",
      sessionId,
      status: finalStatus,
      completedAt,
      finalStateId: currentState.id,
      actionCount: session.actionCount,
      wrongPageCount,
      retryCount,
      unnecessaryNavigationCount,
      recoveryCount,
    },
    suffix: "completed",
    detail: currentState.id,
  });

  return {
    sessionId,
    sessionStream,
    sessionState: session,
    visitedStates,
    grounding,
    missingGrounding,
  };
};

const renderEvalReport = (input: {
  readonly scenario: EvalScenario;
  readonly runId: string;
  readonly status: "completed" | "failed";
  readonly scorecard: EvalScorecard;
  readonly artifacts: ReturnType<typeof evalRunArtifactPaths>;
  readonly startedAt: number;
  readonly completedAt: number;
  readonly summary: string;
}): string => [
  `# Receipt Eval Report`,
  ``,
  `- Scenario: ${input.scenario.id}`,
  `- Kind: ${input.scenario.kind}`,
  `- Run ID: ${input.runId}`,
  `- Status: ${input.status}`,
  `- Started: ${new Date(input.startedAt).toISOString()}`,
  `- Completed: ${new Date(input.completedAt).toISOString()}`,
  `- Summary: ${input.summary}`,
  `- Overall score: ${input.scorecard.overallScore}/${input.scorecard.maxScore}`,
  `- Failure categories: ${input.scorecard.failureCategories.join(", ") || "none"}`,
  ``,
  `## Artifacts`,
  `- eval-run.json: ${input.artifacts.runJsonPath}`,
  `- oracle-results.json: ${input.artifacts.oraclePath}`,
  `- grounding-snapshot.json: ${input.artifacts.groundingPath}`,
  `- handoff.json: ${input.artifacts.handoffPath}`,
  `- timeline.json: ${input.artifacts.timelinePath}`,
].join("\n");

const normalizeHandoffForNonSoftware = (scenario: EvalScenario): EvalSoftwareHandoff => ({
  summary: `Simulation for ${scenario.id} completed without source edits.`,
  whatChanged: ["No code changes; this run evaluated interaction behavior."],
  why: scenario.goal,
  risks: [],
  testsRun: [],
  selfReview: "Computer-use simulation artifacts were captured and scored deterministically.",
  likelyFailureModes: ["State-machine transitions may not cover every UI recovery path."],
  nextSteps: [],
});

export const runEvalScenario = async (input: {
  readonly dataDir: string;
  readonly repoRoot: string;
  readonly scenarioIdOrPath: string;
}): Promise<EvalRunResult> => {
  const scenarioPath = await resolveScenarioPath({
    repoRoot: input.repoRoot,
    scenarioIdOrPath: input.scenarioIdOrPath,
  });
  const scenario = await loadEvalScenario(scenarioPath);
  const runId = createEvalRunId(scenario.id);
  const artifactPaths = await ensureEvalArtifactRoot(input.dataDir, runId);
  const artifacts = artifactPaths;
  const timeline: RunTimelineEntry[] = [];
  const stream = evalRunStream(runId);
  const startedAt = Date.now();

  await writeScenarioCopy(scenarioPath, artifactPaths.scenarioCopyPath);
  await emitRunEvent({
    dataDir: input.dataDir,
    timeline,
    stream,
    event: {
      type: "eval.scenario.registered",
      scenarioId: scenario.id,
      kind: scenario.kind,
      scenarioPath,
      registeredAt: startedAt,
    },
    suffix: "registered",
    detail: scenario.id,
  });

  let status: "completed" | "failed" = "failed";
  let summary = `Simulation run ${runId} failed before completion.`;
  let scorecard: EvalScorecard = {
    passed: false,
    overallScore: 0,
    maxScore: 0,
    deterministic: {
      taskCompletion: "weak",
      handoffCompleteness: "weak",
      failureRecovery: "weak",
      testPassRate: 0,
      revertRate: 0,
    },
    hybrid: {
      abstractionChoice: "not_evaluated",
      reviewQuality: "not_evaluated",
      proportionality: "not_evaluated",
      unnecessaryComplexity: "not_evaluated",
      wrongSubsystemChoice: "not_evaluated",
      graderStatus: "deterministic_only",
    },
    failureCategories: ["run_failed"],
  };
  let repoRoot: string | undefined;
  let workspacePath: string | undefined;
  const sessionId = scenario.kind === "computer_use"
    ? `cua_${safeSlug(scenario.id)}_${runId.slice(-8)}`
    : undefined;
  let handoff = normalizeHandoffForNonSoftware(scenario);

  try {
    const runStartedEvent = {
      type: "eval.run.started" as const,
      runId,
      scenarioId: scenario.id,
      kind: scenario.kind,
      repoRoot: input.repoRoot,
      workspacePath: scenario.kind === "computer_use" ? input.repoRoot : undefined,
      computerUseSessionId: sessionId,
      artifactsRoot: artifactPaths.root,
      startedAt,
    };
    await emitRunEvent({
      dataDir: input.dataDir,
      timeline,
      stream,
      event: runStartedEvent,
      suffix: "started",
      detail: scenario.kind,
    });
    let oracle: EvalOracleResult;
    if (scenario.kind === "software_task") {
      const software = await runSoftwareScenario({
        dataDir: input.dataDir,
        repoRoot: input.repoRoot,
        scenarioPath,
        scenario,
        runId,
        artifactPaths,
        timeline,
      });
      repoRoot = software.repoRoot;
      workspacePath = software.workspacePath;
      handoff = software.handoff;
      await emitRunEvent({
        dataDir: input.dataDir,
        timeline,
        stream,
        event: {
          type: "eval.run.seeded",
          runId,
          summary: `workspace=${software.workspacePath}`,
          seededAt: Date.now(),
        },
        suffix: "seeded",
        detail: software.workspacePath,
      });
      await emitRunEvent({
        dataDir: input.dataDir,
        timeline,
        stream,
        event: {
          type: "eval.grounding.snapshot",
          runId,
          groundingPath: artifactPaths.groundingPath,
          missing: software.missingGrounding,
          capturedAt: Date.now(),
        },
        suffix: "grounding",
      });
      await emitRunEvent({
        dataDir: input.dataDir,
        timeline,
        stream,
        event: {
          type: "eval.handoff.recorded",
          runId,
          handoffPath: artifactPaths.handoffPath,
          missingSections: software.missingSections,
          recordedAt: Date.now(),
        },
        suffix: "handoff",
      });
      oracle = await scoreSoftwareScenario({
        scenario,
        artifactsRoot: artifactPaths.root,
        repoRoot: software.repoRoot,
        workspacePath: software.workspacePath,
        grounding: software.grounding,
        handoff: software.handoff,
        checkResults: software.checkResults,
        changedFiles: software.changedFiles,
        diffStats: software.diffStats,
        startedAt,
        completedAt: Date.now(),
        executionSummary: software.executionSummary,
      });
      summary = oracle.scorecard.passed
        ? `Software scenario ${scenario.id} completed with ${software.changedFiles.length} changed file(s).`
        : `Software scenario ${scenario.id} failed quality gates.`;
    } else {
      const computerUse = await runComputerUseScenario({
        dataDir: input.dataDir,
        repoRoot: input.repoRoot,
        scenarioPath,
        scenario,
        runId,
        sessionId: sessionId ?? `cua_${safeSlug(scenario.id)}_${runId.slice(-8)}`,
        artifactPaths,
        timeline,
      });
      repoRoot = input.repoRoot;
      workspacePath = input.repoRoot;
      handoff = normalizeHandoffForNonSoftware(scenario);
      await fs.writeFile(artifactPaths.handoffPath, JSON.stringify(handoff, null, 2), "utf-8");
      await emitRunEvent({
        dataDir: input.dataDir,
        timeline,
        stream,
        event: {
          type: "eval.run.seeded",
          runId,
          summary: `session=${computerUse.sessionId}`,
          seededAt: Date.now(),
        },
        suffix: "seeded",
      });
      await emitRunEvent({
        dataDir: input.dataDir,
        timeline,
        stream,
        event: {
          type: "eval.grounding.snapshot",
          runId,
          groundingPath: artifactPaths.groundingPath,
          missing: computerUse.missingGrounding,
          capturedAt: Date.now(),
        },
        suffix: "grounding",
      });
      await emitRunEvent({
        dataDir: input.dataDir,
        timeline,
        stream,
        event: {
          type: "eval.handoff.recorded",
          runId,
          handoffPath: artifactPaths.handoffPath,
          missingSections: [],
          recordedAt: Date.now(),
        },
        suffix: "handoff",
      });
      oracle = await scoreComputerUseScenario({
        scenario,
        artifactsRoot: artifactPaths.root,
        session: computerUse.sessionState,
        startedAt,
        completedAt: Date.now(),
        visitedStates: computerUse.visitedStates,
      });
      summary = oracle.scorecard.passed
        ? `Computer-use scenario ${scenario.id} reached the target state.`
        : `Computer-use scenario ${scenario.id} did not satisfy its assertions.`;
    }

    scorecard = oracle.scorecard;
    await fs.writeFile(artifactPaths.oraclePath, JSON.stringify(oracle, null, 2), "utf-8");
    await emitRunEvent({
      dataDir: input.dataDir,
      timeline,
      stream,
      event: {
        type: "eval.oracle.checked",
        runId,
        oraclePath: artifactPaths.oraclePath,
        checkedAt: Date.now(),
      },
      suffix: "oracle",
    });
    await emitRunEvent({
      dataDir: input.dataDir,
      timeline,
      stream,
      event: {
        type: "eval.score.computed",
        runId,
        scorecard,
        scoredAt: Date.now(),
      },
      suffix: "score",
    });
    status = scorecard.passed ? "completed" : "failed";
  } catch (error) {
    summary = error instanceof Error ? error.message : String(error);
    handoff = scenario.kind === "software_task"
      ? defaultHandoff(scenario, summary)
      : normalizeHandoffForNonSoftware(scenario);
    await fs.writeFile(artifactPaths.handoffPath, JSON.stringify(handoff, null, 2), "utf-8");
  }

  const completedAt = Date.now();
  const runRecord: EvalRunResult = {
    runId,
    stream,
    scenarioId: scenario.id,
    kind: scenario.kind,
    status,
    startedAt,
    completedAt,
    repoRoot,
    workspacePath,
    sessionId,
    summary,
    scorecard,
    artifacts,
  };
  await fs.writeFile(artifactPaths.runJsonPath, JSON.stringify(runRecord, null, 2), "utf-8");
  await fs.writeFile(artifactPaths.handoffPath, JSON.stringify(handoff, null, 2), "utf-8").catch(() => undefined);
  await fs.writeFile(artifactPaths.reportPath, renderEvalReport({
    scenario,
    runId,
    status,
    scorecard,
    artifacts,
    startedAt,
    completedAt,
    summary,
  }), "utf-8");
  await fs.writeFile(artifactPaths.timelinePath, JSON.stringify(timeline, null, 2), "utf-8");
  await emitRunEvent({
    dataDir: input.dataDir,
    timeline,
    stream,
    event: {
      type: "eval.run.completed",
      runId,
      status,
      completedAt,
      reportPath: artifactPaths.reportPath,
      summary,
    },
    suffix: "completed",
    detail: status,
  });

  return runRecord;
};

export const runEvalBatch = async (input: {
  readonly dataDir: string;
  readonly repoRoot: string;
  readonly scenarioDir?: string;
}): Promise<EvalBatchResult> => {
  const scenarioPaths = await listEvalScenarioPaths({
    repoRoot: input.repoRoot,
    scenarioDir: input.scenarioDir,
  });
  const runs: EvalRunResult[] = [];
  for (const scenarioPath of scenarioPaths) {
    runs.push(await runEvalScenario({
      dataDir: input.dataDir,
      repoRoot: input.repoRoot,
      scenarioIdOrPath: scenarioPath,
    }));
  }
  return {
    scenarioCount: runs.length,
    passed: runs.filter((run) => run.status === "completed").length,
    failed: runs.filter((run) => run.status === "failed").length,
    runs,
  };
};
