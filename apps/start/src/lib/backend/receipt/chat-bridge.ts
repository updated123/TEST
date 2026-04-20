import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '../../../../../../')
const APP_CHAT_PROFILE_ID = 'app-chat'
const RECEIPT_AGENT_ID = 'apps/start-chat'
const RECEIPT_WORKFLOW_ID = 'apps-start-chat-v1'
const RECEIPT_WORKFLOW_VERSION = '1.0.0'
const DEFAULT_RECEIPT_DATA_DIR = path.join(REPO_ROOT, '.receipt', 'data')
const RECEIPT_REPO_KEY =
  process.env.RECEIPT_REPO_KEY?.trim()
  || createHash('sha256')
    .update(path.resolve(REPO_ROOT).replace(/\\/g, '/'), 'utf-8')
    .digest('hex')
    .slice(0, 12)
type ReceiptBridgeEvent = {
  readonly type: string
  readonly [key: string]: unknown
}
type ReceiptComposition = {
  readonly agentRuntime: {
    readonly execute: (
      stream: string,
      command: unknown,
    ) => Promise<unknown>
  }
}
type ReceiptBridgeDeps = {
  readonly createServerComposition: (dataDir: string) => ReceiptComposition
  readonly syncChatContextProjectionStream: (
    dataDir: string,
    sessionStream: string,
  ) => Promise<unknown>
}

let receiptBridgeDepsPromise: Promise<ReceiptBridgeDeps> | undefined
const compositionByDataDir = new Map<string, ReceiptComposition>()

const loadReceiptBridgeDeps = (): Promise<ReceiptBridgeDeps> => {
  if (receiptBridgeDepsPromise) return receiptBridgeDepsPromise

  const promise = Promise.all([
    import('../../../../../../packages/receipt-app/src/server/composition.ts'),
    import('../../../../../../packages/receipt-app/src/db/projectors.ts'),
  ]).then(([compositionModule, projectorModule]) => ({
    createServerComposition: compositionModule.createServerComposition,
    syncChatContextProjectionStream: projectorModule.syncChatContextProjectionStream,
  }) as ReceiptBridgeDeps)
  receiptBridgeDepsPromise = promise
  return promise
}

const resolveReceiptComposition = async (dataDir: string): Promise<ReceiptComposition> => {
  const cached = compositionByDataDir.get(dataDir)
  if (cached) return cached

  const { createServerComposition } = await loadReceiptBridgeDeps()
  const created = createServerComposition(dataDir)
  compositionByDataDir.set(dataDir, created)
  return created
}

const emitReceiptEventId = (): string => crypto.randomUUID()

/**
 * Local app-chat receipts live alongside the shared Receipt runtime data so the
 * app can materialize transcript projections without depending on the factory
 * server process.
 */
export const resolveReceiptDataDir = (): string =>
  process.env.RECEIPT_DATA_DIR?.trim()
  || process.env.DATA_DIR?.trim()
  || DEFAULT_RECEIPT_DATA_DIR

/**
 * App chat uses a dedicated profile id so projections can distinguish UI chat
 * turns from factory-agent sessions while still reusing the same receipt schema.
 */
export const appChatSessionStream = (threadId: string): string =>
  `apps/start/${RECEIPT_REPO_KEY}/${APP_CHAT_PROFILE_ID}/sessions/${encodeURIComponent(threadId)}`

const appChatRunStream = (threadId: string, runId: string): string =>
  `${appChatSessionStream(threadId)}/runs/${encodeURIComponent(runId)}`

const appendChatEvents = async (input: {
  readonly dataDir?: string
  readonly threadId: string
  readonly runId: string
  readonly events: readonly ReceiptBridgeEvent[]
}): Promise<void> => {
  const dataDir = input.dataDir ?? resolveReceiptDataDir()
  const { agentRuntime } = await resolveReceiptComposition(dataDir)
  const { syncChatContextProjectionStream } = await loadReceiptBridgeDeps()
  const sessionStream = appChatSessionStream(input.threadId)
  const runStream = appChatRunStream(input.threadId, input.runId)

  for (const event of input.events) {
    await agentRuntime.execute(runStream, {
      type: 'emit',
      eventId: emitReceiptEventId(),
      event,
    })
    await agentRuntime.execute(sessionStream, {
      type: 'emit',
      eventId: emitReceiptEventId(),
      event,
    })
  }

  await syncChatContextProjectionStream(dataDir, sessionStream)
}

export const recordChatTurnStarted = async (input: {
  readonly dataDir?: string
  readonly threadId: string
  readonly runId: string
  readonly userId: string
  readonly organizationId?: string
  readonly modelId: string
  readonly trigger: 'submit-message' | 'regenerate-message' | 'edit-message'
  readonly route: string
  readonly userText?: string
}): Promise<void> => {
  const events: ReceiptBridgeEvent[] = []
  const trimmedUserText = input.userText?.trim()

  if (trimmedUserText) {
    events.push({
      type: 'problem.set',
      runId: input.runId,
      agentId: RECEIPT_AGENT_ID,
      problem: trimmedUserText,
    })
  }

  events.push(
    {
      type: 'run.configured',
      runId: input.runId,
      agentId: RECEIPT_AGENT_ID,
      workflow: {
        id: RECEIPT_WORKFLOW_ID,
        version: RECEIPT_WORKFLOW_VERSION,
      },
      config: {
        maxIterations: 1,
        maxToolOutputChars: 0,
        memoryScope: 'app-chat',
        workspace: 'apps/start',
        extra: {
          route: input.route,
          trigger: input.trigger,
          threadId: input.threadId,
          userId: input.userId,
          organizationId: input.organizationId,
        },
      },
      model: input.modelId,
    },
    {
      type: 'run.status',
      runId: input.runId,
      agentId: RECEIPT_AGENT_ID,
      status: 'running',
      note: 'chat turn started from /api/chat',
    },
  )

  await appendChatEvents({
    dataDir: input.dataDir,
    threadId: input.threadId,
    runId: input.runId,
    events,
  })
}

export const recordChatTurnCompleted = async (input: {
  readonly dataDir?: string
  readonly threadId: string
  readonly runId: string
  readonly assistantText: string
}): Promise<void> =>
  appendChatEvents({
    dataDir: input.dataDir,
    threadId: input.threadId,
    runId: input.runId,
    events: [
      {
        type: 'response.finalized',
        runId: input.runId,
        agentId: RECEIPT_AGENT_ID,
        content: input.assistantText,
      },
      {
        type: 'run.status',
        runId: input.runId,
        agentId: RECEIPT_AGENT_ID,
        status: 'completed',
        note: 'chat turn completed from /api/chat',
      },
    ],
  })

export const recordChatTurnFailed = async (input: {
  readonly dataDir?: string
  readonly threadId: string
  readonly runId: string
  readonly errorMessage?: string
}): Promise<void> =>
  appendChatEvents({
    dataDir: input.dataDir,
    threadId: input.threadId,
    runId: input.runId,
    events: [
      {
        type: 'run.status',
        runId: input.runId,
        agentId: RECEIPT_AGENT_ID,
        status: 'failed',
        note: input.errorMessage?.trim() || 'chat turn failed in /api/chat',
      },
    ],
  })
