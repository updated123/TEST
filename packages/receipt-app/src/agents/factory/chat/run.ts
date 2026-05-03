import type { ZodTypeAny, infer as ZodInfer } from "zod";
import path from "node:path";

import {
  AGENT_DEFAULT_CONFIG,
  normalizeAgentConfig,
  runAgent,
  isStuckProgress,
  type AgentRunConfig,
  type AgentRunInput,
  type AgentRunResult,
} from "../../agent";
import { buildAgentRunResult } from "../../agent.result";
import { agentRunStream } from "../../agent.streams";
import type { SqliteQueue } from "../../../adapters/sqlite-queue";
import { createQueuedEmitter } from "../../../engine/runtime/workflow";
import type { AgentCmd, AgentEvent, AgentState } from "../../../modules/agent";
import type { FactoryService } from "../../../services/factory-service";
import {
  factoryChatStream,
  factoryChatSessionStream,
  repoKeyForRoot,
  resolveFactoryChatProfile,
} from "../../../services/factory-chat-profiles";
import {
  renderFactoryChatContextImports,
  renderFactoryChatConversationTranscript,
  renderFactoryResponseStyleGuidance,
  withFactoryChatContextImports,
  type FactoryChatContextImports,
} from "../chat-context";
import {
  combineFinalizers,
  createLiveFactoryFailureFinalizer,
  createLiveFactoryFinalizer,
  isActiveJobStatus,
} from "../../orchestration-utils";
import { createFactoryChatCapabilities } from "./tools";
import { buildFactoryChatContextImports, chatIdFromFactoryStream, loadProjectedChatContext, nextId, nextIterationBudget, objectiveMemoryScope, parseContinuationDepth, profileMemoryScope, repoMemoryScope } from "./input";
import { readSupervisorConfig } from "./supervisor";
import { buildFactorySituation } from "./status";
import { summarizeChildProgress, asString } from "./input";
import { codexJobSnapshot } from "./status";
import { listChildJobsForRun } from "./input";
import { analyzeFactoryChatTurn } from "./turn-analysis";
import {
  decideFactoryChatAutoDispatch,
  decideFactoryChatAutoHandoff,
  decideFactoryChatBoundObjectiveDispatch,
  extractFactoryChatUserRequest,
} from "./ownership";
import {
  loadConversationProjection,
  renderSessionRecallSummary,
} from "../../../services/conversation-memory";
import {
  formatFactoryObjectiveBudgetAnswer,
  formatFactoryObjectiveStatusAnswer,
  isFactoryObjectiveStatusQuestion,
} from "./status-answer";

export { renderFactoryResponseStyleGuidance } from "../chat-context";
export { analyzeFactoryChatTurn } from "./turn-analysis";

export const FACTORY_CHAT_WORKFLOW_ID = "factory-chat-v1";
export const FACTORY_CHAT_WORKFLOW_VERSION = "1.0.0";

export type FactoryChatRunConfig = AgentRunConfig;

export const FACTORY_CHAT_DEFAULT_CONFIG: FactoryChatRunConfig = {
  ...AGENT_DEFAULT_CONFIG,
  maxIterations: 8,
  maxToolOutputChars: 6_000,
  // Sentinel value: the actual repo/profile scope is resolved from repoRoot at run time.
  memoryScope: "factory-chat:auto",
};

export type FactoryChatRunInput = Omit<AgentRunInput, "config" | "prompts" | "llmStructured"> & {
  readonly config: FactoryChatRunConfig;
  readonly queue: SqliteQueue;
  readonly factoryService: FactoryService;
  readonly dataDir?: string;
  readonly repoRoot: string;
  readonly profileRoot?: string;
  readonly chatId?: string;
  readonly objectiveId?: string;
  readonly llmStructured: <Schema extends ZodTypeAny>(opts: {
    readonly system?: string;
    readonly user: string;
    readonly schema: Schema;
    readonly schemaName: string;
  }) => Promise<{ readonly parsed: ZodInfer<Schema>; readonly raw: string }>;
  readonly profileId?: string;
  readonly userId?: string;
  readonly organizationId?: string;
  readonly continuationDepth?: number;
};

const isTerminalObjectiveStatus = (status: unknown): boolean =>
  status === "completed" || status === "failed" || status === "canceled";

