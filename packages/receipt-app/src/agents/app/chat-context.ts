import type { AgentEvent } from "../../modules/agent";
import type { FactoryChatContextSourceRef } from "../factory/chat-context";

export type AppChatContextMessage = {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly runId: string;
  readonly ts: number;
  readonly refs: ReadonlyArray<FactoryChatContextSourceRef>;
};

export type AppChatRuntimeDisplayStatus =
  | "queued"
  | "running"
  | "syncing"
  | "completed"
  | "failed"
  | "stalled";

export type AppChatRuntimeStepKind =
  | "status"
  | "thinking"
  | "action"
  | "tool"
  | "progress"
  | "memory"
  | "validation"
  | "final";

export type AppChatRuntimeActivityStep = {
  readonly id: string;
  readonly kind: AppChatRuntimeStepKind;
  readonly label: string;
  readonly summary: string;
  readonly state?: "queued" | "running" | "completed" | "failed";
  readonly ts: number;
  readonly runId: string;
  readonly jobId?: string;
};

export type AppChatRuntimeProgressSnapshot = {
  readonly text: string;
  readonly status?: string;
  readonly jobId?: string;
  readonly updatedAt: number;
};

export type AppChatContextRun = {
  readonly runId: string;
  readonly status?: "running" | "failed" | "completed";
  readonly displayStatus: AppChatRuntimeDisplayStatus;
  readonly firstTs: number;
  readonly updatedAt: number;
  readonly terminal: boolean;
  readonly currentStep?: AppChatRuntimeActivityStep;
  readonly steps: ReadonlyArray<AppChatRuntimeActivityStep>;
  readonly progress?: AppChatRuntimeProgressSnapshot;
};

export type AppChatContextProjection = {
  readonly version: 2;
  readonly chatId: string;
  readonly profileId: "app-chat";
  readonly updatedAt: number;
  readonly conversation: ReadonlyArray<AppChatContextMessage>;
  readonly runs: ReadonlyArray<AppChatContextRun>;
  readonly bindings: {
    readonly chatId: string;
    readonly profileId: "app-chat";
    readonly objectiveId?: string;
    readonly latestRunId?: string;
  };
  readonly source: {
    readonly sessionStream: string;
    readonly runStreams: ReadonlyArray<string>;
    readonly lastGlobalSeq: number;
    readonly receiptRefs: ReadonlyArray<FactoryChatContextSourceRef>;
    readonly repoKey: string;
  };
};

export type AppChatContextReceiptLike = {
  readonly stream: string;
  readonly ts: number;
  readonly hash: string;
  readonly body: AgentEvent;
  readonly id?: string;
  readonly eventType?: string;
  readonly globalSeq?: number;
};

const normalizeForGrouping = (value: string): string =>
  value.replace(/\s+/g, " ").trim();

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

/**
 * Continuation finals are lifecycle markers emitted when a run exhausts its
 * iteration budget and immediately queues the next run. They should feed live
 * status UI, but they are not assistant answers and must not be projected into
 * persisted chat history.
 */
const isContinuationFinalText = (value: string): boolean =>
  /\bcontinu(?:e|ing|ed)\s+automatically\b/i.test(value);

const isObjectiveTrackingNoticeText = (value: string): boolean => {
  const text = normalizeForGrouping(value).toLowerCase();
  return text.startsWith("tracking factory objective ")
    || (
      text.includes("live progress")
      && text.includes("receipt objective projection")
      && text.includes("not another chat polling loop")
    )
    || (
      text.startsWith("handed this to ")
      && text.includes("queued profile continuation")
      && text.includes("follow the continuation through receipt state")
    );
};

const isNonAnswerFinalText = (value: string): boolean =>
  isContinuationFinalText(value) || isObjectiveTrackingNoticeText(value);

const isTerminalRunStatus = (status: AppChatContextRun["status"] | undefined): boolean =>
  status === "failed" || status === "completed";

const isTerminalObjectiveStatus = (status: string): boolean =>
  status === "blocked" || status === "completed" || status === "failed" || status === "canceled";

