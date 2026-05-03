import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  generateText,
} from 'ai'
import type {
  LanguageModelUsage,
  UIMessage,
  UIMessageStreamOnFinishCallback,
} from 'ai'
import { Effect, Layer, ServiceMap } from 'effect'
import { ModelProviderError } from '../domain/errors'
import {
  toReadableErrorCause,
  toReadableErrorMessage,
} from '../domain/error-formatting'
import {
  ModelGatewayService,
  resolveRuntimeModel,
} from './model-gateway.service'
import type { ProviderApiKeyOverride } from './model-gateway.service'
import {
  recordChatTurnCompleted,
  recordChatTurnFailed,
  recordChatTurnProgress,
  recordChatTurnStarted,
  resolveReceiptRepoRoot,
  resolveReceiptTenantDataDir,
} from '@/lib/backend/receipt/chat-bridge'
import {
  normalizeFinalAnswerForChat,
  recordsToMarkdownTable,
} from '@/lib/backend/receipt/chat-formatting'
import {
  factoryChatSessionStream,
} from '../../../../../../../packages/receipt-app/src/services/factory-chat-profiles.ts'
import { sanitizeMessagesForModel } from './model-prompt'

const DEFAULT_RECEIPT_SERVER_URL = 'http://localhost:8787'
const DEFAULT_RECEIPT_FACTORY_PROFILE_ID = 'generalist'
const RECEIPT_FACTORY_CHAT_AUTO_MEMORY_SCOPE = 'factory-chat:auto'
const DEFAULT_JOB_WAIT_TIMEOUT_MS = 30_000
const MAX_JOB_WAIT_TIMEOUT_MS = 120_000
const MAX_RECEIPT_CHAIN_HOPS = 8
const MAX_RECEIPT_CHAIN_DURATION_MS = 30 * 60_000
const FACTORY_OBJECTIVE_PROGRESS_POLL_MS = 3_000
const FACTORY_OBJECTIVE_PROGRESS_HEARTBEAT_MS = 20_000
const AWS_CLI_TIMEOUT_MS = 30_000
const AWS_CLI_MAX_BUFFER = 5 * 1024 * 1024
const DEFAULT_AWS_REGION = 'us-east-1'
const AWS_REGION_PATTERN =
  /\b(?:af|ap|ca|cn|eu|il|me|mx|sa|us)-(?:central|east|north|northeast|northwest|south|southeast|southwest|west)-\d\b/i
const AWS_PROFILE_PATTERN = /(?:--profile\s+|profile\s+)([A-Za-z0-9._-]+)/i
const CODEX_CHILD_COMPLETED_PATTERN =
  /\bcodex child\s+([A-Za-z0-9_-]+)\s+completed\b/i
const MERMAID_REQUEST_PATTERN =
  /\b(?:mermaid|flow\s*chart|flowchart|sequence\s+diagram|state\s+diagram|class\s+diagram|er\s+diagram|entity\s+relationship\s+diagram|journey\s+map|git\s+graph|architecture\s+diagram|timeline\s+diagram|mind\s*map|quadrant\s+chart|diagram|chart|graph|visuali[sz]e|visuali[sz]ation)\b/i
const RECEIPT_INVESTIGATION_PATTERN =
  /\b(?:repo|repository|codebase|workspace|project|source\s+code|file|files|folder|folders|local|machine|environment|env\b|terminal|command|shell|aws\s+cli|kubectl|terraform|inventory|inspect|scan|analy[sz]e|infer|discover|current|live|actual|running|deployed|deployment|account|cloud|cloudwatch|metric|metrics|cpu|memory|latency|alarm|alarms|ecs|eks|elb|alb|nlb|load\s+balancer|autoscal(?:e|ing)|container|service|task|tasks|cluster|vpc|subnet|ec2|s3|rds|lambda)\b/i
const RECEIPT_CONTEXT_MESSAGE_LIMIT = 8
const RECEIPT_CONTEXT_MESSAGE_MAX_CHARS = 2_000
const RECEIPT_CONTEXT_TOTAL_MAX_CHARS = 8_000

const execFileAsync = promisify(execFile)

const resolveReceiptFactoryProfileId = (): string =>
  process.env.RECEIPT_APP_CHAT_PROFILE_ID?.trim()
  || process.env.RECEIPT_FACTORY_CHAT_PROFILE_ID?.trim()
  || DEFAULT_RECEIPT_FACTORY_PROFILE_ID

const resolveReceiptFactoryChatMemoryScope = (): string => {
  // Factory chat owns scope resolution because it can rehydrate the effective
  // objective from the chat chain. Resolving a profile scope in the app would
  // make objective-bound follow-ups read and write the wrong memory layer.
  return RECEIPT_FACTORY_CHAT_AUTO_MEMORY_SCOPE
}

type ReceiptChatResponse = {
  readonly response: Response
  readonly totalUsage: Promise<LanguageModelUsage | undefined>
  readonly providerMetadata: Promise<unknown | undefined>
}

type ReceiptProgressData = {
  readonly text: string
  readonly tone: 'muted' | 'error'
  readonly jobId?: string
  readonly status?: string
  readonly updatedAt: number
}

type ReceiptChatDataParts = {
  readonly 'receipt-progress': ReceiptProgressData
}

type ReceiptChatUIMessage = UIMessage<unknown, ReceiptChatDataParts>

type ReceiptJobResult = {
  readonly objectiveId?: string
  readonly runId?: string
  readonly status?: string
  readonly summary?: string
  readonly message?: string
  readonly note?: string
  readonly failure?: {
    readonly message?: string
  }
  readonly lastMessage?: string
  readonly stdoutTail?: string
  readonly stderrTail?: string
  readonly finalResponse?: string
  readonly followUpJobId?: string
  readonly followUpRunId?: string
}

type ReceiptJob = {
  readonly id: string
  readonly status: string
  readonly payload?: {
    readonly objectiveId?: string
    readonly stream?: string
    readonly runId?: string
  }
  readonly result?: ReceiptJobResult
  readonly lastError?: string
}

type ReceiptFactoryObjectiveProgress = {
  readonly objectiveId?: string
  readonly status?: string
  readonly phase?: string
  readonly eventType?: string
  readonly summary?: string
  readonly detail?: string
  readonly progressAt?: number | string
  readonly active?: boolean
  readonly jobId?: string
  readonly taskId?: string
  readonly candidateId?: string
}

type ReceiptFactoryObjectiveProgressResponse = {
  readonly objectiveProgress?: ReceiptFactoryObjectiveProgress
}

type ReceiptDbLike = {
  readonly read: <T>(work: () => T) => T
  readonly sqlite: {
    readonly query: (sql: string) => {
      readonly all: (...params: readonly unknown[]) => readonly unknown[]
    }
  }
}

type ReceiptProgressDeps = {
  readonly getReceiptDb: (dataDir: string) => ReceiptDbLike
}

type ReceiptProgressRow = {
  readonly globalSeq: number
  readonly stream: string
  readonly streamSeq: number
  readonly ts: number
  readonly eventType: string
  readonly bodyJson: string
}

type AwsRequestOptions = {
  readonly region: string
  readonly profile?: string
}

type AwsS3RequestOptions = {
  readonly profile?: string
}

const isTerminalJobStatus = (status: string | undefined): boolean =>
  status === 'completed' || status === 'failed' || status === 'canceled'

const isContinuationNotice = (value: string | undefined): boolean =>
  /\bcontinu(?:e|ing|ed)\s+automatically\b/i.test(value ?? '')

const isPlainContinuationProgress = (value: string | undefined): boolean =>
  /^\s*(?:receipt\s+)?continu(?:e|ing|ed)\s+automatically\b/i.test(value ?? '')

const isAbortError = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === 'AbortError' || error.message.toLowerCase().includes('aborted'))

let receiptProgressDepsPromise: Promise<ReceiptProgressDeps> | undefined

const loadReceiptProgressDeps = (): Promise<ReceiptProgressDeps> => {
  if (receiptProgressDepsPromise) return receiptProgressDepsPromise
  receiptProgressDepsPromise = import(
    '../../../../../../../packages/receipt-app/src/db/client.ts'
  ).then((mod) => ({
    getReceiptDb: mod.getReceiptDb as ReceiptProgressDeps['getReceiptDb'],
  }))
  return receiptProgressDepsPromise
}

