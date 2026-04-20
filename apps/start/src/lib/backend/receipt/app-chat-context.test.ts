import { describe, expect, it } from 'vitest'
import {
  APP_CHAT_PROFILE_ID,
  appChatSessionStreamFromStream,
  isAppChatSessionStream,
  parseAppChatSessionStream,
  projectAppChatContextFromReceipts,
} from '../../../../../../packages/receipt-app/src/agents/app/chat-context'

describe('app chat context projection', () => {
  it('parses app chat session streams', () => {
    const sessionStream = 'apps/start/repo123/app-chat/sessions/thread-1'
    const runStream = `${sessionStream}/runs/run-1`

    expect(isAppChatSessionStream(sessionStream)).toBe(true)
    expect(isAppChatSessionStream(runStream)).toBe(false)
    expect(appChatSessionStreamFromStream(runStream)).toBe(sessionStream)
    expect(parseAppChatSessionStream(sessionStream)).toEqual({
      repoKey: 'repo123',
      chatId: 'thread-1',
      profileId: APP_CHAT_PROFILE_ID,
    })
  })

  it('projects one user and one assistant message from duplicated session/run receipts', () => {
    const sessionStream = 'apps/start/repo123/app-chat/sessions/thread-1'
    const runStream = `${sessionStream}/runs/run-1`
    const projection = projectAppChatContextFromReceipts({
      sessionStream,
      updatedAt: 1234,
      receipts: [
        {
          stream: sessionStream,
          ts: 10,
          hash: 'hash-user-session',
          globalSeq: 1,
          body: {
            type: 'problem.set',
            runId: 'run-1',
            problem: 'Need a receipt',
          },
        },
        {
          stream: runStream,
          ts: 10,
          hash: 'hash-user-run',
          globalSeq: 2,
          body: {
            type: 'problem.set',
            runId: 'run-1',
            problem: 'Need a receipt',
          },
        },
        {
          stream: sessionStream,
          ts: 20,
          hash: 'hash-assistant-session',
          globalSeq: 3,
          body: {
            type: 'response.finalized',
            runId: 'run-1',
            content: 'Here is the generated receipt.',
          },
        },
        {
          stream: runStream,
          ts: 20,
          hash: 'hash-assistant-run',
          globalSeq: 4,
          body: {
            type: 'response.finalized',
            runId: 'run-1',
            content: 'Here is the generated receipt.',
          },
        },
        {
          stream: sessionStream,
          ts: 21,
          hash: 'hash-status',
          globalSeq: 5,
          body: {
            type: 'run.status',
            runId: 'run-1',
            status: 'completed',
          },
        },
      ],
    })

    expect(projection).toMatchObject({
      chatId: 'thread-1',
      profileId: APP_CHAT_PROFILE_ID,
      updatedAt: 1234,
      source: {
        sessionStream,
        repoKey: 'repo123',
        lastGlobalSeq: 5,
      },
    })
    expect(projection?.conversation).toEqual([
      {
        role: 'user',
        text: 'Need a receipt',
        runId: 'run-1',
        ts: 10,
        refs: [
          expect.objectContaining({
            stream: sessionStream,
            eventType: 'problem.set',
          }),
        ],
      },
      {
        role: 'assistant',
        text: 'Here is the generated receipt.',
        runId: 'run-1',
        ts: 20,
        refs: [
          expect.objectContaining({
            stream: sessionStream,
            eventType: 'response.finalized',
          }),
        ],
      },
    ])
    expect(projection?.runs).toEqual([
      {
        runId: 'run-1',
        status: 'completed',
        firstTs: 10,
        updatedAt: 21,
        terminal: true,
      },
    ])
  })
})
