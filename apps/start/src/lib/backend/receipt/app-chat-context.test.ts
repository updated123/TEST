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

  it('keeps automatic continuation notices out of projected conversation history', () => {
    const sessionStream = 'apps/start/repo123/app-chat/sessions/thread-1'
    const runStream = `${sessionStream}/runs/run-1`
    const projection = projectAppChatContextFromReceipts({
      sessionStream,
      receipts: [
        {
          stream: sessionStream,
          ts: 10,
          hash: 'hash-user',
          globalSeq: 1,
          body: {
            type: 'problem.set',
            runId: 'run-1',
            problem: 'Check billing for the last three months',
          },
        },
        {
          stream: sessionStream,
          ts: 20,
          hash: 'hash-continuation-final',
          globalSeq: 2,
          body: {
            type: 'response.finalized',
            runId: 'run-1',
            content:
              'Reached the current iteration slice. Continuing automatically as run_next with a 10-step budget.\n\nLive updates will continue on the follow-up run.',
          },
        },
        {
          stream: sessionStream,
          ts: 21,
          hash: 'hash-continued',
          globalSeq: 3,
          body: {
            type: 'run.continued',
            runId: 'run-1',
            agentId: 'orchestrator',
            nextRunId: 'run_next',
            nextJobId: 'job_next',
            previousMaxIterations: 4,
            nextMaxIterations: 10,
            continuationDepth: 1,
            summary:
              'Reached the current iteration slice. Continuing automatically as run_next with a 10-step budget.',
          },
        },
        {
          stream: sessionStream,
          ts: 30,
          hash: 'hash-final',
          globalSeq: 4,
          body: {
            type: 'response.finalized',
            runId: 'run_next',
            content: 'Billing for the last three months is available.',
          },
        },
        {
          stream: runStream,
          ts: 30,
          hash: 'hash-final-run',
          globalSeq: 5,
          body: {
            type: 'response.finalized',
            runId: 'run_next',
            content: 'Billing for the last three months is available.',
          },
        },
      ],
    })

    expect(projection?.conversation.map((message) => message.text)).toEqual([
      'Check billing for the last three months',
      'Billing for the last three months is available.',
    ])
  })

  it('does not let duplicated running receipts revive a terminal failed run', () => {
    const sessionStream = 'apps/start/repo123/app-chat/sessions/thread-1'
    const projection = projectAppChatContextFromReceipts({
      sessionStream,
      receipts: [
        {
          stream: sessionStream,
          ts: 10,
          hash: 'hash-running-1',
          globalSeq: 1,
          body: {
            type: 'run.status',
            runId: 'run-1',
            status: 'running',
          },
        },
        {
          stream: sessionStream,
          ts: 20,
          hash: 'hash-failed',
          globalSeq: 2,
          body: {
            type: 'run.status',
            runId: 'run-1',
            status: 'failed',
            note: 'structured model call timed out',
          },
        },
        {
          stream: sessionStream,
          ts: 30,
          hash: 'hash-running-2',
          globalSeq: 3,
          body: {
            type: 'run.status',
            runId: 'run-1',
            status: 'running',
          },
        },
      ],
    })

    expect(projection?.runs).toEqual([
      {
        runId: 'run-1',
        status: 'failed',
        firstTs: 10,
        updatedAt: 30,
        terminal: true,
      },
    ])
  })

  it('projects only the user request from Receipt supervisor prompts', () => {
    const sessionStream = 'apps/start/repo123/app-chat/sessions/thread-1'
    const projection = projectAppChatContextFromReceipts({
      sessionStream,
      receipts: [
        {
          stream: sessionStream,
          ts: 10,
          hash: 'hash-user',
          globalSeq: 1,
          body: {
            type: 'problem.set',
            runId: 'run-1',
            problem: [
              'You are handling a Receipt app chat turn.',
              'Use the real Receipt supervisor runtime.',
              'Thread: thread-1',
              '',
              'User request:',
              'What are the greatest mathematical conjectures still waiting to be proven?',
            ].join('\n'),
          },
        },
      ],
    })

    expect(projection?.conversation).toEqual([
      {
        role: 'user',
        text: 'What are the greatest mathematical conjectures still waiting to be proven?',
        runId: 'run-1',
        ts: 10,
        refs: [
          expect.objectContaining({
            stream: sessionStream,
            eventType: 'problem.set',
          }),
        ],
      },
    ])
  })
})