/**
 * In dev the Receipt watcher can restart while the web server is waiting on a
 * job. The job is durable, so transient socket closures should reconnect to the
 * same job instead of surfacing as a failed chat response.
 */
const isRetryableReceiptConnectionError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()
  return message.includes('socket connection was closed') ||
    message.includes('connection was closed') ||
    message.includes('connection reset') ||
    message.includes('econnreset') ||
    message.includes('fetch failed') ||
    message.includes('terminated') ||
    message.includes('und_err_socket')
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (ms <= 0) {
      resolve()
      return
    }
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }

    const timeout = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    const abort = () => {
      clearTimeout(timeout)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', abort, { once: true })
  })

const compactProgressLine = (
  value: string | undefined,
  max = 220,
): string | undefined => {
  const normalized = value
    ?.replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ')
    .trim()
  if (!normalized) return undefined
  return normalized.length <= max
    ? normalized
    : `${normalized.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : undefined

const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined

const shouldPreferMermaidResponse = (value: string | undefined): boolean =>
  MERMAID_REQUEST_PATTERN.test(value ?? '')

const shouldUseDirectModelMermaidPath = (value: string | undefined): boolean => {
  const request = value?.trim()
  if (!request) return false

  return shouldPreferMermaidResponse(request) &&
    !RECEIPT_INVESTIGATION_PATTERN.test(request)
}

const parseJsonRecord = (value: string | undefined): Record<string, unknown> | undefined => {
  if (!value) return undefined
  try {
    return asRecord(JSON.parse(value))
  } catch {
    return undefined
  }
}

const readReceiptProgressRows = async (input: {
  readonly dataDir: string
  readonly sessionStream: string
  readonly afterGlobalSeq: number
}): Promise<readonly ReceiptProgressRow[]> => {
  const { getReceiptDb } = await loadReceiptProgressDeps()
  const db = getReceiptDb(input.dataDir)
  const rows = db.read(() =>
    db.sqlite.query(`
      SELECT
        global_seq AS globalSeq,
        stream,
        stream_seq AS streamSeq,
        ts,
        event_type AS eventType,
        body_json AS bodyJson
      FROM receipts
      WHERE global_seq > ?
        AND stream LIKE ?
      ORDER BY global_seq
      LIMIT 300
    `).all(input.afterGlobalSeq, `${input.sessionStream}/runs/%`),
  )

  return rows.flatMap((row) => {
    const record = asRecord(row)
    const globalSeq = asNumber(record?.globalSeq)
    const streamSeq = asNumber(record?.streamSeq)
    const ts = asNumber(record?.ts)
    const stream = asString(record?.stream)
    const eventType = asString(record?.eventType)
    const bodyJson = asString(record?.bodyJson)
    if (
      globalSeq == null ||
      streamSeq == null ||
      ts == null ||
      !stream ||
      !eventType ||
      !bodyJson
    ) {
      return []
    }
    return [{ globalSeq, stream, streamSeq, ts, eventType, bodyJson }]
  })
}

const parseReceiptProgressOutputSummary = (
  output: string | undefined,
): string | undefined => {
  const parsed = parseJsonRecord(output)
  const latest = asRecord(parsed?.latest)
  const latestStatus = asString(latest?.status)
  const latestJobId = asString(latest?.jobId)
  const worker = asString(parsed?.worker) ?? asString(latest?.worker)
  if (latestStatus || latestJobId) {
    return [
      worker,
      latestJobId,
      latestStatus ? `is ${latestStatus}` : 'updated',
    ].filter(Boolean).join(' ')
  }

  return compactProgressLine(
    asString(parsed?.summary) ??
      asString(parsed?.message) ??
      asString(parsed?.note) ??
      output,
    180,
  )
}

const formatReceiptProgressEvent = (
  body: Record<string, unknown>,
): string | undefined => {
  const type = asString(body.type)
  if (!type) return undefined

  const iteration = asNumber(body.iteration)
  const tool = asString(body.tool) ?? asString(body.name)
  const summary = compactProgressLine(asString(body.summary), 180)
  const toolInput = asRecord(body.input)
  const handoffTarget =
    asString(toolInput?.profileId) ??
    summary?.match(/queued\s+([a-z0-9_-]+)\s+profile\s+handoff/i)?.[1]

  switch (type) {
    case 'run.configured': {
      const config = asRecord(body.config)
      const maxIterations = asNumber(config?.maxIterations)
      return maxIterations
        ? `Configured Receipt run with a ${maxIterations}-step budget.`
        : 'Configured Receipt run.'
    }
    case 'run.status': {
      const status = asString(body.status)
      if (!status || status === 'running') return undefined
      const note = compactProgressLine(asString(body.note), 180)
      if (status === 'completed' && isPlainContinuationProgress(note)) return undefined
      if (status === 'completed' && /\b(?:completed the turn|chat turn completed)\b/i.test(note ?? '')) return undefined
      return note ? `Receipt run ${status}: ${note}` : `Receipt run ${status}.`
    }
    case 'iteration.started':
      return iteration ? `Started iteration ${iteration}.` : 'Started next iteration.'
    case 'validation.report': {
      if (body.ok !== true || !summary) return undefined
      return `Validated ${asString(body.gate) ?? 'model output'}: ${summary}.`
    }
    case 'thought.logged':
      // Do not expose private reasoning text verbatim; surface that progress was recorded.
      return iteration
        ? `Recorded reasoning for iteration ${iteration}.`
        : 'Recorded reasoning for the next action.'
    case 'action.planned':
      if (tool === 'profile.handoff') {
        return handoffTarget
          ? `Preparing handoff to ${handoffTarget}.`
          : 'Preparing profile handoff.'
      }
      return tool ? `Planned ${tool}.` : summary
    case 'tool.called':
      if (tool === 'profile.handoff') {
        return handoffTarget
          ? `Handing off to ${handoffTarget}.`
          : 'Handing off to another Factory profile.'
      }
      return summary
        ? `${tool ?? 'Tool'}: ${summary}`
        : tool
          ? `Called ${tool}.`
          : undefined
    case 'tool.observed': {
      const outputSummary = parseReceiptProgressOutputSummary(asString(body.output))
      return outputSummary
        ? `${tool ?? 'Tool'} returned: ${outputSummary}`
        : tool
          ? `${tool} returned an update.`
          : undefined
    }
    case 'context.pruned':
      return compactProgressLine(asString(body.note), 180) ?? 'Trimmed context for the next step.'
    case 'run.continued':
      return summary ??
        (asString(body.nextRunId)
          ? `Continuing automatically as ${asString(body.nextRunId)}.`
          : 'Continuing automatically.')
    case 'thread.bound': {
      const objectiveId = asString(body.objectiveId)
      const created = body.created === true
      return objectiveId
        ? created
          ? `Factory created objective ${objectiveId}.`
          : `Factory is tracking objective ${objectiveId}.`
        : 'Factory accepted the handoff.'
    }
    case 'profile.handoff': {
      const targetProfileId = asString(body.toProfileId)
      const goal = compactProgressLine(asString(body.goal), 110)?.replace(/[.?!]+$/g, '')
      const nextJobId = asString(body.nextJobId)
      return targetProfileId
        ? [
            `Handed off to ${targetProfileId}`,
            goal ? `for ${goal}` : undefined,
            nextJobId ? `queued job ${nextJobId}` : undefined,
          ].filter(Boolean).join('; ') + '.'
        : 'Handed off to another Factory profile; continuing in this thread.'
    }
    case 'objective.handoff': {
      const status = asString(body.status)
      const objectiveSummary = compactProgressLine(
        asString(body.summary) ?? asString(body.title),
        140,
      )?.replace(/[.?!]+$/g, '')
      if (status && objectiveSummary) return `Factory objective ${status}: ${objectiveSummary}.`
      if (objectiveSummary) return `Factory objective update: ${objectiveSummary}.`
      return 'Factory objective updated.'
    }
    case 'objective.execution.updated':
      return 'Factory execution environment updated.'
    case 'task.ready': {
      const taskId = asString(body.taskId)
      return taskId ? `Factory task ${taskId} is ready.` : 'Factory task is ready.'
    }
    case 'rebracket.applied': {
      const reason = compactProgressLine(asString(body.reason), 140)
      return reason ? `Factory selected the next step: ${reason}` : 'Factory selected the next step.'
    }
    case 'candidate.created': {
      const candidate = asRecord(body.candidate)
      const taskId = asString(candidate?.taskId) ?? asString(body.taskId)
      return taskId ? `Factory started a candidate for ${taskId}.` : 'Factory started a candidate.'
    }
    case 'task.dispatched': {
      const taskId = asString(body.taskId)
      return taskId ? `Factory dispatched ${taskId}.` : 'Factory dispatched the task.'
    }
    case 'response.finalized':
    case 'problem.set':
    case 'memory.slice':
      return undefined
    default:
      return summary ? `${type}: ${summary}` : undefined
  }
}

const summarizeReceiptJobProgress = (job: ReceiptJob): string | undefined => {
  const detail = compactProgressLine(
    job.result?.summary
      ?? job.result?.message
      ?? job.result?.note
      ?? job.result?.lastMessage
      ?? job.result?.stdoutTail
      ?? job.result?.stderrTail,
  )

  if (job.status === 'queued') return `Receipt queued job ${job.id}.`
  if (job.status === 'leased') {
    return detail
      ? `Receipt leased job ${job.id}: ${detail}`
      : `Receipt leased job ${job.id}.`
  }
  if (job.status === 'running') {
    return detail
      ? `Receipt job ${job.id} is running: ${detail}`
      : `Receipt job ${job.id} is running.`
  }
  if (job.status === 'failed') {
    const failure = compactProgressLine(job.lastError ?? detail)
    return failure
      ? `Receipt job ${job.id} failed: ${failure}`
      : `Receipt job ${job.id} failed.`
  }
  if (job.status === 'canceled') {
    return detail
      ? `Receipt job ${job.id} was canceled: ${detail}`
      : `Receipt job ${job.id} was canceled.`
  }
  if (job.status === 'completed' && isContinuationNotice(detail)) return undefined
  return detail
}

const terminalFactoryObjectiveStatuses = new Set([
  'blocked',
  'completed',
  'failed',
  'canceled',
])

const isTerminalFactoryObjectiveStatus = (status: string | undefined): boolean =>
  Boolean(status && terminalFactoryObjectiveStatuses.has(status))

const summarizeReceiptFactoryObjectiveProgress = (
  progress: ReceiptFactoryObjectiveProgress | undefined,
): string | undefined => {
  if (!progress) return undefined
  const summary = compactProgressLine(progress.summary ?? progress.detail, 180)
  if (!summary) return undefined

  const status = progress.status?.trim()
  if (status === 'stalled') return `Factory objective appears stalled: ${summary}`
  if (isTerminalFactoryObjectiveStatus(status)) {
    if (status === 'blocked') return `Factory objective blocked: ${summary}`
    if (status === 'completed') return `Factory objective completed: ${summary}`
    if (status === 'failed') return `Factory objective failed: ${summary}`
    if (status === 'canceled') return `Factory objective canceled: ${summary}`
  }

  return summary
}

const formatProgressElapsed = (ms: number): string => {
  const seconds = Math.max(1, Math.floor(ms / 1_000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60
  return remainder > 0 ? `${minutes}m ${String(remainder).padStart(2, '0')}s` : `${minutes}m`
}

const formatReceiptObjectiveHeartbeat = (input: {
  readonly summary: string
  readonly elapsedMs: number
}): string =>
  `Still working (${formatProgressElapsed(input.elapsedMs)}): ${input.summary}`

const formatReceiptJobFailureResponse = (job: ReceiptJob): string => {
  const failure = compactProgressLine(
    job.lastError ??
      job.result?.failure?.message ??
      job.result?.message ??
      job.result?.note ??
      job.result?.finalResponse,
    400,
  )
  const status = job.status || 'failed'
  return [
    `Receipt stopped before completing this response.`,
    '',
    `Status: ${status}.`,
    failure ? `Reason: ${failure}` : undefined,
    '',
    'This was reported by the Receipt runtime; it was not a normal completed answer.',
  ].filter((line): line is string => line !== undefined).join('\n')
}

const receiptProgressTone = (job: ReceiptJob): ReceiptProgressData['tone'] =>
  job.status === 'blocked' || job.status === 'failed' || job.status === 'canceled'
    ? 'error'
    : 'muted'

const abortReceiptJob = async (input: {
  readonly serverUrl: string
  readonly jobId: string
  readonly reason: string
}): Promise<void> => {
  await fetch(`${input.serverUrl}/jobs/${encodeURIComponent(input.jobId)}/abort`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      reason: input.reason,
      by: 'apps/start',
    }),
  }).catch(() => undefined)
}

const resolveReceiptServerUrl = (): string =>
  process.env.RECEIPT_SERVER_URL?.trim() || DEFAULT_RECEIPT_SERVER_URL

const shouldUseAwsEc2InventoryFastPath = (
  userText: string | undefined,
): boolean => {
  const normalized = userText?.toLowerCase() ?? ''
  if (!normalized.trim()) return false
  return /\b(?:show|list|display|get|fetch|describe)\b/.test(normalized) &&
    /\b(?:ec2|instances?)\b/.test(normalized)
}

const shouldUseAwsS3InventoryFastPath = (
  userText: string | undefined,
): boolean => {
  const normalized = userText?.toLowerCase() ?? ''
  if (!normalized.trim()) return false
  return /\b(?:show|list|display|get|fetch|describe)\b/.test(normalized) &&
    /\b(?:s3|buckets?)\b/.test(normalized)
}

type ChatLayerModelDecision =
  | { readonly route: 'chat'; readonly answer: string }
  | { readonly route: 'factory' }

const CHAT_LAYER_ROUTER_SYSTEM_PROMPT = [
  'You are the Receipt app chat router and direct responder.',
  'Decide whether the latest user turn can be handled in the ordinary chat layer or must be routed to Factory.',
  'Use chat for conversational turns, small talk, clarifications, and general questions that do not require local machine evidence.',
  'Use factory when the user asks for repo inspection, code changes, shell commands, cloud/account inventory, runtime checks, objectives, candidates, retries, or any work requiring local tools or durable Factory execution.',
  'Cloud billing, cost, spend, usage, quota, security, inventory, and account-health questions are Factory work when the user asks about their own environment or does not explicitly say they only want a general explanation.',
  'Do not answer account-specific cloud questions with generic categories. Route them to Factory so Codex can inspect evidence.',
  'Return only compact JSON in this shape: {"route":"chat","answer":"..."} or {"route":"factory"}.',
  'When route is chat, answer the user naturally in the answer field.',
].join('\n')

const extractJsonObject = (raw: string): string | undefined => {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) return trimmed
  const match = trimmed.match(/\{[\s\S]*\}/)
  return match?.[0]
}

const parseChatLayerModelDecision = (
  raw: string,
): ChatLayerModelDecision | undefined => {
  const json = extractJsonObject(raw)
  if (!json) return undefined
  try {
    const parsed = JSON.parse(json) as {
      readonly route?: unknown
      readonly answer?: unknown
    }
    if (parsed.route === 'factory') return { route: 'factory' }
    if (parsed.route !== 'chat') return undefined
    const answer = typeof parsed.answer === 'string' ? parsed.answer.trim() : ''
    return answer ? { route: 'chat', answer } : undefined
  } catch {
    return undefined
  }
}

const resolveChatLayerModelDecision = async (input: {
  readonly messages: readonly UIMessage[]
  readonly model: string
  readonly providerApiKeyOverride?: ProviderApiKeyOverride
  readonly systemPrompt?: string
  readonly abortSignal?: AbortSignal
}): Promise<ChatLayerModelDecision> => {
  const promptMessages = sanitizeMessagesForModel(input.messages)
  const modelMessages = await convertToModelMessages(promptMessages)
  const runtimeModel = resolveRuntimeModel({
    modelId: input.model,
    providerApiKeyOverride: input.providerApiKeyOverride,
  })
  const result = await generateText({
    model: runtimeModel,
    system: [
      CHAT_LAYER_ROUTER_SYSTEM_PROMPT,
      input.systemPrompt
        ? ['User-visible assistant instructions:', input.systemPrompt].join('\n')
        : undefined,
    ].filter((line): line is string => Boolean(line)).join('\n\n'),
    messages: modelMessages,
    maxOutputTokens: 1_000,
    abortSignal: input.abortSignal,
  })
  const decision = parseChatLayerModelDecision(result.text)
  if (!decision) {
    throw new Error('Chat layer router did not return a valid route decision')
  }
  return decision
}

const extractAwsRegion = (userText: string | undefined): string | undefined =>
  userText?.match(AWS_REGION_PATTERN)?.[0]

const extractAwsProfile = (userText: string | undefined): string | undefined =>
  userText?.match(AWS_PROFILE_PATTERN)?.[1]

const resolveAwsRequestOptions = async (
  userText: string | undefined,
): Promise<AwsRequestOptions> => {
  const explicitRegion = extractAwsRegion(userText)
  const envRegion = process.env.AWS_REGION?.trim() ||
    process.env.AWS_DEFAULT_REGION?.trim()
  const profile = extractAwsProfile(userText)

  if (explicitRegion || envRegion) {
    return {
      region: explicitRegion ?? envRegion ?? DEFAULT_AWS_REGION,
      profile,
    }
  }

  const configuredRegion = await execFileAsync('aws', ['configure', 'get', 'region'], {
    timeout: 3_000,
    maxBuffer: 256 * 1024,
  })
    .then(({ stdout }) => stdout.trim())
    .catch(() => '')

  return {
    region: configuredRegion || DEFAULT_AWS_REGION,
    profile,
  }
}

const resolveAwsS3RequestOptions = (
  userText: string | undefined,
): AwsS3RequestOptions => ({
  profile: extractAwsProfile(userText),
})

const toRecordArray = (
  value: unknown,
  errorMessage: string,
): ReadonlyArray<Record<string, unknown>> => {
  if (!Array.isArray(value) || value.some((entry) => !entry || typeof entry !== 'object')) {
    throw new Error(errorMessage)
  }
  return value as ReadonlyArray<Record<string, unknown>>
}

const formatInventoryRowsMarkdown = (input: {
  readonly rows: ReadonlyArray<Record<string, unknown>>
  readonly intro: string
  readonly empty: string
}): string => {
  if (input.rows.length === 0) return input.empty
  const table = recordsToMarkdownTable(input.rows)
  return table ? [input.intro, '', table].join('\n') : input.intro
}

/**
 * Simple EC2 inventory requests are deterministic read-only AWS CLI work.
 * Handling them in-process avoids routing a one-command lookup through the
 * full Receipt agent/factory continuation pipeline, which is optimized for
 * ambiguous investigations and code work rather than inventory tables.
 */
const describeEc2Instances = async (
  userText: string | undefined,
): Promise<string> => {
  const options = await resolveAwsRequestOptions(userText)
  const args = [
    ...(options.profile ? ['--profile', options.profile] : []),
    'ec2',
    'describe-instances',
    '--region',
    options.region,
    '--query',
    'Reservations[].Instances[].{InstanceId:InstanceId,Name:Tags[?Key==`Name`]|[0].Value,State:State.Name,InstanceType:InstanceType,AZ:Placement.AvailabilityZone,PrivateIp:PrivateIpAddress,PublicIp:PublicIpAddress,LaunchTime:LaunchTime}',
    '--output',
    'json',
  ]
  const { stdout } = await execFileAsync('aws', args, {
    timeout: AWS_CLI_TIMEOUT_MS,
    maxBuffer: AWS_CLI_MAX_BUFFER,
  })
  const rows = toRecordArray(
    JSON.parse(stdout) as unknown,
    'AWS CLI returned an unexpected EC2 payload',
  )
  const profileSuffix = options.profile
    ? ` using profile **${options.profile}**`
    : ''

  return formatInventoryRowsMarkdown({
    rows,
    intro: `Here’s the EC2 instance list found in **${options.region}**${profileSuffix}. Total: **${rows.length}**`,
    empty: `No EC2 instances found in **${options.region}**${profileSuffix}.`,
  })
}

/**
 * S3 bucket listing is another simple read-only inventory request. Returning a
 * Markdown table here avoids exposing AWS CLI's ASCII table format, which the
 * chat renderer correctly treats as plain text rather than a rich table.
 */
const listS3Buckets = async (
  userText: string | undefined,
): Promise<string> => {
  const options = resolveAwsS3RequestOptions(userText)
  const args = [
    ...(options.profile ? ['--profile', options.profile] : []),
    's3api',
    'list-buckets',
    '--query',
    'Buckets[].{Name:Name,CreationDate:CreationDate}',
    '--output',
    'json',
  ]
  const { stdout } = await execFileAsync('aws', args, {
    timeout: AWS_CLI_TIMEOUT_MS,
    maxBuffer: AWS_CLI_MAX_BUFFER,
  })
  const rows = toRecordArray(
    JSON.parse(stdout) as unknown,
    'AWS CLI returned an unexpected S3 payload',
  )
  const profileSuffix = options.profile
    ? ` using profile **${options.profile}**`
    : ''

  return formatInventoryRowsMarkdown({
    rows,
    intro: `Here’s the S3 bucket list${profileSuffix}. Total: **${rows.length}**`,
    empty: `No S3 buckets found${profileSuffix}.`,
  })
}

const clipMiddle = (value: string, maxChars: number): string => {
  if (value.length <= maxChars) return value
  const marker = '\n...[truncated]...\n'
  const available = Math.max(0, maxChars - marker.length)
  const headChars = Math.ceil(available / 2)
  const tailChars = Math.floor(available / 2)
  return `${value.slice(0, headChars).trimEnd()}${marker}${value
    .slice(value.length - tailChars)
    .trimStart()}`
}

const uiMessageText = (message: UIMessage): string =>
  message.parts
    .filter(
      (part): part is { type: 'text'; text: string } =>
        part.type === 'text' && typeof part.text === 'string',
    )
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join('\n\n')
    .trim()

/**
 * Receipt profile runs execute on Factory-owned streams, while the user sees
 * the app chat transcript. Include a small visible transcript slice so short
 * follow-ups like "do all 3 from next step" do not have to rediscover context
 * through cross-profile receipt projections.
 */
const renderRecentAppChatContext = (input: {
  readonly messages?: readonly UIMessage[]
  readonly latestUserText: string
}): string | undefined => {
  const latestUserText = input.latestUserText.trim()
  const rows = (input.messages ?? [])
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) => ({
      role: message.role,
      text: uiMessageText(message),
    }))
    .filter((message) => message.text.length > 0)

  let currentUserIndex = -1
  if (latestUserText.length > 0) {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const message = rows[index]
      if (message?.role === 'user' && message.text.trim() === latestUserText) {
        currentUserIndex = index
        break
      }
    }
  }
  const priorRows =
    currentUserIndex >= 0
      ? rows.filter((_, index) => index !== currentUserIndex)
      : rows
  const selectedRows = priorRows.slice(-RECEIPT_CONTEXT_MESSAGE_LIMIT)
  if (selectedRows.length === 0) return undefined

  const rendered = selectedRows
    .map((message) => {
      const label = message.role === 'assistant' ? 'Assistant' : 'User'
      return `${label}: ${clipMiddle(
        message.text,
        RECEIPT_CONTEXT_MESSAGE_MAX_CHARS,
      )}`
    })
    .join('\n\n')

  return clipMiddle(rendered, RECEIPT_CONTEXT_TOTAL_MAX_CHARS)
}

const buildReceiptProblem = (input: {
  readonly userText?: string
  readonly threadId: string
  readonly systemPrompt?: string
  readonly objectiveId?: string
  readonly messages?: readonly UIMessage[]
}): string => {
  const userText = input.userText?.trim() || 'Respond to the latest user message.'
  const recentContext = renderRecentAppChatContext({
    messages: input.messages,
    latestUserText: userText,
  })
  const problemLines = [
    'You are handling a Receipt app chat turn.',
    'Use the real Receipt supervisor runtime.',
    'When the request needs local inspection, shell commands, cloud inventory, AWS CLI, environment checks, or other machine-context work, prefer Factory dispatch through the Receipt objective runtime instead of answering from prior knowledge.',
    'For simple read-only inventory or inspection requests, run the minimum command needed and return the result; do not start Factory objectives or implementation workflows unless the user asks for code changes, retries, candidates, or Factory work.',
    'Return the final answer for the end user once the investigation is complete.',
    `Thread: ${input.threadId}`,
  ]

  const systemPrompt = input.systemPrompt?.trim()
  if (systemPrompt) {
    problemLines.push(
      '',
      'Additional chat instructions:',
      systemPrompt,
    )
  }

  if (shouldPreferMermaidResponse(userText)) {
    problemLines.push(
      '',
      'When the user explicitly asks for a diagram, flowchart, or Mermaid output, include at least one fenced ```mermaid block in the final answer.',
      'Choose the Mermaid diagram type that best matches the request, keep node labels concise, and follow the diagram with a short plain-language explanation.',
    )
  }

  if (input.objectiveId) {
    problemLines.push(`Bound objective: ${input.objectiveId}`)
  }

  if (recentContext) {
    problemLines.push(
      '',
      'Recent app chat context, oldest to newest:',
      recentContext,
    )
  }

  problemLines.push(
    '',
    'User request:',
    userText,
  )

  return problemLines.join('\n')
}

