import { Effect } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import type { IncomingUserMessage } from '@/lib/backend/chat/domain/schemas'
import { makeAppendUserMessageOperation } from './append-user-message'

function makeUserMessage(id = 'msg-user-1'): IncomingUserMessage {
  return {
    id,
    role: 'user',
    parts: [{ type: 'text', text: 'hello' }],
  }
}

function makeThreadRow() {
  return {
    id: 'thread-db-1',
    threadId: 'thread-1',
    userId: 'user-1',
    branchVersion: 0,
    activeChildByParent: undefined,
  }
}

function makeAppendUserMessage(input: { insertError: unknown }) {
  type MockTransaction = {
    run: ReturnType<typeof vi.fn>
    mutate: {
      attachment: {
        update: ReturnType<typeof vi.fn>
      }
      message: {
        insert: ReturnType<typeof vi.fn>
      }
      thread: {
        update: ReturnType<typeof vi.fn>
      }
    }
  }
  type MockDatabase = {
    transaction: ReturnType<typeof vi.fn>
  }

  const tx = {
    run: vi
      .fn()
      .mockResolvedValueOnce(makeThreadRow())
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce([]),
    mutate: {
      attachment: {
        update: vi.fn(),
      },
      message: {
        insert: vi.fn().mockRejectedValue(input.insertError),
      },
      thread: {
        update: vi.fn(),
      },
    },
  } satisfies MockTransaction
  const db = {
    transaction: vi.fn((callback: (tx: MockTransaction) => Promise<void>) =>
      callback(tx),
    ),
  } satisfies MockDatabase
  const appendUserMessage = makeAppendUserMessageOperation({
    zeroDatabase: {
      getOrFail: Effect.succeed(db),
      withDatabase: (withDatabaseRun: (db: MockDatabase) => unknown) =>
        withDatabaseRun(db),
    } as never,
    attachmentRag: {
      linkAttachmentToThread: () => Effect.void,
    } as never,
  })

  return { appendUserMessage, tx }
}

describe('makeAppendUserMessageOperation', () => {
  it('surfaces non-duplicate insert failures instead of treating them as saved turns', async () => {
    const { appendUserMessage, tx } = makeAppendUserMessage({
      insertError: new Error('permission denied for table message'),
    })

    await expect(
      Effect.runPromise(
        appendUserMessage({
          threadDbId: 'thread-db-1',
          threadId: 'thread-1',
          message: makeUserMessage(),
          attachments: [],
          userId: 'user-1',
          model: 'openai/gpt-5-mini',
          reasoningEffort: 'medium',
          modelParams: { reasoningEffort: 'medium' },
          expectedBranchVersion: 0,
          requestId: 'req-1',
        }),
      ),
    ).rejects.toMatchObject({
      _tag: 'MessagePersistenceError',
      message: 'Failed to append user message',
    })
    expect(tx.mutate.thread.update).not.toHaveBeenCalled()
  })

  it('keeps duplicate-key retries idempotent', async () => {
    const duplicateError = new Error(
      'duplicate key value violates unique constraint "message_pkey"',
    )
    ;(duplicateError as { code?: string }).code = '23505'
    const { appendUserMessage } = makeAppendUserMessage({
      insertError: duplicateError,
    })

    await expect(
      Effect.runPromise(
        appendUserMessage({
          threadDbId: 'thread-db-1',
          threadId: 'thread-1',
          message: makeUserMessage(),
          attachments: [],
          userId: 'user-1',
          model: 'openai/gpt-5-mini',
          reasoningEffort: 'medium',
          modelParams: { reasoningEffort: 'medium' },
          expectedBranchVersion: 0,
          requestId: 'req-1',
        }),
      ),
    ).resolves.toMatchObject({
      id: 'msg-user-1',
      role: 'user',
    })
  })
})
