import {
  isAppChatSessionStream,
  parseAppChatSessionStream,
  type AppChatContextProjection,
} from "../agents/app/chat-context";
import {
  readChatContextProjection,
  syncChatContextProjectionStream,
  syncChangedChatContextProjections,
} from "../db/projectors";
import { getReceiptDb, listStreamsByPrefix } from "../db/client";

type PostgresSqlInstance = {
  readonly close: () => Promise<void>;
  <Row extends readonly unknown[] | unknown[] = unknown[]>(strings: TemplateStringsArray, ...values: readonly unknown[]): Promise<Row>;
};

type PostgresSqlConstructor = new (connectionString: string) => PostgresSqlInstance;

type ThreadMirrorRow = {
  readonly userId?: string;
  readonly ownerOrgId?: string;
  readonly title?: string;
  readonly visibility?: string;
  readonly pinned?: boolean;
  readonly model?: string;
  readonly reasoningEffort?: string;
  readonly responseStyle?: string;
  readonly activeChildByParent?: unknown;
  readonly branchVersion?: number;
  readonly shareId?: string;
  readonly shareStatus?: string;
  readonly sharedAt?: number;
  readonly allowAttachments?: boolean;
  readonly userSetTitle?: boolean;
  readonly modeId?: string;
  readonly disabledToolKeys?: unknown;
  readonly contextWindowMode?: string;
};

let mirrorDbPromise: Promise<PostgresSqlInstance | undefined> | undefined;

const PostgresSql = (Bun as typeof Bun & { readonly SQL?: PostgresSqlConstructor }).SQL;

const resolveMirrorDatabaseUrl = (): string | undefined => {
  const candidates = [
    process.env.RECEIPT_POSTGRES_MIRROR_URL,
    process.env.ZERO_UPSTREAM_DB,
    process.env.DATABASE_URL,
  ];

  for (const candidate of candidates) {
    const normalized = candidate?.trim();
    if (normalized) return normalized;
  }

  return undefined;
};

const getMirrorDb = async (): Promise<PostgresSqlInstance | undefined> => {
  if (mirrorDbPromise) return mirrorDbPromise;

  mirrorDbPromise = (async () => {
    const connectionString = resolveMirrorDatabaseUrl();
    if (!connectionString || !PostgresSql) return undefined;

    const db = new PostgresSql(connectionString);
    try {
      await db`select 1`;
      return db;
    } catch (error) {
      console.error("[receipt] failed to connect postgres chat-context mirror", error);
      await db.close().catch(() => undefined);
      return undefined;
    }
  })();

  return mirrorDbPromise;
};

const asAppChatProjection = (
  value: unknown,
): AppChatContextProjection | undefined => {
  if (!value || typeof value !== "object") return undefined;
  if (!("profileId" in value) || value.profileId !== "app-chat") return undefined;
  if (!("chatId" in value) || typeof value.chatId !== "string") return undefined;
  if (!("updatedAt" in value) || typeof value.updatedAt !== "number") return undefined;
  if (!("source" in value) || typeof value.source !== "object" || !value.source) return undefined;
  return value as AppChatContextProjection;
};

const normalizeGenerationStatus = (
  projection: AppChatContextProjection,
): "pending" | "generation" | "completed" | "failed" => {
  const latestRun = projection.runs.at(-1);
  if (!latestRun?.status) return projection.runs.length > 0 ? "generation" : "pending";
  if (latestRun.status === "failed") return "failed";
  if (latestRun.status === "completed") return "completed";
  return "generation";
};

/**
 * Compatibility thread rows still own the user/org scoping metadata used by
 * Zero. The canonical Receipt projection is mirrored beside them with the
 * `app-chat` profile so the UI can subscribe to real runtime state without
 * losing those access-control columns.
 */
const loadThreadMirrorRow = async (
  db: PostgresSqlInstance,
  chatId: string,
): Promise<ThreadMirrorRow | undefined> => {
  const rows = await db<ThreadMirrorRow[]>`
    select
      user_id as "userId",
      owner_org_id as "ownerOrgId",
      title,
      visibility,
      pinned,
      model,
      reasoning_effort as "reasoningEffort",
      response_style as "responseStyle",
      active_child_by_parent as "activeChildByParent",
      branch_version as "branchVersion",
      share_id as "shareId",
      share_status as "shareStatus",
      shared_at as "sharedAt",
      allow_attachments as "allowAttachments",
      user_set_title as "userSetTitle",
      mode_id as "modeId",
      disabled_tool_keys as "disabledToolKeys",
      context_window_mode as "contextWindowMode"
    from receipt_chat_context_projection
    where chat_id = ${chatId}
      and stream = ${`compat/chat/${chatId}`}
    limit 1
  `;
  return rows[0];
};