const buildReceiptFactoryChatJobPayload = (input: {
  readonly requestId: string
  readonly sessionStream: string
  readonly factoryProfileId: string
  readonly threadId: string
  readonly userId: string
  readonly organizationId?: string
  readonly objectiveId?: string
  readonly userText?: string
  readonly systemPrompt?: string
  readonly messages?: readonly UIMessage[]
}) => ({
  jobId: input.requestId,
  lane: 'chat',
  sessionKey: `factory-chat:${input.sessionStream}`,
  singletonMode: 'steer',
  maxAttempts: 1,
  stream: input.sessionStream,
  runId: input.requestId,
  supervisorSessionId: input.requestId,
  profileId: input.factoryProfileId,
  chatId: input.threadId,
  userId: input.userId,
  organizationId: input.organizationId,
  objectiveId: input.objectiveId,
  problem: buildReceiptProblem({
    userText: input.userText,
    threadId: input.threadId,
    systemPrompt: input.systemPrompt,
    objectiveId: input.objectiveId,
    messages: input.messages,
  }),
  config: {
    maxIterations: 8,
    maxToolOutputChars: 6_000,
    memoryScope: resolveReceiptFactoryChatMemoryScope(),
    workspace: '.',
  },
})

/**
 * The app talks to the existing Receipt server instead of reimplementing its
 * queue, worker, Codex, and continuation logic inside the TanStack app server.
 * That keeps `/api/chat` on the real Receipt runtime path, including Codex
 * child jobs and objective handoffs, while preserving the app's own transport
 * and message persistence shell.
 */
