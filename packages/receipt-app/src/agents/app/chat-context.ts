import type { AgentEvent } from "../../modules/agent";
import type { FactoryChatContextSourceRef } from "../factory/chat-context";

export type AppChatContextMessage = {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly runId: string;
  readonly ts: number;
  readonly refs: ReadonlyArray<FactoryChatContextSourceRef>;
};

export type AppChatContextRun = {
  readonly runId: string;
  readonly status?: "running" | "failed" | "completed";
  readonly firstTs: number;
  readonly updatedAt: number;
  readonly terminal: boolean;
};

export type AppChatContextProjection = {
  readonly version: 1;
  readonly chatId: string;
  readonly profileId: "app-chat";
  readonly updatedAt: number;
  readonly conversation: ReadonlyArray<AppChatContextMessage>;
  readonly runs: ReadonlyArray<AppChatContextRun>;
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

const isTerminalRunStatus = (status: AppChatContextRun["status"] | undefined): boolean =>
  status === "failed" || status === "completed";

const USER_REQUEST_MARKER = "\nUser request:\n";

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

const toSourceRef = (receipt: AppChatContextReceiptLike): FactoryChatContextSourceRef => ({
  stream: receipt.stream,
  eventType: receipt.eventType ?? receipt.body.type,
  ts: receipt.ts,
  receiptHash: receipt.hash,
  receiptId: receipt.id,
  globalSeq: receipt.globalSeq,
});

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
  }>();

  for (const receipt of ordered) {
    const runId = asString((receipt.body as { readonly runId?: unknown }).runId);
    if (!runId) continue;
    const nextStatus = receipt.body.type === "run.status" ? receipt.body.status : undefined;
    const currentRun = runs.get(runId);
    const status = currentRun?.terminal === true && !isTerminalRunStatus(nextStatus)
      ? currentRun.status
      : nextStatus ?? currentRun?.status;
    runs.set(runId, {
      runId,
      status,
      firstTs: currentRun ? Math.min(currentRun.firstTs, receipt.ts) : receipt.ts,
      updatedAt: Math.max(currentRun?.updatedAt ?? receipt.ts, receipt.ts),
      terminal: isTerminalRunStatus(status) || currentRun?.terminal === true,
    });
  }

  for (const receipt of candidateConversationReceipts) {
    const sourceRef = toSourceRef(receipt);

    if (receipt.body.type === "problem.set") {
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

    if (receipt.body.type !== "response.finalized") continue;
    const text = receipt.body.content.trim();
    if (!text) continue;
    if (isContinuationFinalText(text)) continue;
    const key = `${receipt.body.runId}:assistant:${normalizeForGrouping(text)}`;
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
        runId: receipt.body.runId,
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

  return {
    version: 1,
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
    runs: [...runs.values()].sort((left, right) =>
      left.firstTs - right.firstTs || left.runId.localeCompare(right.runId)),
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