const objectiveStatusLabel = (status: string): string => {
  switch (status) {
    case "blocked":
      return "blocked";
    case "completed":
      return "complete";
    case "failed":
      return "failed";
    case "canceled":
      return "canceled";
    default:
      return "active";
  }
};

const isObjectiveHandoffRunId = (runId: string | undefined): boolean =>
  Boolean(runId?.startsWith("run_objective_handoff_"));

const USER_REQUEST_MARKER = "\nUser request:\n";
const MAX_ACTIVITY_STEPS_PER_RUN = 24;
const STALLED_RUN_AGE_MS = 3 * 60 * 1000;

/**
 * App chat runs wrap the user's text in a Receipt supervisor prompt. The prompt
 * is useful for the runtime but should not become the durable user transcript.
 */
const displayProblemText = (problem: string): string => {
  const text = problem.trim();
  const markerIndex = text.lastIndexOf(USER_REQUEST_MARKER);
  if (markerIndex < 0) return text;
  const userText = text.slice(markerIndex + USER_REQUEST_MARKER.length).trim();
  return userText || text;
};

const stripMarkdownDecoration = (value: string): string =>
  value
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

const redactSensitiveInlineValues = (value: string): string =>
  value
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[redacted-key]")
    .replace(/\bASIA[0-9A-Z]{16}\b/g, "[redacted-key]")
    .replace(/\barn:aws:[^\s,;)"']+/gi, "[aws-arn]")
    .replace(/\b\d{12}\b/g, "[aws-account]")
    .replace(/(aws_(?:secret_access_key|access_key_id|session_token)\s*[=:]\s*)\S+/gi, "$1[redacted]")
    .replace(/((?:secret|token|password|credential)s?\s*[=:]\s*)\S+/gi, "$1[redacted]");

const clampActivityText = (value: string, maxLength = 140): string => {
  const compact = redactSensitiveInlineValues(stripMarkdownDecoration(value));
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, maxLength - 3).trimEnd()}...`;
};

const extractJobId = (value: string | undefined): string | undefined => {
  const text = value?.trim();
  if (!text) return undefined;
  const match = text.match(/\b(job_[A-Za-z0-9_.-]+)/);
  return match?.[1];
};

const humanizeToolName = (value: string | undefined): string => {
  const normalized = value?.trim();
  if (!normalized) return "tool";
  if (normalized === "profile.handoff") return "Handoff";
  if (/shell|exec|command|terminal/i.test(normalized)) return "command";
  if (/aws/i.test(normalized)) return "AWS tool";
  if (/jobs\.list/i.test(normalized)) return "job status";
  if (/receipt\.job|job/i.test(normalized)) return "Receipt job";
  return normalized.replace(/[_-]+/g, " ");
};

const summarizeReceiptRuntimeActivity = (value: string): string | undefined => {
  const text = value.toLowerCase();
  const jobCount = value.match(/\b(\d{1,4})\s+jobs?\b/i)?.[1];

  if (text.includes("runtime connection interrupted") || text.includes("reconnecting to the job")) {
    return "Reconnected to the Receipt runtime.";
  }
  if (text.includes("started iteration")) {
    const iteration = value.match(/started iteration\s+(\d+)/i)?.[1];
    return iteration ? `Started reasoning step ${iteration}.` : "Started a reasoning step.";
  }
  if (text.includes("jobs.list")) {
    if (text.includes("planned")) return "Planned a Receipt job check.";
    if (jobCount) return `Checked ${jobCount} Receipt job${jobCount === "1" ? "" : "s"}.`;
    if (text.includes("returned")) return "Checked Receipt job status.";
    return "Checked Receipt job progress.";
  }
  if (
    (text.includes('"jobid"') || text.includes("jobid") || text.includes("job_")) &&
    (text.includes('"status"') || text.includes("leased") || text.includes("queued") || text.includes("completed"))
  ) {
    return "Checked Receipt job status.";
  }

  return undefined;
};

const summarizeAwsOrCommandActivity = (value: string): string | undefined => {
  const receiptRuntimeSummary = summarizeReceiptRuntimeActivity(value);
  if (receiptRuntimeSummary) return receiptRuntimeSummary;

  const text = value.toLowerCase();
  if (text.includes("get-caller-identity") || text.includes("caller identity") || text.includes("account scope")) {
    return "Checked AWS account scope.";
  }
  if (
    text.includes("describe-instances") ||
    text.includes("ec2 instance") ||
    text.includes("ec2 inventory") ||
    (text.includes("aws") && text.includes("us-east-1"))
  ) {
    return "Listed EC2 instances in us-east-1.";
  }
  if (text.includes("s3 bucket") || text.includes("list-buckets")) {
    return "Listed S3 buckets.";
  }
  if (text.includes("aws")) {
    return "Collected AWS evidence.";
  }
  if (text.includes("running command:") || text.includes("command completed") || text.includes("stdout") || text.includes("stderr")) {
    return "Updated command progress.";
  }
  return undefined;
};

const summarizeRuntimeNote = (value: string | undefined, status?: AppChatContextRun["status"]): string => {
  const note = value?.trim();
  if (!note) {
    if (status === "completed") return "Receipt completed the run.";
    if (status === "failed") return "Receipt run failed.";
    return "Receipt is working.";
  }

  const lower = note.toLowerCase();
  const handoffTarget = note.match(/queued\s+([a-z0-9_-]+)\s+profile\s+handoff/i)?.[1]
    ?? note.match(/^([a-z0-9_-]+)\s+handoff\s+queued\b/i)?.[1];
  if (handoffTarget) return `Handing off to ${handoffTarget}.`;
  if (lower.includes("queued job") || lower.includes("job queued")) return "Receipt queued the run.";
  if (lower.includes("started working") || lower.includes("chat turn started")) return "Receipt started working.";
  if (lower.includes("completed the turn") || lower.includes("chat turn completed")) return "Receipt completed the turn.";
  if (lower.includes("factory") && lower.includes("reconcil")) return "Factory is reconciling progress.";
  if (lower.includes("evidence")) return "Writing evidence artifacts.";

  const awsOrCommandSummary = summarizeAwsOrCommandActivity(note);
  if (awsOrCommandSummary) return awsOrCommandSummary;

  const heading = note.match(/\*\*([^*]{3,80})\*\*/);
  if (heading?.[1]) return `${clampActivityText(heading[1], 90)}.`;

  return clampActivityText(note);
};

const summarizeToolObservation = (tool: string, output: string): string => {
  const awsOrCommandSummary = summarizeAwsOrCommandActivity(output);
  if (awsOrCommandSummary) return awsOrCommandSummary;

  const countMatch = output.match(/\b(\d{1,5})\s+(?:ec2\s+)?instances?\b/i);
  if (countMatch) return `Collected EC2 inventory evidence for ${countMatch[1]} instances.`;

  return `Observed ${humanizeToolName(tool)} result.`;
};

const formatByteDelta = (before: number, after: number): string => {
  if (!Number.isFinite(before) || !Number.isFinite(after) || before <= 0) return "";
  const reduction = Math.max(0, before - after);
  return reduction > 0 ? ` (${reduction.toLocaleString()} chars trimmed)` : "";
};

const activityStepForReceipt = (
  receipt: AppChatContextReceiptLike,
): AppChatRuntimeActivityStep | undefined => {
  const runId = asString((receipt.body as { readonly runId?: unknown }).runId);
  if (!runId) return undefined;

  switch (receipt.body.type) {
    case "problem.set":
      if (isObjectiveHandoffRunId(runId)) return undefined;
      return {
        id: receipt.hash,
        kind: "status",
        label: "Request",
        summary: "Captured the user request.",
        state: "queued",
        ts: receipt.ts,
        runId,
      };
    case "run.configured":
      return {
        id: receipt.hash,
        kind: "status",
        label: "Configured",
        summary: "Prepared the Receipt run.",
        state: "queued",
        ts: receipt.ts,
        runId,
      };
    case "run.status": {
      if (/^objective\s+(?:blocked|canceled|completed|failed)\s+handoff$/i.test(receipt.body.note?.trim() ?? "")) {
        return undefined;
      }
      if (receipt.body.status === "completed" && /\b(?:completed the turn|chat turn completed)\b/i.test(receipt.body.note?.trim() ?? "")) {
        return undefined;
      }
      const summary = summarizeRuntimeNote(receipt.body.note, receipt.body.status);
      return {
        id: receipt.hash,
        kind: "progress",
        label: receipt.body.status === "failed"
          ? "Failed"
          : receipt.body.status === "completed"
            ? "Completed"
            : "Working",
        summary,
        state: receipt.body.status === "failed"
          ? "failed"
          : receipt.body.status === "completed"
            ? "completed"
            : "running",
        ts: receipt.ts,
        runId,
        jobId: extractJobId(receipt.body.note),
      };
    }
    case "iteration.started":
      return {
        id: receipt.hash,
        kind: "thinking",
        label: "Thinking",
        summary: `Started reasoning step ${receipt.body.iteration}.`,
        state: "running",
        ts: receipt.ts,
        runId,
      };
    case "thought.logged":
      return {
        id: receipt.hash,
        kind: "thinking",
        label: "Thinking",
        summary: "Reasoning through the next action.",
        state: "running",
        ts: receipt.ts,
        runId,
      };
    case "context.pruned":
      return {
        id: receipt.hash,
        kind: "thinking",
        label: "Context",
        summary: receipt.body.note
          ? `${clampActivityText(receipt.body.note)}${formatByteDelta(receipt.body.before, receipt.body.after)}.`
          : `Trimmed context for reasoning step ${receipt.body.iteration}${formatByteDelta(receipt.body.before, receipt.body.after)}.`,
        state: "completed",
        ts: receipt.ts,
        runId,
      };
    case "context.compacted":
      return {
        id: receipt.hash,
        kind: "thinking",
        label: "Context",
        summary: receipt.body.note
          ? `${clampActivityText(receipt.body.note)}${formatByteDelta(receipt.body.before, receipt.body.after)}.`
          : `Compacted context after ${receipt.body.reason}.`,
        state: "completed",
        ts: receipt.ts,
        runId,
      };
    case "overflow.recovered":
      return {
        id: receipt.hash,
        kind: "validation",
        label: "Recovered",
        summary: receipt.body.note
          ? clampActivityText(receipt.body.note)
          : "Recovered from model context overflow.",
        state: "completed",
        ts: receipt.ts,
        runId,
      };
    case "action.planned":
      return {
        id: receipt.hash,
        kind: "action",
        label: receipt.body.actionType === "final" ? "Answer" : "Plan",
        summary: receipt.body.actionType === "final"
          ? "Preparing the final answer."
          : `Planning ${humanizeToolName(receipt.body.name)}.`,
        state: "running",
        ts: receipt.ts,
        runId,
      };
    case "tool.called": {
      const summary = receipt.body.summary
        ? summarizeRuntimeNote(receipt.body.summary)
        : `Running ${humanizeToolName(receipt.body.tool)}.`;
      return {
        id: receipt.hash,
        kind: "tool",
        label: humanizeToolName(receipt.body.tool),
        summary,
        state: receipt.body.error ? "failed" : "running",
        ts: receipt.ts,
        runId,
      };
    }
    case "tool.observed":
      return {
        id: receipt.hash,
        kind: "tool",
        label: humanizeToolName(receipt.body.tool),
        summary: summarizeToolObservation(receipt.body.tool, receipt.body.output),
        state: "completed",
        ts: receipt.ts,
        runId,
      };
    case "memory.slice":
      return {
        id: receipt.hash,
        kind: "memory",
        label: "Memory",
        summary: `Loaded ${receipt.body.itemCount} memory item${receipt.body.itemCount === 1 ? "" : "s"}.`,
        state: "completed",
        ts: receipt.ts,
        runId,
      };
    case "memory.flushed":
      return {
        id: receipt.hash,
        kind: "memory",
        label: "Memory",
        summary: `Saved ${receipt.body.chars.toLocaleString()} chars to memory.`,
        state: "completed",
        ts: receipt.ts,
        runId,
      };
    case "profile.selected":
      return {
        id: receipt.hash,
        kind: "status",
        label: "Profile",
        summary: `Selected ${clampActivityText(receipt.body.profileId, 80)} profile.`,
        state: "completed",
        ts: receipt.ts,
        runId,
      };
    case "profile.resolved":
      return {
        id: receipt.hash,
        kind: "status",
        label: "Profile",
        summary: `Loaded ${clampActivityText(receipt.body.rootProfileId, 80)} profile context.`,
        state: "completed",
        ts: receipt.ts,
        runId,
      };
    case "profile.handoff": {
      const goal = receipt.body.goal
        ? clampActivityText(receipt.body.goal, 120).replace(/[.?!]+$/g, "")
        : undefined;
      return {
        id: receipt.hash,
        kind: "progress",
        label: "Handoff",
        summary: [
          `Handed off to ${clampActivityText(receipt.body.toProfileId, 80)}`,
          goal ? `for ${goal}` : undefined,
          receipt.body.nextJobId ? `queued job ${clampActivityText(receipt.body.nextJobId, 80)}` : undefined,
        ].filter(Boolean).join("; ") + ".",
        state: receipt.body.nextJobId ? "running" : "completed",
        ts: receipt.ts,
        runId,
        jobId: receipt.body.nextJobId,
      };
    }
    case "thread.bound":
      return {
        id: receipt.hash,
        kind: "progress",
        label: receipt.body.created ? "Factory Created" : "Factory Linked",
        summary: receipt.body.created
          ? `Created Factory objective ${clampActivityText(receipt.body.objectiveId, 80)}.`
          : `Tracking Factory objective ${clampActivityText(receipt.body.objectiveId, 80)}.`,
        state: "running",
        ts: receipt.ts,
        runId,
      };
    case "agent.delegated":
      return {
        id: receipt.hash,
        kind: "progress",
        label: "Delegated",
        summary: receipt.body.summary
          ? clampActivityText(receipt.body.summary)
          : `Delegated work to ${humanizeToolName(receipt.body.delegatedTo)}.`,
        state: "running",
        ts: receipt.ts,
        runId,
        jobId: receipt.body.subJobId,
      };
    case "subagent.merged":
      return {
        id: receipt.hash,
        kind: "progress",
        label: "Merged",
        summary: receipt.body.summary
          ? clampActivityText(receipt.body.summary)
          : "Merged child agent progress.",
        state: "completed",
        ts: receipt.ts,
        runId,
        jobId: receipt.body.subJobId,
      };
    case "objective.handoff":
      return {
        id: receipt.hash,
        kind: "progress",
        label: "Objective",
        summary: isTerminalObjectiveStatus(receipt.body.status)
          ? `Factory objective ${objectiveStatusLabel(receipt.body.status)}: ${clampActivityText(receipt.body.summary || receipt.body.title).replace(/[.?!]+$/g, "")}.`
          : clampActivityText(receipt.body.summary || receipt.body.title),
        state: isTerminalObjectiveStatus(receipt.body.status) ? "completed" : "running",
        ts: receipt.ts,
        runId,
      };
    case "validation.report":
      return {
        id: receipt.hash,
        kind: "validation",
        label: receipt.body.ok ? "Validated" : "Blocked",
        summary: clampActivityText(receipt.body.summary),
        state: receipt.body.ok ? "completed" : "failed",
        ts: receipt.ts,
        runId,
      };
    case "response.finalized":
      if (isObjectiveHandoffRunId(runId)) return undefined;
      if (isNonAnswerFinalText(receipt.body.content)) return undefined;
      return {
        id: receipt.hash,
        kind: "final",
        label: "Final",
        summary: "Final answer is ready.",
        state: "completed",
        ts: receipt.ts,
        runId,
      };
    default:
      return undefined;
  }
};

const appendActivityStep = (
  existing: ReadonlyArray<AppChatRuntimeActivityStep>,
  next: AppChatRuntimeActivityStep,
): ReadonlyArray<AppChatRuntimeActivityStep> => {
  const latest = existing.at(-1);
  if (
    latest &&
    (
      (
        latest.kind === next.kind &&
        latest.label === next.label &&
        (
          (latest.summary === next.summary && latest.state === next.state)
          || latest.label === "Handoff"
        )
      ) ||
      (
        latest.label === "Handoff" &&
        next.label === "Handoff"
      )
    )
  ) {
    return [...existing.slice(0, -1), next].slice(-MAX_ACTIVITY_STEPS_PER_RUN);
  }

  return [...existing, next].slice(-MAX_ACTIVITY_STEPS_PER_RUN);
};

const resolveDisplayStatus = (input: {
  readonly status?: AppChatContextRun["status"];
  readonly terminal: boolean;
  readonly updatedAt: number;
  readonly projectionUpdatedAt: number;
  readonly hasFinalResponse: boolean;
}): AppChatRuntimeDisplayStatus => {
  if (input.status === "failed") return "failed";
  if (input.status === "completed") {
    return input.hasFinalResponse ? "completed" : "syncing";
  }
  if (input.terminal && !input.hasFinalResponse) return "syncing";
  if (!input.status) return "queued";
  if (input.projectionUpdatedAt - input.updatedAt > STALLED_RUN_AGE_MS) return "stalled";
  return "running";
};

const toSourceRef = (receipt: AppChatContextReceiptLike): FactoryChatContextSourceRef => ({
  stream: receipt.stream,
  eventType: receipt.eventType ?? receipt.body.type,
  ts: receipt.ts,
  receiptHash: receipt.hash,
  receiptId: receipt.id,
  globalSeq: receipt.globalSeq,
});

const objectiveIdFromAppChatEvent = (event: AgentEvent): string | undefined => {
  switch (event.type) {
    case "thread.bound":
    case "objective.handoff":
      return event.objectiveId;
    default:
      return undefined;
  }
};

const mergeSourceRefs = (
  existing: ReadonlyArray<FactoryChatContextSourceRef>,
  next: FactoryChatContextSourceRef,
): ReadonlyArray<FactoryChatContextSourceRef> => {
  if (existing.some((ref) => ref.receiptHash === next.receiptHash && ref.stream === next.stream)) {
    return existing;
  }
  return [...existing, next];
};

export const APP_CHAT_PROFILE_ID = "app-chat";

export const isAppChatSessionStream = (stream: string | undefined): boolean => {
  const value = stream?.trim();
  return Boolean(value && /^apps\/start\/[^/]+\/app-chat\/sessions\/[^/]+$/.test(value));
};

export const appChatSessionStreamFromStream = (stream: string | undefined): string | undefined => {
  const value = stream?.trim();
  if (!value) return undefined;
  const runMarker = "/runs/";
  const runIndex = value.indexOf(runMarker);
  const candidate = runIndex >= 0 ? value.slice(0, runIndex) : value;
  return isAppChatSessionStream(candidate) ? candidate : undefined;
};

export const parseAppChatSessionStream = (stream: string): {
  readonly repoKey: string;
  readonly chatId: string;
  readonly profileId: "app-chat";
} | undefined => {
  const normalized = appChatSessionStreamFromStream(stream);
  if (!normalized) return undefined;
  const match = normalized.match(/^apps\/start\/([^/]+)\/app-chat\/sessions\/(.+)$/);
  if (!match) return undefined;
  const [, repoKey, encodedChatId] = match;
  const decode = (value: string): string => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  return {
    repoKey,
    chatId: decode(encodedChatId),
    profileId: APP_CHAT_PROFILE_ID,
  };
};

export const projectAppChatContextFromReceipts = (input: {
  readonly sessionStream: string;
  readonly receipts: ReadonlyArray<AppChatContextReceiptLike>;
  readonly updatedAt?: number;
}): AppChatContextProjection | undefined => {
  const parsed = parseAppChatSessionStream(input.sessionStream);
  if (!parsed) return undefined;

  const ordered = [...input.receipts]
    .filter((receipt) => appChatSessionStreamFromStream(receipt.stream) === input.sessionStream)
    .sort((left, right) =>
      (left.globalSeq ?? Number.MAX_SAFE_INTEGER) - (right.globalSeq ?? Number.MAX_SAFE_INTEGER)
      || left.ts - right.ts
      || left.hash.localeCompare(right.hash));
  const sessionReceipts = ordered.filter((receipt) => receipt.stream === input.sessionStream);
  const candidateConversationReceipts = sessionReceipts.some((receipt) =>
    receipt.body.type === "problem.set" || receipt.body.type === "response.finalized")
    ? sessionReceipts
    : ordered;

  const messages = new Map<string, {
    role: "user" | "assistant";
    text: string;
    runId: string;
    ts: number;
    refs: ReadonlyArray<FactoryChatContextSourceRef>;
    orderKey: number;
  }>();
  const runs = new Map<string, {
    runId: string;
    status?: AppChatContextRun["status"];
    firstTs: number;
    updatedAt: number;
    terminal: boolean;
    steps: ReadonlyArray<AppChatRuntimeActivityStep>;
    progress?: AppChatRuntimeProgressSnapshot;
  }>();
  const finalizedRunIds = new Set<string>();

  for (const receipt of ordered) {
    if (receipt.body.type !== "response.finalized") continue;
    const runId = asString((receipt.body as { readonly runId?: unknown }).runId);
    if (!runId || isNonAnswerFinalText(receipt.body.content)) continue;
    finalizedRunIds.add(runId);
  }

  for (const receipt of ordered) {
    const runId = asString((receipt.body as { readonly runId?: unknown }).runId);
    if (!runId) continue;
    const nextStatus = receipt.body.type === "run.status" ? receipt.body.status : undefined;
    const currentRun = runs.get(runId);
    const status = currentRun?.terminal === true && !isTerminalRunStatus(nextStatus)
      ? currentRun.status
      : nextStatus ?? currentRun?.status;
    const shouldIgnoreActivity =
      currentRun?.terminal === true &&
      receipt.body.type === "run.status" &&
      !isTerminalRunStatus(nextStatus);
    const step = shouldIgnoreActivity ? undefined : activityStepForReceipt(receipt);
    const steps = step ? appendActivityStep(currentRun?.steps ?? [], step) : currentRun?.steps ?? [];
    const progress = receipt.body.type === "run.status" && step
      ? {
          text: step.summary,
          status: receipt.body.status,
          jobId: step.jobId,
          updatedAt: receipt.ts,
        }
      : currentRun?.progress;
    runs.set(runId, {
      runId,
      status,
      firstTs: currentRun ? Math.min(currentRun.firstTs, receipt.ts) : receipt.ts,
      updatedAt: Math.max(currentRun?.updatedAt ?? receipt.ts, receipt.ts),
      terminal: isTerminalRunStatus(status) || currentRun?.terminal === true,
      steps,
      progress,
    });
  }

  for (const receipt of candidateConversationReceipts) {
    const sourceRef = toSourceRef(receipt);

    if (receipt.body.type === "problem.set") {
      if (isObjectiveHandoffRunId(receipt.body.runId)) continue;
      const text = displayProblemText(receipt.body.problem);
      if (!text) continue;
      const key = `${receipt.body.runId}:user:${normalizeForGrouping(text)}`;
      const existing = messages.get(key);
      if (existing) {
        messages.set(key, {
          ...existing,
          ts: Math.min(existing.ts, receipt.ts),
          orderKey: Math.min(existing.orderKey, receipt.globalSeq ?? receipt.ts),
          refs: mergeSourceRefs(existing.refs, sourceRef),
        });
      } else {
        messages.set(key, {
          role: "user",
          text,
          runId: receipt.body.runId,
          ts: receipt.ts,
          refs: [sourceRef],
          orderKey: receipt.globalSeq ?? receipt.ts,
        });
      }
      continue;
    }

    const finalizedText = receipt.body.type === "response.finalized"
      ? receipt.body.content
      : undefined;
    const objectiveHandoffText = receipt.body.type === "objective.handoff"
      ? receipt.body.renderedBody ?? receipt.body.output ?? receipt.body.summary
      : undefined;
    const text = (finalizedText ?? objectiveHandoffText ?? "").trim();
    if (!text) continue;
    if (isNonAnswerFinalText(text)) continue;
    const eventRunId = asString((receipt.body as { readonly runId?: unknown }).runId);
    if (!eventRunId) continue;
    if (receipt.body.type === "objective.handoff" && finalizedRunIds.has(eventRunId)) continue;
    const key = `${eventRunId}:assistant:${normalizeForGrouping(text)}`;
    const existing = messages.get(key);
    if (existing) {
      messages.set(key, {
        ...existing,
        ts: Math.min(existing.ts, receipt.ts),
        orderKey: Math.min(existing.orderKey, receipt.globalSeq ?? receipt.ts),
        refs: mergeSourceRefs(existing.refs, sourceRef),
      });
    } else {
      messages.set(key, {
        role: "assistant",
        text,
        runId: eventRunId,
        ts: receipt.ts,
        refs: [sourceRef],
        orderKey: receipt.globalSeq ?? receipt.ts,
      });
    }
  }

  const conversation = [...messages.values()]
    .sort((left, right) =>
      left.orderKey - right.orderKey
      || left.ts - right.ts
      || left.runId.localeCompare(right.runId)
      || left.role.localeCompare(right.role));
  const receiptRefs = ordered
    .map(toSourceRef)
    .reduce<ReadonlyArray<FactoryChatContextSourceRef>>(
      (acc, ref) => mergeSourceRefs(acc, ref),
      [],
    );
  const projectedRuns = [...runs.values()]
    .map((run): AppChatContextRun => {
      const projectionUpdatedAt = input.updatedAt ?? Date.now();
      const displayStatus = resolveDisplayStatus({
        status: run.status,
        terminal: run.terminal,
        updatedAt: run.updatedAt,
        projectionUpdatedAt,
        hasFinalResponse: finalizedRunIds.has(run.runId),
      });
      const currentStep = run.steps.at(-1);
      return {
        runId: run.runId,
        status: run.status,
        displayStatus,
        firstTs: run.firstTs,
        updatedAt: run.updatedAt,
        terminal: run.terminal,
        currentStep,
        steps: run.steps,
        progress: run.progress,
      };
    })
    .sort((left, right) =>
      left.firstTs - right.firstTs || left.runId.localeCompare(right.runId));
  const latestBindingReceipt = [...ordered].reverse().find((receipt) => receipt.body.type === "thread.bound");
  const latestRunId = [...projectedRuns]
    .sort((left, right) => left.updatedAt - right.updatedAt || left.runId.localeCompare(right.runId))
    .at(-1)?.runId;

  return {
    version: 2,
    chatId: parsed.chatId,
    profileId: APP_CHAT_PROFILE_ID,
    updatedAt: input.updatedAt ?? Date.now(),
    conversation: conversation.map((message) => ({
      role: message.role,
      text: message.text,
      runId: message.runId,
      ts: message.ts,
      refs: message.refs,
    })),
    runs: projectedRuns,
    bindings: {
      chatId: parsed.chatId,
      profileId: APP_CHAT_PROFILE_ID,
      objectiveId: latestBindingReceipt
        ? objectiveIdFromAppChatEvent(latestBindingReceipt.body)
        : undefined,
      latestRunId,
    },
    source: {
      sessionStream: input.sessionStream,
      runStreams: [...new Set(
        ordered
          .map((receipt) => receipt.stream)
          .filter((stream) => stream !== input.sessionStream),
      )],
      lastGlobalSeq: Math.max(0, ...ordered.map((receipt) => receipt.globalSeq ?? 0)),
      receiptRefs,
      repoKey: parsed.repoKey,
    },
  };
};