export type ReceiptChatServiceShape = {
  readonly streamResponse: (input: {
    readonly messages: readonly UIMessage[]
    readonly originalMessages: readonly UIMessage[]
    readonly model: string
    readonly modelSource: string
    readonly providerApiKeyOverride?: ProviderApiKeyOverride
    readonly systemPrompt?: string
    readonly requestId: string
    readonly threadId: string
    readonly objectiveId?: string
    readonly userId: string
    readonly organizationId?: string
    readonly route: string
    readonly trigger: 'submit-message' | 'regenerate-message' | 'edit-message'
    readonly userText?: string
    readonly startedAt: number
    readonly generateMessageId: () => string
    readonly onFinish: UIMessageStreamOnFinishCallback<UIMessage>
    readonly onError: (error: unknown) => string
    readonly onAsyncQueued?: (input: {
      readonly jobId: string
      readonly initialContent: string
    }) => Promise<void>
    readonly onAsyncSettled?: (input: {
      readonly jobId: string
      readonly ok: boolean
      readonly finalContent: string
      readonly errorMessage?: string
    }) => Promise<void>
    readonly headers?: Record<string, string>
    readonly consumeSseStream?: (options: {
      readonly stream: ReadableStream<string>
    }) => PromiseLike<void> | void
    readonly abortSignal?: AbortSignal
  }) => Effect.Effect<ReceiptChatResponse, ModelProviderError>
}

