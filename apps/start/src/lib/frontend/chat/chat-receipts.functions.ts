import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

const ChatReceiptViewerInputSchema = z.object({
  threadId: z.string().trim().min(1),
  selectedStream: z.string().trim().min(1).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  limit: z.number().int().min(1).max(1000).optional(),
  depth: z.number().int().min(1).max(3).optional(),
})

export type ChatReceiptViewerInput = z.infer<typeof ChatReceiptViewerInputSchema>

export type ChatReceiptViewerRecord = {
  readonly hash: string
  readonly type: string
  readonly summary: string
  readonly ts: number
  readonly globalSeq: number
  readonly streamSeq: number
  readonly rawJson: string
}

export type ChatReceiptViewerStream = {
  readonly name: string
  readonly receiptCount: number
  readonly updatedAt: number
  readonly category: string
}

export type ChatReceiptViewerData = {
  readonly threadId: string
  readonly title?: string
  readonly sessionStream: string
  readonly selectedStream: string
  readonly generationStatus: string
  readonly latestRunId?: string
  readonly boundObjectiveId?: string
  readonly order: 'asc' | 'desc'
  readonly limit: number
  readonly depth: number
  readonly totalReceiptCount: number
  readonly streams: readonly ChatReceiptViewerStream[]
  readonly records: readonly ChatReceiptViewerRecord[]
  readonly timeline: readonly {
    readonly label: string
    readonly count: number
  }[]
}

export const getChatReceiptViewerData = createServerFn({ method: 'POST' })
  .inputValidator((input: unknown) => ChatReceiptViewerInputSchema.parse(input))
  .handler(async ({ data }) => {
    const { getChatReceiptViewerDataAction } = await import(
      './chat-receipts.server'
    )
    return getChatReceiptViewerDataAction(data)
  })