const upsertProjection = async (input: {
  readonly db: PostgresSqlInstance;
  readonly stream: string;
  readonly chatId: string;
  readonly projection: AppChatContextProjection;
  readonly threadMirror?: ThreadMirrorRow;
}): Promise<void> => {
  const latestRunId = input.projection.bindings.latestRunId ?? input.projection.runs.at(-1)?.runId ?? null;
  const generationStatus = normalizeGenerationStatus(input.projection);
  const threadMirror = input.threadMirror;

  await input.db`
    insert into receipt_chat_context_projection (
      stream,
      chat_id,
      profile_id,
      user_id,
      owner_org_id,
      title,
      updated_at,
      bound_objective_id,
      latest_run_id,
      last_global_seq,
      context_json,
      generation_status,
      visibility,
      pinned,
      model,
      reasoning_effort,
      response_style,
      active_child_by_parent,
      branch_version,
      share_id,
      share_status,
      shared_at,
      allow_attachments,
      user_set_title,
      mode_id,
      disabled_tool_keys,
      context_window_mode
    ) values (
      ${input.stream},
      ${input.chatId},
      ${input.projection.profileId},
      ${threadMirror?.userId ?? null},
      ${threadMirror?.ownerOrgId ?? null},
      ${threadMirror?.title ?? null},
      ${input.projection.updatedAt},
      ${input.projection.bindings.objectiveId ?? null},
      ${latestRunId},
      ${input.projection.source.lastGlobalSeq},
      ${input.projection},
      ${generationStatus},
      ${threadMirror?.visibility ?? "visible"},
      ${threadMirror?.pinned ?? false},
      ${threadMirror?.model ?? null},
      ${threadMirror?.reasoningEffort ?? null},
      ${threadMirror?.responseStyle ?? null},
      ${threadMirror?.activeChildByParent ?? {}},
      ${threadMirror?.branchVersion ?? 1},
      ${threadMirror?.shareId ?? null},
      ${threadMirror?.shareStatus ?? null},
      ${threadMirror?.sharedAt ?? null},
      ${threadMirror?.allowAttachments ?? null},
      ${threadMirror?.userSetTitle ?? null},
      ${threadMirror?.modeId ?? null},
      ${threadMirror?.disabledToolKeys ?? []},
      ${threadMirror?.contextWindowMode ?? "standard"}
    )
    on conflict (stream) do update
    set
      chat_id = excluded.chat_id,
      profile_id = excluded.profile_id,
      user_id = excluded.user_id,
      owner_org_id = excluded.owner_org_id,
      title = excluded.title,
      updated_at = excluded.updated_at,
      bound_objective_id = excluded.bound_objective_id,
      latest_run_id = excluded.latest_run_id,
      last_global_seq = excluded.last_global_seq,
      context_json = excluded.context_json,
      generation_status = excluded.generation_status,
      visibility = excluded.visibility,
      pinned = excluded.pinned,
      model = excluded.model,
      reasoning_effort = excluded.reasoning_effort,
      response_style = excluded.response_style,
      active_child_by_parent = excluded.active_child_by_parent,
      branch_version = excluded.branch_version,
      share_id = excluded.share_id,
      share_status = excluded.share_status,
      shared_at = excluded.shared_at,
      allow_attachments = excluded.allow_attachments,
      user_set_title = excluded.user_set_title,
      mode_id = excluded.mode_id,
      disabled_tool_keys = excluded.disabled_tool_keys,
      context_window_mode = excluded.context_window_mode
  `;
};

export const syncAppChatContextMirrorToPostgres = async (
  dataDir: string,
): Promise<void> => {
  const db = await getMirrorDb();
  if (!db) return;

  const changedStreams = await syncChangedChatContextProjections(dataDir);
  const appChatStreams = (
    changedStreams.length > 0
      ? changedStreams
      : listStreamsByPrefix(getReceiptDb(dataDir), "apps/start/")
  ).filter((stream) => isAppChatSessionStream(stream));
  if (appChatStreams.length === 0) return;

  for (const stream of appChatStreams) {
    const parsed = parseAppChatSessionStream(stream);
    if (!parsed) continue;

    await syncChatContextProjectionStream(dataDir, stream);
    const projection = asAppChatProjection(readChatContextProjection(dataDir, stream));
    if (!projection) continue;

    const threadMirror = await loadThreadMirrorRow(db, parsed.chatId);
    await upsertProjection({
      db,
      stream,
      chatId: parsed.chatId,
      projection,
      threadMirror,
    });
  }
};
