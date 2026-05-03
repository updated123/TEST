import { getRequestHeaders } from '@tanstack/react-start/server'
import { PgClient } from '@effect/sql-pg'
import { Effect } from 'effect'
import { getSessionFromHeaders } from '@/lib/backend/auth/services/server-session.service'
import { runUpstreamPostgresEffect } from '@/lib/backend/server-effect/runtime/upstream-postgres-runtime'
import {
  appChatSessionStream,
  buildReceiptTimeline,
  countReceiptsInStream,
  getReceiptDb,
  listReceiptStreams,
  readReceiptsByStream,
  readSessionHistory,
  resolveReceiptTenantDataDir,
  syncChangedChatContextProjections,
} from '@/lib/backend/receipt'
import type {
  ChatReceiptViewerData,
  ChatReceiptViewerInput,
  ChatReceiptViewerRecord,
} from './chat-receipts.functions'

type ChatContextProjectionRow = {
  readonly stream: string
  readonly latestRunId?: string
  readonly boundObjectiveId?: string
  readonly contextJson: string
  readonly updatedAt: number
}

type ParsedAppChatContext = {
  readonly runs?: ReadonlyArray<{
    readonly runId: string
    readonly status?: string
    readonly displayStatus?: string
  }>
  readonly source?: {
    readonly sessionStream?: string
    readonly runStreams?: readonly string[]
  }
}

type AuthorizedThreadRow = {
  readonly ownerOrgId: string | null
}

function trimText(value: string, maxLength = 220): string {
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxLength) {
    return normalized
  }

  return `${normalized.slice(0, maxLength - 3).trimEnd()}...`
}

function summarizeReceiptBody(
  eventType: string,
  body: Record<string, unknown>,
): string {
  const directTextFields = [
    'note',
    'summary',
    'problem',
    'content',
    'text',
    'message',
    'status',
    'reason',
    'query',
    'title',
  ]

  for (const field of directTextFields) {
    const value = body[field]
    if (typeof value === 'string' && value.trim()) {
      return trimText(value)
    }
  }

  const workflow = body.workflow
  if (
    eventType === 'run.configured' &&
    workflow &&
    typeof workflow === 'object' &&
    'id' in workflow &&
    typeof workflow.id === 'string'
  ) {
    return `Configured workflow ${workflow.id}.`
  }

  if (eventType === 'thread.bound') {
    const runId = typeof body.runId === 'string' ? body.runId : undefined
    return runId ? `Bound thread to run ${runId}.` : 'Bound the chat thread.'
  }

  if (eventType === 'response.finalized') {
    return 'Final response recorded.'
  }

  return trimText(JSON.stringify(body))
}

function normalizeCategory(stream: string): string {
  return stream.split('/')[0] || 'stream'
}

function buildReceiptRecord(input: {
  stream: string
  row: {
    globalSeq: number
    streamSeq: number
    ts: number
    hash: string
    eventType: string
    bodyJson: string
  }
}): ChatReceiptViewerRecord {
  let parsedBody: Record<string, unknown> = {}

  try {
    const decoded = JSON.parse(input.row.bodyJson)
    if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) {
      parsedBody = decoded as Record<string, unknown>
    }
  } catch {
    parsedBody = {}
  }

  const envelope = {
    stream: input.stream,
    seq: input.row.streamSeq,
    globalSeq: input.row.globalSeq,
    ts: input.row.ts,
    hash: input.row.hash,
    body: parsedBody,
  }

  return {
    hash: input.row.hash,
    type: input.row.eventType || 'receipt',
    summary: summarizeReceiptBody(input.row.eventType, parsedBody),
    ts: input.row.ts,
    globalSeq: input.row.globalSeq,
    streamSeq: input.row.streamSeq,
    rawJson: JSON.stringify(envelope, null, 2),
  }
}

function parseContextJson(value: string | undefined): ParsedAppChatContext | null {
  if (!value?.trim()) {
    return null
  }

  try {
    return JSON.parse(value) as ParsedAppChatContext
  } catch {
    return null
  }
}

function deriveThreadTitle(input: {
  readonly threadId: string
  readonly sessionMessages: ReadonlyArray<{
    readonly role: string
    readonly text: string
  }>
}): string {
  const firstUserMessage = input.sessionMessages.find(
    (message) => message.role === 'user' && message.text.trim(),
  )?.text

  if (firstUserMessage) {
    return trimText(firstUserMessage, 80)
  }

  return input.threadId
}

function deriveGenerationStatus(input: {
  readonly latestRunId?: string
  readonly runs?: ReadonlyArray<{
    readonly runId: string
    readonly status?: string
    readonly displayStatus?: string
  }>
}): string {
  if (!input.runs?.length) {
    return 'completed'
  }

  const latestRun = input.latestRunId
    ? input.runs.find((run) => run.runId === input.latestRunId)
    : input.runs[input.runs.length - 1]

  return latestRun?.displayStatus ?? latestRun?.status ?? 'completed'
}

function readChatProjection(input: {
  readonly dataDir: string
  readonly threadId: string
}): ChatContextProjectionRow | null {
  const db = getReceiptDb(input.dataDir)

  return db.read(
    () =>
      db.sqlite.query(`
        select
          stream,
          latest_run_id as latestRunId,
          bound_objective_id as boundObjectiveId,
          context_json as contextJson,
          updated_at as updatedAt
        from chat_context_projection
        where chat_id = ?
          and profile_id = 'app-chat'
        order by updated_at desc
        limit 1
      `).get(input.threadId) as ChatContextProjectionRow | null,
  )
}

