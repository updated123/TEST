import type { CodexProgressUpdate, CodexRunControl } from "../../adapters/codex-executor";

export type FactoryLiveProgressPhase =
  | "computer_workspace"
  | "agent_running"
  | "collecting_artifacts"
  | "reconciling_patch"
  | "complete";

export type FactoryLiveProgressUpdate = CodexProgressUpdate & {
  readonly phase: FactoryLiveProgressPhase;
  readonly eventType: string;
};

type ActivityHeartbeat = {
  readonly heartbeat?: (metadata?: Record<string, unknown>) => Promise<unknown>;
};

type FactoryLiveProgressControl = CodexRunControl & {
  readonly activityController?: ActivityHeartbeat;
};

const MAX_SUMMARY_CHARS = 180;
const MAX_DETAIL_CHARS = 240;
const EVENT_SUMMARIES: Readonly<Record<string, string>> = {
  "computer.lease.acquire": "Connecting to the computer.",
  "computer.workspace.ensure": "Preparing persistent computer workspace.",
  "computer.workspace.ready": "Persistent computer workspace is ready.",
  "computer.codex.start": "Codex is running inside the computer.",
  "computer.codex.running": "Codex is running inside the computer.",
  "computer.artifacts.collect": "Collecting task artifacts.",
  "computer.patch.collect": "Applying remote changes locally.",
  "computer.complete": "Computer execution finished.",
};

const normalizeInline = (value: string | undefined): string | undefined =>
  value?.replace(/\s+/g, " ").trim() || undefined;

const truncate = (value: string | undefined, max: number): string | undefined => {
  const normalized = normalizeInline(value);
  if (!normalized) return undefined;
  return normalized.length <= max ? normalized : `${normalized.slice(0, Math.max(0, max - 3)).trimEnd()}...`;
};

export const isRawProgressPayload = (value: string | undefined): boolean => {
  const text = normalizeInline(value);
  if (!text) return false;
  return text.startsWith("{\"type\":")
    || text.includes("\"type\":\"item.")
    || text.includes("\"completion\":")
    || text.startsWith("[{")
    || text.startsWith("{");
};

export const fallbackSummaryForLiveProgressPhase = (phase: FactoryLiveProgressPhase): string => {
  switch (phase) {
    case "computer_workspace":
      return "Preparing persistent computer workspace.";
    case "agent_running":
      return "Codex is running inside the computer.";
    case "collecting_artifacts":
      return "Collecting task artifacts.";
    case "reconciling_patch":
      return "Applying remote changes locally.";
    case "complete":
      return "Computer execution finished.";
  }
};

export const fallbackSummaryForLiveProgressEvent = (
  eventType: unknown,
  phase: FactoryLiveProgressPhase,
): string =>
  typeof eventType === "string" && EVENT_SUMMARIES[eventType]
    ? EVENT_SUMMARIES[eventType]
    : fallbackSummaryForLiveProgressPhase(phase);

export const normalizeFactoryLiveProgressPhase = (
  value: unknown,
): FactoryLiveProgressPhase | undefined => {
  switch (value) {
    case "computer_workspace":
    case "agent_running":
    case "collecting_artifacts":
    case "reconciling_patch":
    case "complete":
      return value;
    default:
      return undefined;
  }
};

export const summarizeFactoryLiveProgressPayload = (
  value: {
    readonly summary?: string;
    readonly phase?: unknown;
    readonly eventType?: unknown;
  },
): string | undefined => {
  const phase = normalizeFactoryLiveProgressPhase(value.phase);
  if (isRawProgressPayload(value.summary)) {
    return phase ? fallbackSummaryForLiveProgressEvent(value.eventType, phase) : undefined;
  }
  return truncate(value.summary, MAX_SUMMARY_CHARS)
    ?? (phase ? fallbackSummaryForLiveProgressEvent(value.eventType, phase) : undefined);
};

export const normalizeFactoryLiveProgressUpdate = (
  update: Omit<FactoryLiveProgressUpdate, "status" | "progressAt" | "summary"> & {
    readonly status?: "running";
    readonly progressAt?: number;
    readonly summary?: string;
  },
): FactoryLiveProgressUpdate => {
  const fallbackSummary = fallbackSummaryForLiveProgressEvent(update.eventType, update.phase);
  return {
    ...update,
    status: "running",
    summary: summarizeFactoryLiveProgressPayload(update) ?? fallbackSummary,
    ...(update.detail ? { detail: truncate(update.detail, MAX_DETAIL_CHARS) } : {}),
    progressAt: update.progressAt ?? Date.now(),
  };
};

export const emitFactoryJobProgress = async (
  control: FactoryLiveProgressControl | undefined,
  update: Parameters<typeof normalizeFactoryLiveProgressUpdate>[0],
): Promise<FactoryLiveProgressUpdate> => {
  const normalized = normalizeFactoryLiveProgressUpdate(update);
  await control?.activityController?.heartbeat?.({
    phase: normalized.phase,
    eventType: normalized.eventType,
    summary: normalized.summary,
    progressAt: normalized.progressAt,
    ...(normalized.detail ? { detail: normalized.detail } : {}),
    ...(typeof normalized.commandCount === "number" ? { commandCount: normalized.commandCount } : {}),
    ...(typeof normalized.tokensUsed === "number" ? { tokensUsed: normalized.tokensUsed } : {}),
    ...(normalized.workspaceId ? { workspaceId: normalized.workspaceId } : {}),
    ...(normalized.candidateId ? { candidateId: normalized.candidateId } : {}),
  }).catch(() => undefined);
  await Promise.resolve(control?.onProgress?.(normalized)).catch(() => undefined);
  return normalized;
};

export const factoryProgressFromCodexUpdate = (
  update: CodexProgressUpdate,
  input?: {
    readonly workspaceId?: string;
    readonly candidateId?: string;
    readonly commandCount?: number;
  },
): FactoryLiveProgressUpdate =>
  normalizeFactoryLiveProgressUpdate({
    ...update,
    phase: "agent_running",
    eventType: update.eventType ?? "computer.codex.running",
    summary: update.summary ?? update.lastMessage,
    workspaceId: input?.workspaceId,
    candidateId: input?.candidateId,
    commandCount: input?.commandCount ?? update.commandCount,
  });