const fetchJson = async <T>(input: {
  readonly url: string
  readonly init?: RequestInit
}): Promise<T> => {
  const response = await fetch(input.url, input.init)
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(
      `Receipt server request failed (${response.status} ${response.statusText})${body ? `: ${body}` : ''}`,
    )
  }
  return (await response.json()) as T
}

const preferredReceiptJobText = (
  job: ReceiptJob,
): string | undefined =>
  job.result?.lastMessage?.trim() ||
    job.result?.summary?.trim() ||
    job.result?.finalResponse?.trim() ||
    job.result?.message?.trim()

const resolveReceiptFinalResponse = async (input: {
  readonly job: ReceiptJob
  readonly serverUrl: string
  readonly abortSignal?: AbortSignal
}): Promise<string | undefined> => {
  const direct = input.job.result?.finalResponse?.trim()
  const childJobId = input.job.result?.note?.match(CODEX_CHILD_COMPLETED_PATTERN)?.[1]

  // Some Receipt supervisor completions are thin wrappers around a Codex child.
  // The child job owns the full report; the parent may only have a compact tail
  // from the status observation, so prefer the child text when the relationship
  // is explicit in the terminal note.
  if (!childJobId) return direct

  const child = await fetchJson<ReceiptJob>({
    url: `${input.serverUrl}/jobs/${encodeURIComponent(childJobId)}`,
    init: { signal: input.abortSignal },
  }).catch(() => undefined)
  const childText = child ? preferredReceiptJobText(child) : undefined
  return childText ?? direct
}

const waitForReceiptJobFollowUp = async (input: {
  readonly serverUrl: string
  readonly jobId: string
  readonly abortSignal?: AbortSignal
  readonly reconnectDelayMs?: number
}): Promise<ReceiptJob | undefined> => {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    try {
      const job = await fetchJson<ReceiptJob>({
        url: `${input.serverUrl}/jobs/${encodeURIComponent(input.jobId)}`,
        init: { signal: input.abortSignal },
      })
      if (job.result?.followUpJobId?.trim()) return job
    } catch (error) {
      if (input.abortSignal?.aborted || isAbortError(error)) throw error
      if (!isRetryableReceiptConnectionError(error)) throw error
    }
    await sleep(input.reconnectDelayMs ?? 500, input.abortSignal)
  }
  return undefined
}

const waitForReceiptJob = async (input: {
  readonly serverUrl: string
  readonly initialJobId: string
  readonly abortSignal?: AbortSignal
  readonly onProgress?: (summary: string, job: ReceiptJob) => void
  readonly reconnectDelayMs?: number
}): Promise<ReceiptJob> => {
  let currentJobId = input.initialJobId
  let continuationHops = 0
  const startedAt = Date.now()

  while (true) {
    if (Date.now() - startedAt > MAX_RECEIPT_CHAIN_DURATION_MS) {
      throw new Error('Receipt supervisor exceeded the maximum wait time')
    }

    let job: ReceiptJob
    try {
      job = await fetchJson<ReceiptJob>({
        url: `${input.serverUrl}/jobs/${encodeURIComponent(currentJobId)}/wait?timeoutMs=${DEFAULT_JOB_WAIT_TIMEOUT_MS}`,
        init: {
          signal: input.abortSignal,
        },
      })
    } catch (error) {
      if (input.abortSignal?.aborted || isAbortError(error)) throw error
      if (!isRetryableReceiptConnectionError(error)) throw error
      input.onProgress?.(
        'Receipt runtime connection interrupted; reconnecting to the job.',
        {
          id: currentJobId,
          status: 'running',
        },
      )
      await sleep(input.reconnectDelayMs ?? 1_000, input.abortSignal)
      continue
    }

    if (!isTerminalJobStatus(job.status)) {
      continue
    }

    const refreshedContinuation = !job.result?.followUpJobId?.trim() &&
      isContinuationNotice(job.result?.finalResponse)
      ? await waitForReceiptJobFollowUp({
        serverUrl: input.serverUrl,
        jobId: currentJobId,
        abortSignal: input.abortSignal,
        reconnectDelayMs: input.reconnectDelayMs,
      })
      : undefined
    const effectiveJob = refreshedContinuation ?? job
    const followUpJobId = effectiveJob.result?.followUpJobId?.trim()

    if (followUpJobId) {
      continuationHops += 1
      if (continuationHops > MAX_RECEIPT_CHAIN_HOPS) {
        throw new Error('Receipt supervisor exceeded the continuation limit')
      }
      currentJobId = followUpJobId
      continue
    }

    if (isContinuationNotice(effectiveJob.result?.finalResponse)) {
      input.onProgress?.(
        compactProgressLine(effectiveJob.result?.finalResponse) ??
          'Receipt continued automatically; waiting for the final response.',
        effectiveJob,
      )
      await sleep(1_000, input.abortSignal)
      continue
    }

    return effectiveJob
  }
}

