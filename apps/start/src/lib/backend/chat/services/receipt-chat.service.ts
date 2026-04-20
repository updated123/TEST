import crypto from 'node:crypto'
import {
  createUIMessageStream,
  createUIMessageStreamResponse,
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
import { appChatSessionStream } from '@/lib/backend/receipt/chat-bridge'

const DEFAULT_RECEIPT_SERVER_URL = 'http://localhost:8787'
const DEFAULT_JOB_WAIT_TIMEOUT_MS = 30_000
const MAX_JOB_WAIT_TIMEOUT_MS = 120_000
const MAX_RECEIPT_CHAIN_HOPS = 8
const MAX_RECEIPT_CHAIN_DURATION_MS = 5 * 60_000

type ReceiptChatResponse = {
  readonly response: Response
  readonly totalUsage: Promise<LanguageModelUsage | undefined>
  readonly providerMetadata: Promise<undefined>
}

type ProviderApiKeyOverride = {
  readonly providerId: 'openai' | 'anthropic'
  readonly apiKey: string
}

type ReceiptJobResult = {
  readonly runId?: string
  readonly status?: string
  readonly finalResponse?: string
  readonly followUpJobId?: string
  readonly followUpRunId?: string
}

type ReceiptJob = {
  readonly id: string
  readonly status: string
  readonly result?: ReceiptJobResult
  readonly lastError?: string
}

const isTerminalJobStatus = (status: string | undefined): boolean =>
  status === 'completed' || status === 'failed' || status === 'canceled'

const resolveReceiptServerUrl = (): string =>
  process.env.RECEIPT_SERVER_URL?.trim() || DEFAULT_RECEIPT_SERVER_URL

const buildReceiptProblem = (input: {
  readonly userText?: string
  readonly threadId: string
}): string => {
  const userText = input.userText?.trim() || 'Respond to the latest user message.'
  return [
    'You are handling a Receipt app chat turn.',
    'Use the real Receipt supervisor runtime.',
    'When the request needs local inspection, shell commands, cloud inventory, AWS CLI, environment checks, or other machine-context work, prefer Codex/job execution instead of answering from prior knowledge.',
    'Return the final answer for the end user once the investigation is complete.',
    `Thread: ${input.threadId}`,
    '',
    'User request:',
    userText,
  ].join('\n')
}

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
    readonly userId: string
    readonly organizationId?: string
    readonly route: string
    readonly trigger: 'submit-message' | 'regenerate-message' | 'edit-message'
    readonly userText?: string
    readonly startedAt: number
    readonly generateMessageId: () => string
    readonly onFinish: UIMessageStreamOnFinishCallback<UIMessage>
    readonly onError: (error: unknown) => string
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

const waitForReceiptJob = async (input: {
  readonly serverUrl: string
  readonly initialJobId: string
  readonly abortSignal?: AbortSignal
}): Promise<ReceiptJob> => {
  let currentJobId = input.initialJobId
  const startedAt = Date.now()

  for (let hop = 0; hop < MAX_RECEIPT_CHAIN_HOPS; hop += 1) {
    if (Date.now() - startedAt > MAX_RECEIPT_CHAIN_DURATION_MS) {
      throw new Error('Receipt supervisor exceeded the maximum wait time')
    }

    const job = await fetchJson<ReceiptJob>({
      url: `${input.serverUrl}/jobs/${encodeURIComponent(currentJobId)}/wait?timeoutMs=${DEFAULT_JOB_WAIT_TIMEOUT_MS}`,
      init: {
        signal: input.abortSignal,
      },
    })

    if (!isTerminalJobStatus(job.status)) {
      continue
    }

    const followUpJobId = job.result?.followUpJobId?.trim()
    if (followUpJobId) {
      currentJobId = followUpJobId
      continue
    }

    return job
  }

  throw new Error('Receipt supervisor exceeded the continuation limit')
}

const abortReceiptJob = (input: {
  readonly serverUrl: string
  readonly jobId: string
}): void => {
  void fetch(`${input.serverUrl}/jobs/${encodeURIComponent(input.jobId)}/abort`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      reason: 'chat request aborted by client',
      by: 'apps/start',
    }),
  }).catch(() => undefined)
}

export class ReceiptChatService extends ServiceMap.Service<
  ReceiptChatService,
  ReceiptChatServiceShape
>()('chat-backend/ReceiptChatService') {
  static readonly layer = Layer.succeed(this, {
    streamResponse: Effect.fn('ReceiptChatService.streamResponse')(
      ({
        model,
        requestId,
        threadId,
        userText,
        startedAt,
        generateMessageId,
        onFinish,
        onError,
        headers,
        consumeSseStream,
        abortSignal,
      }) =>
        Effect.tryPromise({
          try: async () => {
            const assistantMessageId = generateMessageId()
            const textPartId = crypto.randomUUID()
            const serverUrl = resolveReceiptServerUrl()
            const sessionStream = appChatSessionStream(threadId)
            let resolveUsage!: (usage: LanguageModelUsage | undefined) => void
            const totalUsage = new Promise<LanguageModelUsage | undefined>(
              (resolve) => {
                resolveUsage = resolve
              },
            )
            let enqueuedJobId: string | undefined

            const stream = createUIMessageStream<UIMessage>({
              onFinish,
              onError,
              execute: async ({ writer }) => {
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

                try {
                  const enqueueResponse = await fetchJson<{
                    readonly ok: boolean
                    readonly job: {
                      readonly id: string
                    }
                  }>({
                    url: `${serverUrl}/agents/agent/jobs`,
                    init: {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                      },
                      body: JSON.stringify({
                        jobId: requestId,
                        lane: 'collect',
                        stream: sessionStream,
                        runId: requestId,
                        supervisorSessionId: requestId,
                        problem: buildReceiptProblem({
                          userText,
                          threadId,
                        }),
                        config: {
                          maxIterations: 4,
                          maxToolOutputChars: 4_000,
                          memoryScope: `app-chat/${threadId}`,
                          workspace: '.',
                        },
                      }),
                      signal: abortSignal,
                    },
                  })

                  enqueuedJobId = enqueueResponse.job.id
                  if (abortSignal) {
                    abortSignal.addEventListener(
                      'abort',
                      () => {
                        if (enqueuedJobId) {
                          abortReceiptJob({
                            serverUrl,
                            jobId: enqueuedJobId,
                          })
                        }
                      },
                      { once: true },
                    )
                  }

                  const settledJob = await waitForReceiptJob({
                    serverUrl,
                    initialJobId: enqueuedJobId,
                    abortSignal,
                  })

                  const finalStatus = settledJob.status
                  const finalResponse = settledJob.result?.finalResponse?.trim()

                  if (finalStatus !== 'completed') {
                    throw new Error(
                      settledJob.lastError
                      || finalResponse
                      || `Receipt job ended with status ${finalStatus}`,
                    )
                  }

                  if (!finalResponse) {
                    throw new Error('Receipt job completed without a final response')
                  }

                  writer.write({
                    type: 'text-start',
                    id: textPartId,
                  })
                  writer.write({
                    type: 'text-delta',
                    id: textPartId,
                    delta: finalResponse,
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
                      completedAt: Date.now(),
                    },
                  })
                } catch (error) {
                  resolveUsage(undefined)
                  throw error
                }
              },
            })

            return {
              response: createUIMessageStreamResponse({
                headers,
                stream,
                consumeSseStream,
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
  })
}

export const __receiptChatInternals = {
  buildReceiptProblem,
  waitForReceiptJob,
  resolveReceiptServerUrl,
  MAX_JOB_WAIT_TIMEOUT_MS,
}