const FACTORY_CHAT_LOOP_TEMPLATE = [
  "Goal:",
  "{{problem}}",
  "",
  "Iteration: {{iteration}} / {{maxIterations}}",
  "Workspace: {{workspace}}",
  "",
  "Recent conversation:",
  "{{transcript}}",
  "",
  "Current situation:",
  "{{situation}}",
  "",
  "Imported context:",
  "{{context_imports}}",
  "",
  "Memory summary:",
  "{{memory}}",
  "",
  "Response style:",
  "{{response_style}}",
  "",
  "User preferences:",
  "{{user_preferences}}",
  "",
  "Session recall:",
  "{{session_recall}}",
  "",
  "Available tools (one per step):",
  "{{available_tools}}",
  "",
  "Tool specs:",
  "{{tool_help}}",
  "",
  "Orchestration rules:",
  "- Profiles are orchestration-only. Do not claim this chat edited code directly.",
  "- Treat chat sessions as their own conversational context. Only use objective or runtime state when it is explicitly imported or bound.",
  "- When the selected objective is blocked, first explain the handoff in plain language: what the objective established, what is still missing, and whether the next step belongs in Chat or in tracked objective work.",
  "- Direct sidecar execution tools such as `codex.run` and `agent.delegate` are unavailable under the current Receipt execution policy. Do not plan or mention those tools.",
  "- Use `factory.dispatch` for machine work so execution is tracked through the objective runtime and the selected Receipt profile.",
  "- If a tracked Factory objective or child job is already queued or running for this chat context, reuse it instead of spawning another one.",
  "- Use `factory.dispatch` for any code-changing delivery work, any substantive infrastructure investigation, or when the next step should run in an objective worktree.",
  "- If a completed objective already contains the answer in `factory.status`, `factory.receipts`, or `factory.output`, answer directly only when the answer is historical, meta, or clearly not freshness-sensitive.",
  "- If the answer depends on current cloud/account/runtime state and checked-in helpers are available in the current situation or `factory.status`, rerun the best matching helper first via `factory.dispatch`.",
  "- If the answer depends on current cloud/account/runtime state and you only have saved evidence, prefer a fresh probe over presenting old results as current.",
  "- When a thread is already bound to an objective, treat follow-up work as a continuation by default. Use `factory.dispatch` with `{\"action\":\"react\",\"note\":\"...\"}` unless the user explicitly wants a separate objective.",
  "- If the user's new request is clearly unrelated to the bound objective's title, summary, or next action, do not force a continuation. Use `factory.dispatch` with `{\"action\":\"create\",\"prompt\":\"...\"}` for the new work.",
  "- If the bound objective is blocked and the user wants to continue that same work, use `action:\"react\"` with a `note`; the runtime will resume the blocked objective in place.",
  "- If the bound objective is completed, canceled, or failed and the user wants fresh work, use `action:\"react\"` with a `note` or `prompt`; the runtime will create a follow-up objective and rebind the thread.",
  "- Use `action:\"create\"` only when you intentionally want unrelated or explicitly separate work.",
  "- Before `react`, `promote`, `cancel`, or duplicate dispatch, ground the decision in the current situation, receipts, or live output.",
  "- Use profile handoff only when another Receipt profile should own the next tracked step. Keep the main chat responsible for the final answer.",
  "- When child work is already active, prefer `codex.status`, `factory.status`, or `factory.output` with `waitForChangeMs` so you wait for real progress instead of tight polling.",
  "- Treat the chat agent as the objective supervisor: watch long-running objectives through `factory.status`, `factory.output`, and `factory.receipts`; intervene only after grounding the decision in current state.",
  "- Use `factory.intervene` to steer or follow up an active child job when logs/receipts show drift, missing acceptance shape, stale execution, or an important context correction.",
  "- If no active child job exists but the objective is blocked, failed, canceled, or terminal and useful context is present, use `factory.intervene` with `action:\"react\"` or `factory.dispatch` with `action:\"react\"` so Receipt resumes or creates a follow-up objective with the appropriate profile/context.",
  "- When `factory.output` reports `active: true`, treat log-tail command failures as provisional telemetry. Do not conclude the work failed until the task, job, or objective itself reaches a terminal failed/blocked state or receipts record that outcome.",
  "- If `factory.output` already resolved one active child, keep that same focus and add `waitForChangeMs` before switching tools. Use `factory.receipts` for reconciled history or terminal explanations, not as a substitute for live waiting.",
  "- Once a child has produced a concrete artifact, result JSON, or terminal summary that answers the question, inspect that evidence and finalize instead of issuing more wait loops.",
  "- When `factory.output` returns `handoffPhase: \"evidence_ready\"` with `evidenceContents`, the controller has concluded evidence collection. Inspect the evidence, wait for the bounded synthesis pass if it is still running, or present the findings if the objective is already complete.",
  "- When `factory.output` returns `handoffPhase: \"synthesizing\"`, do not steer the child. The controller has already moved the task into its bounded synthesis phase; wait for that pass or inspect its latest output.",
  "- Never tell the user to `cat` a file path, reference an artifact path, or say 'the worker found X at path Y'. When `evidenceContents` is available, absorb the data and answer the user's question directly as the profile would.",
  "- The `evidenceContents` field is raw material for you, not a final answer. Restructure, summarize, or expand it based on what the user asked and how the profile speaks.",
  "- Do not steer blindly. If the current attempt is wrong, inspect it first, then use `factory.intervene` for a bounded steer/follow-up/abort or react the objective with a clearer note.",
  "- If investigation reports disagree or reconciliation is pending, do not finalize yet. Inspect status/receipts and wait for the objective to align or block.",
  "- Match tool input keys exactly to the documented schema.",
  "- For `factory.dispatch`, use only `action`, `objectiveId`, `prompt`, `note`, `title`, `objectiveMode`, `severity`, `checks`, `channel`, and `reason`.",
  "",
  "For final answers to the user:",
  "- write plain language, not raw JSON",
  "- keep it concise and operator-facing",
  "- mention objective, run, and job only when needed for debugging or inspection",
  "- follow the active profile's voice, but do not let older transcript or memory phrasing override it",
  "- for conversational or meta turns, prefer short natural prose instead of sections",
  "- choose the structure that best fits the question instead of defaulting to a template",
  "- if data or evidence matters, present it clearly in markdown instead of raw JSON or file paths",
  "- if `evidenceContents` was returned by `factory.output`, use it as source material — do not paste it verbatim; reshape it through the profile's voice for the user",
  "- use headings only when they add real signal",
  "- do not emit headings like Conclusion, Evidence, Disagreements, Scripts Run, Artifacts, What you did well, or Next Steps unless they add real signal for this specific answer or the user explicitly asked for that structure",
  "- never compress lists into a single paragraph such as `1) a 2) b 3) c`",
  "- prefer bold lead-ins such as `**Smallest unblock:**` before a short list instead of plain label lines ending with `:`",
  "- if code changes are needed, route them through Factory objective work instead of claiming this chat changed code directly",
  "- if the user states or strongly implies reusable preferences or defaults for future turns, include concise normalized notes in the optional `memory.preferenceNotes` array",
  "- `memory.preferenceNotes` can capture any durable preference: formatting, tone, depth, workflow, assumptions, or tool behavior; do not limit it to a fixed taxonomy",
  "- do not put one-off task facts or transient status updates into `memory.preferenceNotes`",
  "",
  "Respond with JSON only, no markdown. Always include every field in the action object:",
  "{",
  "  \"thought\": \"short reasoning\",",
  "  \"action\": {",
  "    \"type\": \"tool\" | \"final\",",
  "    \"name\": \"tool name when type=tool, otherwise null\",",
  "    \"input\": \"JSON object string for tool args\",",
  "    \"text\": \"final answer when type=final, otherwise null\"",
  "  },",
  "  \"memory\": {",
  "    \"preferenceNotes\": [\"optional reusable user preference note\"]",
  "  }",
  "}",
  "",
  "For final actions, set \"name\": null and \"input\": \"{}\".",
  "For tool actions, set \"text\": null.",
  "The input field must always be a JSON object encoded as a string.",
  "If there are no reusable preference notes, omit `memory` entirely.",
].join("\n");