const consumeReceiptSse = async (input: {
  readonly url: string
  readonly abortSignal: AbortSignal
  readonly onEvent: (eventName: string) => Promise<void>
}): Promise<void> => {
  const response = await fetch(input.url, {
    headers: { Accept: 'text/event-stream' },
    signal: input.abortSignal,
  })
  if (!response.ok || !response.body) return

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (!input.abortSignal.aborted) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let boundary = buffer.indexOf('\n\n')
    while (boundary >= 0) {
      const frame = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      const eventName = frame
        .split('\n')
        .find((line) => line.startsWith('event:'))
        ?.slice('event:'.length)
        .trim()
      if (eventName && eventName !== 'ping') {
        await input.onEvent(eventName)
      }
      boundary = buffer.indexOf('\n\n')
    }
  }
}

/**
 * Bridges Receipt's live refresh channels into the app chat stream. Job events
 * only say "refresh this job", while Receipt events tell us an append happened;
 * the app therefore fetches current job snapshots for queue lifecycle and reads
 * the append-only receipt log for actual run/tool progress.
 */
const subscribeToReceiptJobProgress = async (input: {
  readonly serverUrl: string
  readonly jobId: string
  readonly sessionStream?: string
  readonly initialRunId?: string
  readonly dataDir?: string
  readonly initialSummary?: string
  readonly abortSignal?: AbortSignal
  readonly onProgress: (summary: string, job: ReceiptJob) => void
}): Promise<void> => {
  const controller = new AbortController()
  const abort = () => controller.abort()
  input.abortSignal?.addEventListener('abort', abort, { once: true })

  let lastSummary = input.initialSummary ?? ''
  let lastReceiptGlobalSeq = 0
  const trackedRunIds = new Set(
    [input.initialRunId]
      .map((runId) => runId?.trim())
      .filter((runId): runId is string => Boolean(runId)),
  )
  const trackedObjectiveIds = new Set<string>()
  const objectiveProgressState = new Map<
    string,
    {
      readonly firstSeenAt: number
      readonly lastRawSummary?: string
      readonly lastEmittedAt: number
    }
  >()

  const emitSnapshot = async (): Promise<boolean> => {
    const job = await fetchJson<ReceiptJob>({
      url: `${input.serverUrl}/jobs/${encodeURIComponent(input.jobId)}`,
      init: { signal: controller.signal },
    })
    const payloadRunId = job.payload?.runId?.trim()
    const resultRunId = job.result?.runId?.trim()
    const followUpRunId = job.result?.followUpRunId?.trim()
    if (payloadRunId) trackedRunIds.add(payloadRunId)
    if (resultRunId) trackedRunIds.add(resultRunId)
    if (followUpRunId) trackedRunIds.add(followUpRunId)
    const payloadObjectiveId = job.payload?.objectiveId?.trim()
    const resultObjectiveId = job.result?.objectiveId?.trim()
    if (payloadObjectiveId) trackedObjectiveIds.add(payloadObjectiveId)
    if (resultObjectiveId) trackedObjectiveIds.add(resultObjectiveId)

    const summary = summarizeReceiptJobProgress(job)
    if (summary && summary !== lastSummary && !isPlainContinuationProgress(summary)) {
      lastSummary = summary
      input.onProgress(summary, job)
    }
    return isTerminalJobStatus(job.status)
  }

  const emitReceiptProgress = async (): Promise<void> => {
    if (!input.sessionStream || !input.dataDir) return
    const rows = await readReceiptProgressRows({
      dataDir: input.dataDir,
      sessionStream: input.sessionStream,
      afterGlobalSeq: lastReceiptGlobalSeq,
    })

    for (const row of rows) {
      lastReceiptGlobalSeq = Math.max(lastReceiptGlobalSeq, row.globalSeq)
      const body = parseJsonRecord(row.bodyJson)
      if (!body) continue

      const runId = asString(body.runId)
      if (body.type === 'run.continued') {
        const nextRunId = asString(body.nextRunId)
        if (runId && trackedRunIds.has(runId) && nextRunId) {
          trackedRunIds.add(nextRunId)
        }
      }
      if (body.type === 'profile.handoff') {
        const nextRunId = asString(body.nextRunId)
        const objectiveId = asString(body.objectiveId)
        if (runId && trackedRunIds.has(runId)) {
          if (nextRunId) trackedRunIds.add(nextRunId)
          if (objectiveId) trackedObjectiveIds.add(objectiveId)
        }
      }

      const objectiveId = asString(body.objectiveId)
      const runIsTracked = Boolean(runId && trackedRunIds.has(runId))
      const objectiveIsTracked = Boolean(objectiveId && trackedObjectiveIds.has(objectiveId))
      if (!runIsTracked && !objectiveIsTracked) continue
      if (runId) trackedRunIds.add(runId)
      if (objectiveId) trackedObjectiveIds.add(objectiveId)

      const summary = formatReceiptProgressEvent(body)
      if (!summary || summary === lastSummary) continue
      lastSummary = summary
      input.onProgress(summary, {
        id: input.jobId,
        status: 'running',
      })
    }
  }

  const emitObjectiveProgress = async (): Promise<void> => {
    if (trackedObjectiveIds.size === 0) return

    for (const objectiveId of trackedObjectiveIds) {
      const response = await fetchJson<ReceiptFactoryObjectiveProgressResponse>({
        url: `${input.serverUrl}/factory/api/objectives/${encodeURIComponent(objectiveId)}/live-status`,
        init: { signal: controller.signal },
      }).catch((error) => {
        if (controller.signal.aborted || isAbortError(error)) throw error
        return undefined
      })
      const progress = response?.objectiveProgress
      const rawSummary = summarizeReceiptFactoryObjectiveProgress(progress)
      if (!rawSummary) continue

      const now = Date.now()
      const previous = objectiveProgressState.get(objectiveId)
      const firstSeenAt = previous?.firstSeenAt ?? now
      const progressStatus = progress?.status?.trim()
      const objectiveIsTerminal = isTerminalFactoryObjectiveStatus(progressStatus)
      const objectiveIsLive =
        progressStatus !== 'stalled' &&
        !objectiveIsTerminal
      const shouldHeartbeat =
        objectiveIsLive &&
        previous?.lastRawSummary === rawSummary &&
        now - previous.lastEmittedAt >= FACTORY_OBJECTIVE_PROGRESS_HEARTBEAT_MS
      const summary = shouldHeartbeat
        ? formatReceiptObjectiveHeartbeat({
            summary: rawSummary,
            elapsedMs: now - firstSeenAt,
          })
        : rawSummary

      objectiveProgressState.set(objectiveId, {
        firstSeenAt,
        lastRawSummary: rawSummary,
        lastEmittedAt:
          summary !== lastSummary || shouldHeartbeat
            ? now
            : previous?.lastEmittedAt ?? now,
      })

      if (summary === lastSummary) continue
      lastSummary = summary
      input.onProgress(summary, {
        id: progress?.jobId ?? input.jobId,
        status: objectiveIsLive ? 'running' : progress?.status ?? 'completed',
        result: {
          objectiveId,
          status: progress?.status,
          summary: rawSummary,
        },
      })
    }
  }

  const pollObjectiveProgress = async (): Promise<void> => {
    while (!controller.signal.aborted) {
      await emitObjectiveProgress()
      await sleep(FACTORY_OBJECTIVE_PROGRESS_POLL_MS, controller.signal)
    }
  }

  try {
    const terminal = await emitSnapshot()
    await emitReceiptProgress()
    await emitObjectiveProgress()
    if (terminal && !input.sessionStream) return

    const streams = [
      consumeReceiptSse({
        url: `${input.serverUrl}/jobs/${encodeURIComponent(input.jobId)}/events`,
        abortSignal: controller.signal,
        onEvent: async () => {
          const jobTerminal = await emitSnapshot()
          await emitReceiptProgress()
          await emitObjectiveProgress()
          if (jobTerminal && !input.sessionStream) controller.abort()
        },
      }),
    ]
    if (input.sessionStream) {
      streams.push(
        consumeReceiptSse({
          url: `${input.serverUrl}/receipt/stream`,
          abortSignal: controller.signal,
          onEvent: async () => {
            await emitReceiptProgress()
            await emitObjectiveProgress()
          },
        }),
      )
    }
    if (input.sessionStream) {
      streams.push(pollObjectiveProgress())
    }

    await Promise.allSettled(streams)
  } catch (error) {
    if (!controller.signal.aborted) {
      console.warn('Receipt job progress stream ended early', error)
    }
  } finally {
    input.abortSignal?.removeEventListener('abort', abort)
  }
}