function canReadThreadInSession(input: {
  readonly threadOwnerOrgId?: string | null
  readonly activeOrganizationId?: string | null
}): boolean {
  const threadOwnerOrgId = input.threadOwnerOrgId?.trim()
  const activeOrganizationId = input.activeOrganizationId?.trim()

  if (activeOrganizationId) {
    return threadOwnerOrgId === activeOrganizationId
  }

  return !threadOwnerOrgId
}

const readAuthorizedThreadEffect = Effect.fn(
  'ChatReceipts.readAuthorizedThread',
)(
  (input: {
    readonly threadId: string
    readonly userId: string
    readonly activeOrganizationId?: string | null
  }): Effect.Effect<boolean, unknown, PgClient.PgClient> =>
    Effect.gen(function* () {
      const threadId = input.threadId.trim()
      const userId = input.userId.trim()
      if (!threadId || !userId) {
        return false
      }

      const sql = yield* PgClient.PgClient
      const [row] = yield* sql<AuthorizedThreadRow>`
        select owner_org_id as "ownerOrgId"
        from threads
        where thread_id = ${threadId}
          and user_id = ${userId}
        limit 1
      `

      return row
        ? canReadThreadInSession({
            threadOwnerOrgId: row.ownerOrgId,
            activeOrganizationId: input.activeOrganizationId,
          })
        : false
    }),
)

export async function getChatReceiptViewerDataAction(
  input: ChatReceiptViewerInput,
): Promise<ChatReceiptViewerData | null> {
  const session = await getSessionFromHeaders(getRequestHeaders())
  const userId = session?.user.id?.trim()

  if (!session || !userId) {
    return null
  }

  /**
   * Raw Receipt streams live outside the app database, so the viewer must
   * authorize against the app-owned thread row before touching Receipt storage.
   */
  const canReadReceipts = await runUpstreamPostgresEffect(
    readAuthorizedThreadEffect({
      threadId: input.threadId,
      userId,
      activeOrganizationId: session.session.activeOrganizationId,
    }),
  )

  if (!canReadReceipts) {
    return null
  }

  const dataDir = await resolveReceiptTenantDataDir({
    userId,
    organizationId: session.session.activeOrganizationId,
  })
  await syncChangedChatContextProjections(dataDir)

  const projection = readChatProjection({
    dataDir,
    threadId: input.threadId,
  })
  const parsedContext = parseContextJson(projection?.contextJson)
  const sessionStream =
    projection?.stream ||
    parsedContext?.source?.sessionStream?.trim() ||
    appChatSessionStream(input.threadId)

  const sessionMessages = await readSessionHistory({
    dataDir,
    sessionStream,
    limit: 400,
  })

  if (!projection && sessionMessages.length === 0) {
    return null
  }

  const receiptDb = getReceiptDb(dataDir)
  const availableStreams = listReceiptStreams(receiptDb)
  const allowedStreams = new Set<string>([sessionStream])

  for (const runStream of parsedContext?.source?.runStreams ?? []) {
    if (runStream?.trim()) {
      allowedStreams.add(runStream.trim())
    }
  }

  for (const message of sessionMessages) {
    if (message.runId) {
      allowedStreams.add(`${sessionStream}/runs/${encodeURIComponent(message.runId)}`)
    }

    for (const ref of message.receiptRefs) {
      if (ref.stream?.trim()) {
        allowedStreams.add(ref.stream.trim())
      }
    }
  }

  const streams = availableStreams
    .filter((stream) => allowedStreams.has(stream.name))
    .map((stream) => ({
      name: stream.name,
      receiptCount: stream.receiptCount,
      updatedAt: stream.updatedAt,
      category: normalizeCategory(stream.name),
    }))

  const selectedStream = streams.some(
    (stream) => stream.name === input.selectedStream,
  )
    ? input.selectedStream!
    : streams.find((stream) => stream.name === sessionStream)?.name ||
      streams[0]?.name ||
      sessionStream

  const order = input.order ?? 'desc'
  const limit = input.limit ?? 200
  const depth = input.depth ?? 2
  const receiptRows = readReceiptsByStream(receiptDb, selectedStream, {
    order,
    limit,
  })
  const records = receiptRows.map((row) =>
    buildReceiptRecord({
      stream: selectedStream,
      row,
    }),
  )

  return {
    threadId: input.threadId,
    title: deriveThreadTitle({
      threadId: input.threadId,
      sessionMessages,
    }),
    sessionStream,
    selectedStream,
    generationStatus: deriveGenerationStatus({
      latestRunId: projection?.latestRunId,
      runs: parsedContext?.runs,
    }),
    latestRunId: projection?.latestRunId,
    boundObjectiveId: projection?.boundObjectiveId,
    order,
    limit,
    depth,
    totalReceiptCount: countReceiptsInStream(receiptDb, selectedStream),
    streams,
    records,
    timeline: buildReceiptTimeline(
      records.map((record) => ({
        raw: record.rawJson,
        data: JSON.parse(record.rawJson) as Record<string, unknown>,
      })),
      depth,
    ),
  }
}
