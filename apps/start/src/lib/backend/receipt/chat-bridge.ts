import {
  resolveReceiptRepoKey,
  resolveReceiptTenantDataDir,
} from './tenant-runtime'

export {
  resolveReceiptDataDir,
  resolveReceiptRepoRoot,
  resolveReceiptTenantContext,
  resolveReceiptTenantDataDir,
} from './tenant-runtime'

const APP_CHAT_PROFILE_ID = 'app-chat'
const RECEIPT_AGENT_ID = 'apps/start-chat'
const RECEIPT_WORKFLOW_ID = 'apps-start-chat-v1'
const RECEIPT_WORKFLOW_VERSION = '1.0.0'
const RECEIPT_REPO_KEY = resolveReceiptRepoKey()
type ReceiptBridgeEvent = {
  readonly type: string
  readonly [key: string]: unknown
}
type ReceiptComposition = {
  readonly agentRuntime: {
    readonly chain: (
      stream: string,
    ) => Promise<ReadonlyArray<{ readonly body: ReceiptBridgeEvent }>>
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

const receiptEventKey = (event: ReceiptBridgeEvent): string => JSON.stringify(event)

const readExistingEventKeys = async (
  agentRuntime: ReceiptComposition['agentRuntime'],
  stream: string,
  runId: string,
): Promise<Set<string>> => {
  const receipts = await agentRuntime.chain(stream).catch(() => [])
  return new Set(receipts
    .map((receipt) => receipt.body)
    .filter((event) => event.runId === runId)
    .map(receiptEventKey))
}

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
  readonly organizationId?: string | null
  readonly threadId: string
  readonly runId: string
  readonly events: readonly ReceiptBridgeEvent[]
}): Promise<void> => {
  const dataDir = input.dataDir
    ?? (await resolveReceiptTenantDataDir({
      organizationId: input.organizationId,
    }))
  const { agentRuntime } = await resolveReceiptComposition(dataDir)
  const { syncChatContextProjectionStream } = await loadReceiptBridgeDeps()
  const sessionStream = appChatSessionStream(input.threadId)
  const runStream = appChatRunStream(input.threadId, input.runId)
  const [runKeys, sessionKeys] = await Promise.all([
    readExistingEventKeys(agentRuntime, runStream, input.runId),
    readExistingEventKeys(agentRuntime, sessionStream, input.runId),
  ])

  for (const event of input.events) {
    const key = receiptEventKey(event)
    if (!runKeys.has(key)) {
      runKeys.add(key)
      await agentRuntime.execute(runStream, {
        type: 'emit',
        eventId: emitReceiptEventId(),
        event,
      })
    }
    if (!sessionKeys.has(key)) {
      sessionKeys.add(key)
      await agentRuntime.execute(sessionStream, {
        type: 'emit',
        eventId: emitReceiptEventId(),
        event,
      })
    }
  }

  await syncChatContextProjectionStream(dataDir, sessionStream)
}

export const recordChatTurnStarted = async (input: {
  readonly dataDir?: string
  readonly threadId: string
  readonly objectiveId?: string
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

  if (input.objectiveId?.trim()) {
    events.push({
      type: 'thread.bound',
      runId: input.runId,
      agentId: RECEIPT_AGENT_ID,
      objectiveId: input.objectiveId.trim(),
      chatId: input.threadId,
      reason: 'app_followup_context',
    })
  }

  await appendChatEvents({
    dataDir: input.dataDir,
    organizationId: input.organizationId,
    threadId: input.threadId,
    runId: input.runId,
    events,
  })
}

export const recordChatTurnCompleted = async (input: {
  readonly dataDir?: string
  readonly organizationId?: string | null
  readonly threadId: string
  readonly runId: string
  readonly assistantText: string
}): Promise<void> =>
  appendChatEvents({
    dataDir: input.dataDir,
    organizationId: input.organizationId,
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

export const recordChatTurnProgress = async (input: {
  readonly dataDir?: string
  readonly organizationId?: string | null
  readonly threadId: string
  readonly runId: string
  readonly summary: string
}): Promise<void> => {
  const summary = input.summary.trim()
  if (!summary) return

  await appendChatEvents({
    dataDir: input.dataDir,
    organizationId: input.organizationId,
    threadId: input.threadId,
    runId: input.runId,
    events: [
      {
        type: 'run.status',
        runId: input.runId,
        agentId: RECEIPT_AGENT_ID,
        status: 'running',
        note: summary,
      },
    ],
  })
}

export const recordChatTurnFailed = async (input: {
  readonly dataDir?: string
  readonly organizationId?: string | null
  readonly threadId: string
  readonly runId: string
  readonly errorMessage?: string
}): Promise<void> =>
  appendChatEvents({
    dataDir: input.dataDir,
    organizationId: input.organizationId,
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