export class ReceiptChatService extends ServiceMap.Service<
  ReceiptChatService,
  ReceiptChatServiceShape
>()('chat-backend/ReceiptChatService') {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const modelGateway = yield* ModelGatewayService

      return {
        streamResponse: Effect.fn('ReceiptChatService.streamResponse')(
          ({
            messages,
            originalMessages,
            model,
            providerApiKeyOverride,
            systemPrompt,
            requestId,
            threadId,
            objectiveId,
            userId,
            organizationId,
            route,
            trigger,
            userText,
            startedAt,
            generateMessageId,
            onFinish,
            onError,
            onAsyncQueued,
            onAsyncSettled,
            headers,
            abortSignal,
          }) =>
            Effect.tryPromise({
              try: async () => {
                if (shouldUseDirectModelMermaidPath(userText)) {
                  const directResult = await Effect.runPromise(
                    modelGateway.streamResponse({
                      messages: [...messages],
                      model,
                      providerApiKeyOverride,
                      systemPrompt,
                      requestId,
                      tools: {},
                      activeTools: [],
                      abortSignal,
                    }),
                  )

                  return {
                    response: directResult.toUIMessageStreamResponse({
                      headers,
                      originalMessages: [...originalMessages],
                      generateMessageId,
                      onFinish,
                      onError,
                    }),
                    totalUsage: Promise.resolve(directResult.totalUsage),
                    providerMetadata: Promise.resolve(directResult.providerMetadata),
                  }
                }

            const assistantMessageId = generateMessageId()
            const textPartId = crypto.randomUUID()
            const serverUrl = resolveReceiptServerUrl()
            const factoryProfileId = resolveReceiptFactoryProfileId()
            const receiptDataDir = await resolveReceiptTenantDataDir({
              userId,
              organizationId,
            })
            const sessionStream = factoryChatSessionStream(
              resolveReceiptRepoRoot(),
              factoryProfileId,
              threadId,
            )
            let resolveUsage!: (usage: LanguageModelUsage | undefined) => void
            const totalUsage = new Promise<LanguageModelUsage | undefined>(
              (resolve) => {
                resolveUsage = resolve
              },
            )
            let enqueuedJobId: string | undefined

            const stream = createUIMessageStream<ReceiptChatUIMessage>({
              onFinish,
              onError,
              execute: async ({ writer }) => {
                const writeProgress = (progress: ReceiptProgressData): void => {
                  writer.write({
                    type: 'data-receipt-progress',
                    id: 'receipt-progress',
                    data: progress,
                    transient: true,
                  })
                }

                writer.write({
                  type: 'start',
                  messageId: assistantMessageId,
                  messageMetadata: {
                    threadId,
                    requestId,
                    model,
                    modelSource: 'receipt-server',
                    startedAt,
                  },
                })

                const writeFinalResponse = (
                  finalResponse: string,
                  metadata?: { readonly receiptJobStatus?: string },
                ): string => {
                  const normalizedFinalResponse =
                    normalizeFinalAnswerForChat(finalResponse)
                  writer.write({
                    type: 'text-start',
                    id: textPartId,
                  })
                  writer.write({
                    type: 'text-delta',
                    id: textPartId,
                    delta: normalizedFinalResponse,
                  })
                  writer.write({
                    type: 'text-end',
                    id: textPartId,
                  })
                  resolveUsage(undefined)
                  writer.write({
                    type: 'finish',
                    finishReason: 'stop',
                    messageMetadata: {
                      threadId,
                      requestId,
                      model,
                      modelSource: 'receipt-server',
                      ...metadata,
                      completedAt: Date.now(),
                    },
                  })
                  return normalizedFinalResponse
                }
                let factoryTurnStarted = false
                let factoryTurnSettled = false
                let chatTurnStarted = false
                let chatTurnTerminalRecorded = false

                const recordChatTurnStartedOnce = async (): Promise<void> => {
                  if (chatTurnStarted) return
                  await recordChatTurnStarted({
                    dataDir: receiptDataDir,
                    threadId,
                    objectiveId,
                    runId: requestId,
                    userId,
                    organizationId,
                    modelId: model,
                    trigger,
                    route,
                    userText,
                  })
                  chatTurnStarted = true
                }

                const runDirectReceiptBackedResponse = async (
                  runner: () => Promise<string>,
                ): Promise<void> => {
                  await recordChatTurnStartedOnce()
                  try {
                    const finalResponse = await runner()
                    const normalizedFinalResponse =
                      normalizeFinalAnswerForChat(finalResponse)
                    await recordChatTurnCompleted({
                      dataDir: receiptDataDir,
                      organizationId,
                      threadId,
                      runId: requestId,
                      assistantText: normalizedFinalResponse,
                    })
                    chatTurnTerminalRecorded = true
                    writeFinalResponse(normalizedFinalResponse)
                  } catch (error) {
                    await recordChatTurnFailed({
                      dataDir: receiptDataDir,
                      organizationId,
                      threadId,
                      runId: requestId,
                      errorMessage: toReadableErrorMessage(error),
                    }).catch(() => undefined)
                    chatTurnTerminalRecorded = true
                    throw error
                  }
                }

                try {
                  await recordChatTurnStartedOnce()
                  const chatLayerModelDecision =
                    await resolveChatLayerModelDecision({
                      messages,
                      model,
                      providerApiKeyOverride,
                      systemPrompt,
                      abortSignal,
                    })
                  await recordChatTurnProgress({
                    dataDir: receiptDataDir,
                    organizationId,
                    threadId,
                    runId: requestId,
                    summary:
                      chatLayerModelDecision.route === 'factory'
                        ? 'Chat router selected Factory for tool-backed work.'
                        : 'Chat router selected the app chat layer.',
                  }).catch(() => undefined)
                  if (chatLayerModelDecision.route === 'chat') {
                    await runDirectReceiptBackedResponse(() =>
                      Promise.resolve(chatLayerModelDecision.answer),
                    )
                    return
                  }

                  if (shouldUseAwsEc2InventoryFastPath(userText)) {
                    writeProgress({
                      text: 'Running AWS EC2 inventory directly.',
                      tone: 'muted',
                      status: 'running',
                      updatedAt: Date.now(),
                    })
                    await runDirectReceiptBackedResponse(() =>
                      describeEc2Instances(userText),
                    )
                    return
                  }

                  if (shouldUseAwsS3InventoryFastPath(userText)) {
                    writeProgress({
                      text: 'Running AWS S3 inventory directly.',
                      tone: 'muted',
                      status: 'running',
                      updatedAt: Date.now(),
                    })
                    await runDirectReceiptBackedResponse(() =>
                      listS3Buckets(userText),
                    )
                    return
                  }

                  await recordChatTurnStartedOnce().catch(() => undefined)
                  factoryTurnStarted = true

                  const enqueueResponse = await fetchJson<{
                    readonly ok: boolean
                    readonly job: {
                      readonly id: string
                    }
                  }>({
                    url: `${serverUrl}/agents/factory/jobs`,
                    init: {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                      },
                      body: JSON.stringify(
                        buildReceiptFactoryChatJobPayload({
                          requestId,
                          sessionStream,
                          factoryProfileId,
                          threadId,
                          userId,
                          organizationId,
                          objectiveId,
                          userText,
                          systemPrompt,
                          messages,
                        }),
                      ),
                      signal: abortSignal,
                    },
                  })

                  enqueuedJobId = enqueueResponse.job.id
                  const initialProgressSummary = `Receipt queued job ${enqueuedJobId}.`
                  writeProgress({
                    text: initialProgressSummary,
                    tone: 'muted',
                    jobId: enqueuedJobId,
                    status: 'queued',
                    updatedAt: Date.now(),
                  })
                  await recordChatTurnProgress({
                    dataDir: receiptDataDir,
                    organizationId,
                    threadId,
                    runId: requestId,
                    summary: initialProgressSummary,
                  }).catch(() => undefined)
                  await onAsyncQueued?.({
                    jobId: enqueuedJobId,
                    initialContent: '',
                  })

                  // Keep the chat transport open for Receipt-backed work. The
                  // progress subscriber follows both job state and receipt-log
                  // appends while the waiter owns terminal completion, so the
                  // UI gets live updates instead of a one-shot queued notice.
                  const progressAbortController = new AbortController()
                  const relayAbort = () => progressAbortController.abort()
                  abortSignal?.addEventListener('abort', relayAbort, { once: true })
                  let lastRecordedProgressSummary = initialProgressSummary
                  const writeJobProgress = (
                    summary: string,
                    job: ReceiptJob,
                  ): void => {
                    const normalizedSummary = summary.trim()
                    writeProgress({
                      text: normalizedSummary,
                      tone: receiptProgressTone(job),
                      jobId: job.id,
                      status: job.status,
                      updatedAt: Date.now(),
                    })
                    if (
                      normalizedSummary &&
                      normalizedSummary !== lastRecordedProgressSummary
                    ) {
                      lastRecordedProgressSummary = normalizedSummary
                      void recordChatTurnProgress({
                        dataDir: receiptDataDir,
                        organizationId,
                        threadId,
                        runId: requestId,
                        summary: normalizedSummary,
                      }).catch(() => undefined)
                    }
                  }
                  const progressStream = subscribeToReceiptJobProgress({
                    serverUrl,
                    jobId: enqueuedJobId,
                    sessionStream,
                    initialRunId: requestId,
                    dataDir: receiptDataDir,
                    initialSummary: initialProgressSummary,
                    abortSignal: progressAbortController.signal,
                    onProgress: writeJobProgress,
                  })

                  try {
                    const settledJob = await waitForReceiptJob({
                      serverUrl,
                      initialJobId: enqueuedJobId,
                      abortSignal,
                      onProgress: writeJobProgress,
                    })
                    const finalStatus = settledJob.status
                    const finalResponse = await resolveReceiptFinalResponse({
                      job: settledJob,
                      serverUrl,
                      abortSignal,
                    })

                    if (finalStatus !== 'completed') {
                      const failureResponse =
                        formatReceiptJobFailureResponse(settledJob)
                      await recordChatTurnFailed({
                        dataDir: receiptDataDir,
                        organizationId,
                        threadId,
                        runId: requestId,
                        errorMessage: failureResponse,
                      }).catch(() => undefined)
                      chatTurnTerminalRecorded = true
                      factoryTurnSettled = true
                      await onAsyncSettled?.({
                        jobId: settledJob.id,
                        ok: false,
                        finalContent: failureResponse,
                        errorMessage: failureResponse,
                      }).catch(() => undefined)
                      writeFinalResponse(failureResponse, {
                        receiptJobStatus: finalStatus,
                      })
                      return
                    }

                    if (!finalResponse) {
                      throw new Error(
                        'Receipt job completed without a final response',
                      )
                    }

                    const normalizedFinalResponse =
                      normalizeFinalAnswerForChat(finalResponse)
                    await recordChatTurnCompleted({
                      dataDir: receiptDataDir,
                      organizationId,
                      threadId,
                      runId: requestId,
                      assistantText: normalizedFinalResponse,
                    }).catch(() => undefined)
                    chatTurnTerminalRecorded = true
                    factoryTurnSettled = true
                    await onAsyncSettled?.({
                      jobId: settledJob.id,
                      ok: true,
                      finalContent: normalizedFinalResponse,
                    }).catch(() => undefined)
                    writeFinalResponse(normalizedFinalResponse)
                  } finally {
                    progressAbortController.abort()
                    abortSignal?.removeEventListener('abort', relayAbort)
                    await progressStream.catch(() => undefined)
                  }
                } catch (error) {
                  resolveUsage(undefined)
                  if (
                    enqueuedJobId &&
                    (abortSignal?.aborted || isAbortError(error))
                  ) {
                    const stoppedResponse = formatReceiptJobFailureResponse({
                      id: enqueuedJobId,
                      status: 'canceled',
                      result: {
                        note: 'chat stream stopped before Receipt finished',
                      },
                    })
                    await abortReceiptJob({
                      serverUrl,
                      jobId: enqueuedJobId,
                      reason: 'chat stream stopped before Receipt finished',
                    })
                    await recordChatTurnFailed({
                      dataDir: receiptDataDir,
                      organizationId,
                      threadId,
                      runId: requestId,
                      errorMessage: stoppedResponse,
                    }).catch(() => undefined)
                    chatTurnTerminalRecorded = true
                    factoryTurnSettled = true
                    await onAsyncSettled?.({
                      jobId: enqueuedJobId,
                      ok: false,
                      finalContent: stoppedResponse,
                      errorMessage: stoppedResponse,
                    }).catch(() => undefined)
                    return
                  }
                  if (factoryTurnStarted && !factoryTurnSettled) {
                    await recordChatTurnFailed({
                      dataDir: receiptDataDir,
                      organizationId,
                      threadId,
                      runId: requestId,
                      errorMessage: toReadableErrorMessage(error),
                    }).catch(() => undefined)
                    chatTurnTerminalRecorded = true
                    factoryTurnSettled = true
                  }
                  if (chatTurnStarted && !chatTurnTerminalRecorded) {
                    await recordChatTurnFailed({
                      dataDir: receiptDataDir,
                      organizationId,
                      threadId,
                      runId: requestId,
                      errorMessage: toReadableErrorMessage(error),
                    }).catch(() => undefined)
                    chatTurnTerminalRecorded = true
                  }
                  throw error
                }
              },
            })

            return {
              response: createUIMessageStreamResponse({
                headers,
                stream,
              }),
              totalUsage,
              providerMetadata: Promise.resolve(undefined),
            }
          },
          catch: (error) =>
            new ModelProviderError({
              message: toReadableErrorMessage(
                error,
                'Receipt chat failed to start stream',
              ),
              requestId,
              cause: toReadableErrorCause(error),
            }),
        }),
        ),
      }
    }),
  )
}

export const __receiptChatInternals = {
  buildReceiptFactoryChatJobPayload,
  buildReceiptProblem,
  describeEc2Instances,
  formatReceiptJobFailureResponse,
  formatReceiptObjectiveHeartbeat,
  formatReceiptProgressEvent,
  formatInventoryRowsMarkdown,
  listS3Buckets,
  resolveReceiptFinalResponse,
  resolveReceiptFactoryProfileId,
  resolveReceiptFactoryChatMemoryScope,
  receiptProgressTone,
  parseChatLayerModelDecision,
  shouldUseDirectModelMermaidPath,
  shouldUseAwsEc2InventoryFastPath,
  shouldUseAwsS3InventoryFastPath,
  summarizeReceiptFactoryObjectiveProgress,
  waitForReceiptJob,
  resolveReceiptServerUrl,
  MAX_JOB_WAIT_TIMEOUT_MS,
}