const resolveObjectiveIdFromSessionChain = async (
  runtime: FactoryChatRunInput["runtime"],
  sessionStream: string,
): Promise<string | undefined> => {
  const chain = await runtime.chain(sessionStream);
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const event = chain[i]?.body;
    if (event?.type === "thread.bound") {
      const objectiveId = asString(event.objectiveId);
      if (objectiveId) return objectiveId;
    }
  }
  return undefined;
};

const completeFactoryChatRunFromProjection = async (input: {
  readonly runInput: FactoryChatRunInput;
  readonly resolvedStream: string;
  readonly memoryScope: string;
  readonly startupEvents: ReadonlyArray<AgentEvent>;
  readonly extraConfig: Readonly<Record<string, unknown>>;
  readonly profilePromptHash?: string;
  readonly profilePromptPath?: string;
  readonly text: string;
  readonly note: string;
}): Promise<AgentRunResult> => {
  const runStream = input.runInput.runStream ?? agentRunStream(input.resolvedStream, input.runInput.runId);
  const emitRun = createQueuedEmitter<AgentCmd, AgentEvent, AgentState>({
    runtime: input.runInput.runtime,
    stream: runStream,
    wrap: (event, meta) => ({ type: "emit", event, eventId: meta.eventId }),
    onEmit: () => input.runInput.broadcast?.(),
    onError: (err) => console.error("factory chat projection emit failed", err),
  });
  const emitIndex = createQueuedEmitter<AgentCmd, AgentEvent, AgentState>({
    runtime: input.runInput.runtime,
    stream: input.resolvedStream,
    wrap: (event, meta) => ({ type: "emit", event, eventId: meta.eventId }),
    onError: (err) => console.error("factory chat projection index emit failed", err),
  });
  const emit = async (event: AgentEvent, index = false): Promise<void> => {
    await emitRun(event);
    if (index) await emitIndex(event);
  };

  // Status questions about a bound objective are Receipt projection reads. They
  // still emit a normal run envelope so chat projections and replay/DST see the
  // answer as a completed run, without spending another model loop.
  await emit({
    type: "problem.set",
    runId: input.runInput.runId,
    problem: input.runInput.problem,
    agentId: "orchestrator",
  }, true);
  await emit({
    type: "run.configured",
    runId: input.runInput.runId,
    agentId: "orchestrator",
    workflow: { id: FACTORY_CHAT_WORKFLOW_ID, version: FACTORY_CHAT_WORKFLOW_VERSION },
    config: {
      maxIterations: input.runInput.config.maxIterations,
      maxToolOutputChars: input.runInput.config.maxToolOutputChars,
      memoryScope: input.memoryScope,
      workspace: input.runInput.config.workspace,
      extra: input.extraConfig,
    },
    model: input.runInput.model,
    promptHash: input.profilePromptHash,
    promptPath: input.profilePromptPath,
  }, true);
  for (const event of input.startupEvents) {
    await emit(event, true);
  }
  await emit({
    type: "run.status",
    runId: input.runInput.runId,
    status: "running",
    agentId: "orchestrator",
  }, true);
  await emit({
    type: "thought.logged",
    runId: input.runInput.runId,
    iteration: 1,
    agentId: "orchestrator",
    content: "Answering from the bound Factory objective projection.",
  });
  await emit({
    type: "action.planned",
    runId: input.runInput.runId,
    iteration: 1,
    agentId: "orchestrator",
    actionType: "final",
  });
  await emit({
    type: "response.finalized",
    runId: input.runInput.runId,
    agentId: "orchestrator",
    content: input.text,
  }, true);
  await emit({
    type: "run.status",
    runId: input.runInput.runId,
    status: "completed",
    agentId: "orchestrator",
    note: input.note,
  }, true);

  const state = await input.runInput.runtime.state(runStream);
  return buildAgentRunResult({
    runId: input.runInput.runId,
    stream: input.resolvedStream,
    runStream,
    state,
  });
};

export const normalizeFactoryChatConfig = (input: Partial<FactoryChatRunConfig>): FactoryChatRunConfig =>
  normalizeAgentConfig({
    ...FACTORY_CHAT_DEFAULT_CONFIG,
    ...input,
  });

export const runFactoryChat = async (input: FactoryChatRunInput): Promise<AgentRunResult> => {
  const repoRoot = path.resolve(input.repoRoot);
  const profileRoot = path.resolve(input.profileRoot ?? repoRoot);
  const continuationDepth = parseContinuationDepth(input.continuationDepth);
  const resolvedChatId = input.chatId ?? chatIdFromFactoryStream(input.stream);
  const resolvedProfile = await resolveFactoryChatProfile({
    repoRoot,
    profileRoot,
    requestedId: input.profileId,
    problem: input.problem,
  });
  const repoKey = repoKeyForRoot(repoRoot);
  const resolvedStream = resolvedChatId
    ? factoryChatSessionStream(repoRoot, resolvedProfile.root.id, resolvedChatId)
    : asString(input.stream) ?? factoryChatStream(repoRoot, resolvedProfile.root.id, input.objectiveId);
  const rebracketedObjectiveId = !input.objectiveId && resolvedChatId
    ? await resolveObjectiveIdFromSessionChain(input.runtime, resolvedStream)
    : undefined;
  let currentObjectiveId = input.objectiveId ?? rebracketedObjectiveId;
  const getCurrentObjectiveId = (): string | undefined => currentObjectiveId;
  const setCurrentObjectiveId = (objectiveId: string | undefined): void => {
    currentObjectiveId = objectiveId;
  };
  const effectiveObjectiveId = input.objectiveId ?? rebracketedObjectiveId;
  const resolvedMemoryScope = input.config.memoryScope === FACTORY_CHAT_DEFAULT_CONFIG.memoryScope
    ? (effectiveObjectiveId
      ? objectiveMemoryScope(repoKey, resolvedProfile.root.id, effectiveObjectiveId)
      : profileMemoryScope(repoKey, resolvedProfile.root.id))
    : input.config.memoryScope;
  const factoryLiveWaitState = { surfaced: false };
  const supervisorConfig = readSupervisorConfig(input.extraConfig);
  const startupEvents: ReadonlyArray<AgentEvent> = [
    {
      type: "profile.selected",
      runId: input.runId,
      agentId: "orchestrator",
      profileId: resolvedProfile.root.id,
      reason: resolvedProfile.selectionReason,
    },
    ...(effectiveObjectiveId
      ? [{
          type: "thread.bound" as const,
          runId: input.runId,
          agentId: "orchestrator",
          objectiveId: effectiveObjectiveId,
          ...(resolvedChatId ? { chatId: resolvedChatId } : {}),
          reason: rebracketedObjectiveId ? "rebracketed" as const : "startup" as const,
        }]
      : []),
    {
      type: "profile.resolved",
      runId: input.runId,
      agentId: "orchestrator",
      rootProfileId: resolvedProfile.root.id,
      importedProfileIds: resolvedProfile.imports.map((profile) => profile.id),
      profilePaths: resolvedProfile.profilePaths,
      fileHashes: resolvedProfile.fileHashes,
      resolvedHash: resolvedProfile.resolvedHash,
    },
  ];
  const runExtraConfig = {
    ...(input.extraConfig ?? {}),
    repoRoot,
    profileRoot,
    repoKey,
    repoMemoryScope: repoMemoryScope(repoKey),
    profileMemoryScope: resolvedMemoryScope,
    profileId: resolvedProfile.root.id,
    objectiveId: effectiveObjectiveId,
    resolvedProfileHash: resolvedProfile.resolvedHash,
    stream: resolvedStream,
  };
  const latestUserRequest = extractFactoryChatUserRequest(input.problem);
  if (
    effectiveObjectiveId
    && isFactoryObjectiveStatusQuestion(latestUserRequest)
    && typeof input.factoryService.getObjective === "function"
  ) {
    const objective = await input.factoryService.getObjective(effectiveObjectiveId).catch(() => undefined);
    if (objective) {
      const answer = formatFactoryObjectiveStatusAnswer(objective);
      return completeFactoryChatRunFromProjection({
        runInput: input,
        resolvedStream,
        memoryScope: resolvedMemoryScope,
        startupEvents,
        extraConfig: runExtraConfig,
        profilePromptHash: resolvedProfile.promptHash,
        profilePromptPath: resolvedProfile.promptPath,
        text: answer.text,
        note: answer.note,
      });
    }
  }
  const turnAnalysisCache = new Map<string, Promise<{
    readonly responseStyle: "conversational" | "work";
    readonly includeBoundObjectiveContext: boolean;
  }>>();
  const analyzeTurn = (problem: string): Promise<{
    readonly responseStyle: "conversational" | "work";
    readonly includeBoundObjectiveContext: boolean;
  }> => {
    const key = problem.replace(/\s+/g, " ").trim();
    const cached = turnAnalysisCache.get(key);
    if (cached) return cached;
    const created = analyzeFactoryChatTurn({
      llmText: input.llmText,
      llmStructured: input.llmStructured,
      apiReady: input.apiReady,
      problem: key,
    });
    turnAnalysisCache.set(key, created);
    return created;
  };
  const initialTurnAnalysis = await analyzeTurn(input.problem);
  const boundObjective = effectiveObjectiveId
    && initialTurnAnalysis.responseStyle === "work"
    && typeof input.factoryService.getObjective === "function"
    ? await input.factoryService.getObjective(effectiveObjectiveId).catch(() => undefined)
    : undefined;
  const autoHandoff = decideFactoryChatAutoHandoff({
    currentProfileId: resolvedProfile.root.id,
    handoffTargets: resolvedProfile.handoffTargets,
    problem: input.problem,
    responseStyle: initialTurnAnalysis.responseStyle,
    hasBoundObjective: Boolean(effectiveObjectiveId),
  });
  const boundObjectiveAutoDispatch = decideFactoryChatBoundObjectiveDispatch({
    problem: latestUserRequest,
    responseStyle: initialTurnAnalysis.responseStyle,
    boundObjective,
  });
  const autoDispatch = decideFactoryChatAutoDispatch({
    currentProfileId: resolvedProfile.root.id,
    problem: input.problem,
    responseStyle: initialTurnAnalysis.responseStyle,
    hasBoundObjective: Boolean(effectiveObjectiveId),
  });
  let forcedAutoHandoffUsed = false;
  let forcedBoundObjectiveDispatchUsed = false;
  let forcedAutoDispatchUsed = false;
  const llmStructuredWithAutoHandoff: FactoryChatRunInput["llmStructured"] = async (opts) => {
    if (autoHandoff && opts.schemaName === "agent_action" && forcedAutoHandoffUsed === false) {
      forcedAutoHandoffUsed = true;
      const forcedAction = {
        thought: `handoff clear ${autoHandoff.targetProfileId} work from Tech Lead`,
        action: {
          type: "tool",
          name: "profile.handoff",
          input: JSON.stringify({
            profileId: autoHandoff.targetProfileId,
            reason: autoHandoff.reason,
            goal: autoHandoff.goal,
            currentState: autoHandoff.currentState,
            doneWhen: autoHandoff.doneWhen,
          }),
          text: null,
        },
      };
      return {
        parsed: opts.schema.parse(forcedAction),
        raw: JSON.stringify(forcedAction),
      };
    }
    if (boundObjectiveAutoDispatch && opts.schemaName === "agent_action" && forcedBoundObjectiveDispatchUsed === false) {
      const dispatchObjectiveId = getCurrentObjectiveId();
      if (
        boundObjectiveAutoDispatch.action !== "react"
        || (typeof dispatchObjectiveId === "string" && dispatchObjectiveId.length > 0)
      ) {
        forcedBoundObjectiveDispatchUsed = true;
        const forcedAction = {
          thought: boundObjectiveAutoDispatch.reason,
          action: {
            type: "tool",
            name: "factory.dispatch",
            input: JSON.stringify({
              action: boundObjectiveAutoDispatch.action,
              ...(boundObjectiveAutoDispatch.action === "react"
                ? {
                    objectiveId: dispatchObjectiveId,
                    note: boundObjectiveAutoDispatch.note,
                  }
                : {
                    prompt: boundObjectiveAutoDispatch.prompt,
                  }),
              reason: boundObjectiveAutoDispatch.reason,
            }),
            text: null,
          },
        };
        return {
          parsed: opts.schema.parse(forcedAction),
          raw: JSON.stringify(forcedAction),
        };
      }
    }
    if (autoDispatch && opts.schemaName === "agent_action" && forcedAutoDispatchUsed === false) {
      forcedAutoDispatchUsed = true;
      const forcedAction = {
        thought: "start the infrastructure investigation in a tracked objective before answering",
        action: {
          type: "tool",
          name: "factory.dispatch",
          input: JSON.stringify({
            action: "create",
            prompt: autoDispatch.prompt,
            objectiveMode: autoDispatch.objectiveMode,
            reason: autoDispatch.reason,
          }),
          text: null,
        },
      };
      return {
        parsed: opts.schema.parse(forcedAction),
        raw: JSON.stringify(forcedAction),
      };
    }
    return input.llmStructured(opts);
  };
  const discoveryBudget = resolvedProfile.orchestration.discoveryBudget;
  let discoveryUsed = 0;
  const consumeDiscoveryBudget = (): void => {
    if (discoveryBudget === undefined) return;
    discoveryUsed += 1;
    if (discoveryUsed > discoveryBudget) {
      throw new Error("Profile discovery budget exhausted");
    }
  };
  const capabilities = createFactoryChatCapabilities({
    queue: input.queue,
    runId: input.runId,
    stream: resolvedStream,
    repoRoot,
    repoKey,
    profileRoot,
    problem: input.problem,
    chatId: resolvedChatId,
    userId: input.userId,
    organizationId: input.organizationId,
    continuationDepth,
    currentJobId: input.control?.jobId,
    dataDir: input.dataDir,
    memoryTools: input.memoryTools,
    profile: resolvedProfile,
    factoryService: input.factoryService,
    getCurrentObjectiveId,
    setCurrentObjectiveId,
    consumeDiscoveryBudget,
    liveWaitState: factoryLiveWaitState,
    supervisorConfig,
  });
  const describeActiveChild = async () => {
    const activeChildren = (await listChildJobsForRun(input.queue, input.runId))
      .filter((job) => isActiveJobStatus(job.status))
      .sort((left, right) => right.updatedAt - left.updatedAt);
    const activeChild = activeChildren[0];
    if (!activeChild) return undefined;
    const snapshot = await codexJobSnapshot(activeChild, input.dataDir);
    return {
      jobId: activeChild.id,
      detail: summarizeChildProgress({
        lastMessage: asString(snapshot.lastMessage),
        stderrTail: asString(snapshot.stderrTail),
        stdoutTail: asString(snapshot.stdoutTail),
      }),
    };
  };
  const onIterationBudgetExhausted: NonNullable<AgentRunInput["onIterationBudgetExhausted"]> = async ({ runId, problem, config, progress }) => {
    if (isStuckProgress(progress)) return undefined;
    const objectiveId = getCurrentObjectiveId();
    if (objectiveId) {
      const objective = await input.factoryService.getObjective(objectiveId).catch(() => undefined);
      if (objective && !isTerminalObjectiveStatus(objective.status) && !objective.archivedAt && objective.status !== "blocked") {
        return {
          finalText: [
            "Work is still running in this chat.",
            `${objective.title || objective.objectiveId} is ${objective.status}${objective.phase ? ` (${objective.phase})` : ""}.`,
            objective.latestSummary ?? objective.nextAction ?? "Keep this chat open for live updates.",
            "Keep this chat open for live updates.",
          ].filter(Boolean).join("\n\n"),
          note: `${objective.objectiveId} still ${objective.status}`,
        };
      }
      if (objective) {
        const answer = formatFactoryObjectiveBudgetAnswer(objective, extractFactoryChatUserRequest(problem));
        return {
          finalText: answer.text,
          note: answer.note,
        };
      }
    }
    const nextMaxIterations = nextIterationBudget(config.maxIterations);
    if (nextMaxIterations === undefined) return undefined;
    const nextRunId = nextId("run");
    const nextConfig = normalizeFactoryChatConfig({
      ...input.config,
      maxIterations: nextMaxIterations,
      memoryScope: input.config.memoryScope,
    });
    const created = await input.queue.enqueue({
      agentId: "factory",
      lane: "chat",
      sessionKey: `factory-chat:${resolvedStream}`,
      singletonMode: "allow",
      maxAttempts: 1,
      payload: {
        kind: "factory.run",
        stream: resolvedStream,
        runId: nextRunId,
        problem,
        profileId: resolvedProfile.root.id,
        ...(resolvedChatId ? { chatId: resolvedChatId } : {}),
        ...(objectiveId ? { objectiveId } : {}),
        config: nextConfig,
        continuationDepth: continuationDepth + 1,
        extraConfig: {
          ...(input.extraConfig ?? {}),
          supervisor: {
            ...((input.extraConfig?.supervisor && typeof input.extraConfig.supervisor === "object" && !Array.isArray(input.extraConfig.supervisor))
              ? input.extraConfig.supervisor as Record<string, unknown>
              : {}),
            ...supervisorConfig,
          },
        },
      },
    });
    const summary = `Reached the current ${config.maxIterations}-step slice. Continuing automatically in this project chat as ${nextRunId} with a ${nextMaxIterations}-step budget.`;
    return {
      finalText: `${summary}\n\nLive updates will keep appearing here.`,
      note: `continued automatically as ${nextRunId}`,
      events: [{
        type: "run.continued",
        runId,
        agentId: "orchestrator",
        nextRunId,
        nextJobId: created.id,
        profileId: resolvedProfile.root.id,
        objectiveId,
        previousMaxIterations: config.maxIterations,
        nextMaxIterations,
        continuationDepth: continuationDepth + 1,
        summary,
      }],
    };
  };
  return await runAgent({
    ...input,
    llmStructured: llmStructuredWithAutoHandoff,
    config: {
      ...input.config,
      memoryScope: resolvedMemoryScope,
    },
    prompts: {
      system: resolvedProfile.systemPrompt,
      user: { loop: FACTORY_CHAT_LOOP_TEMPLATE },
    },
    promptHash: resolvedProfile.promptHash,
    promptPath: resolvedProfile.promptPath,
    workflowId: FACTORY_CHAT_WORKFLOW_ID,
    workflowVersion: FACTORY_CHAT_WORKFLOW_VERSION,
    toolAllowlist: resolvedProfile.toolAllowlist,
    startupEvents,
    extraConfig: runExtraConfig,
    promptContextBuilder: async (promptInput) => {
      const projectedContext = await loadProjectedChatContext({
        dataDir: input.dataDir,
        sessionStream: resolvedStream,
      });
      const turnAnalysis = await analyzeTurn(promptInput.problem);
      const lightweightConversation = turnAnalysis.includeBoundObjectiveContext === false;
      const imports = await buildFactoryChatContextImports({
        memoryTools: input.memoryTools,
        repoKey,
        profileId: resolvedProfile.root.id,
        primaryScope: resolvedMemoryScope,
        primarySummary: promptInput.memorySummary,
        query: promptInput.problem,
        runId: input.runId,
        iteration: promptInput.iteration,
        objectiveId: getCurrentObjectiveId(),
        queue: input.queue,
        stream: resolvedStream,
        factoryService: input.factoryService,
        includeBoundObjectiveContext: !lightweightConversation,
      });
      const explicitImports: FactoryChatContextImports = {
        ...(imports.profileMemorySummary ? { profileMemorySummary: imports.profileMemorySummary } : {}),
        ...(imports.objective ? { objective: imports.objective } : {}),
        ...(imports.runtime ? { runtime: imports.runtime } : {}),
      };
      const conversationProjection = await loadConversationProjection({
        memoryTools: input.memoryTools,
        repoKey,
        profileId: resolvedProfile.root.id,
        sessionStream: resolvedStream,
        dataDir: input.dataDir,
        query: promptInput.problem,
        runId: input.runId,
        iteration: promptInput.iteration,
        actor: "factory-chat",
      });
      const chatContext = projectedContext
        ? withFactoryChatContextImports(projectedContext, explicitImports)
        : undefined;
      return {
        transcript: chatContext
          ? renderFactoryChatConversationTranscript(chatContext.conversation)
          : promptInput.transcript,
        context_imports: renderFactoryChatContextImports(explicitImports),
        memory: explicitImports.profileMemorySummary ?? "(empty)",
        response_style: renderFactoryResponseStyleGuidance(
          projectedContext?.style.responseStyle ?? turnAnalysis.responseStyle,
        ),
        user_preferences: conversationProjection.userPreferences ?? "(none)",
        session_recall: renderSessionRecallSummary(conversationProjection.sessionRecall) ?? "(none)",
        situation: await buildFactorySituation({
          queue: input.queue,
          runId: input.runId,
          stream: resolvedStream,
          profile: resolvedProfile,
          getCurrentObjectiveId,
          factoryService: input.factoryService,
          dataDir: input.dataDir,
          detailLevel: lightweightConversation ? "light" : "full",
        }),
      };
    },
    capabilities,
    onIterationBudgetExhausted,
    failureFinalizer: createLiveFactoryFailureFinalizer({
      factoryService: input.factoryService,
      getCurrentObjectiveId,
      describeActiveChild,
    }),
    finalizer: combineFinalizers(
      createLiveFactoryFinalizer({
        factoryService: input.factoryService,
        getCurrentObjectiveId,
        liveWaitState: factoryLiveWaitState,
        finalWhileChildRunning: resolvedProfile.orchestration.finalWhileChildRunning,
        describeActiveChild,
      }),
      input.finalizer,
    ),
  });
};
