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
        displayStatus: 'completed',
        firstTs: 10,
        updatedAt: 21,
        terminal: true,
        currentStep: expect.objectContaining({
          label: 'Completed',
          summary: 'Receipt completed the run.',
        }),
        steps: expect.any(Array),
        progress: expect.objectContaining({
          text: 'Receipt completed the run.',
          status: 'completed',
          updatedAt: 21,
        }),
      },
    ])
  })

  it('projects terminal objective handoffs appended to the app chat session', () => {
    const sessionStream = 'apps/start/repo123/app-chat/sessions/thread-1'
    const runId = 'run_objective_handoff_objective_123_handoff_1'
    const projection = projectAppChatContextFromReceipts({
      sessionStream,
      updatedAt: 5000,
      receipts: [
        {
          stream: sessionStream,
          ts: 10,
          hash: 'hash-user',
          globalSeq: 1,
          body: {
            type: 'problem.set',
            runId: 'run-original',
            problem: 'Run an audit',
          },
        },
        {
          stream: sessionStream,
          ts: 40,
          hash: 'hash-wrapper-final',
          globalSeq: 2,
          body: {
            type: 'response.finalized',
            runId: 'run-original',
            content: [
              'Tracking Factory objective `objective_123`: Infrastructure audit.',
              '',
              'Controller is reconciling the objective handoff before the next pass.',
              '',
              'Live progress and the final report should come from the Receipt objective projection, not another chat polling loop.',
            ].join('\n'),
          },
        },
        {
          stream: sessionStream,
          ts: 41,
          hash: 'hash-objective-problem',
          globalSeq: 3,
          body: {
            type: 'problem.set',
            runId,
            problem: 'Objective handoff for Infrastructure audit',
          },
        },
        {
          stream: sessionStream,
          ts: 42,
          hash: 'hash-objective-bound',
          globalSeq: 4,
          body: {
            type: 'thread.bound',
            runId,
            objectiveId: 'objective_123',
            chatId: 'thread-1',
            reason: 'dispatch_update',
          },
        },
        {
          stream: sessionStream,
          ts: 43,
          hash: 'hash-objective-handoff',
          globalSeq: 5,
          body: {
            type: 'objective.handoff',
            runId,
            objectiveId: 'objective_123',
            title: 'Infrastructure audit',
            status: 'completed',
            summary: 'Top 10 findings are ready.',
            renderedBody: '## Infrastructure audit\n\nTop 10 findings are ready.',
            handoffKey: 'handoff_1',
            sourceUpdatedAt: 42,
          },
        },
        {
          stream: sessionStream,
          ts: 44,
          hash: 'hash-objective-final',
          globalSeq: 6,
          body: {
            type: 'response.finalized',
            runId,
            content: '## Infrastructure audit\n\nTop 10 findings are ready.',
          },
        },
        {
          stream: sessionStream,
          ts: 45,
          hash: 'hash-objective-status',
          globalSeq: 7,
          body: {
            type: 'run.status',
            runId,
            status: 'completed',
            note: 'objective completed handoff',
          },
        },
      ],
    })

    expect(projection?.conversation.map((message) => ({
      role: message.role,
      text: message.text,
      runId: message.runId,
    }))).toEqual([
      {
        role: 'user',
        text: 'Run an audit',
        runId: 'run-original',
      },
      {
        role: 'assistant',
        text: '## Infrastructure audit\n\nTop 10 findings are ready.',
        runId,
      },
    ])
    expect(projection?.runs.find((run) => run.runId === runId)).toMatchObject({
      status: 'completed',
      displayStatus: 'completed',
      terminal: true,
    })
    expect(projection?.runs.find((run) => run.runId === runId)?.steps.map((step) => step.summary)).toEqual([
      'Tracking Factory objective objective_123.',
      'Factory objective complete: Top 10 findings are ready.',
    ])
  })

  it('keeps chat-to-Factory handoff visible before the objective report is ready', () => {
    const sessionStream = 'apps/start/repo123/app-chat/sessions/thread-1'
    const projection = projectAppChatContextFromReceipts({
      sessionStream,
      updatedAt: 5000,
      receipts: [
        {
          stream: sessionStream,
          ts: 10,
          hash: 'hash-user',
          globalSeq: 1,
          body: {
            type: 'problem.set',
            runId: 'run-original',
            problem: 'Fix the handoff UI',
          },
        },
        {
          stream: sessionStream,
          ts: 20,
          hash: 'hash-bound',
          globalSeq: 2,
          body: {
            type: 'thread.bound',
            runId: 'run-original',
            objectiveId: 'objective_ui',
            chatId: 'thread-1',
            reason: 'dispatch_create',
            created: true,
          },
        },
      ],
    })

    expect(projection?.bindings.objectiveId).toBe('objective_ui')
    expect(projection?.runs[0]?.displayStatus).toBe('queued')
    expect(projection?.runs[0]?.currentStep).toMatchObject({
      label: 'Factory Created',
      summary: 'Created Factory objective objective_ui.',
      state: 'running',
    })
  })

  it('projects objective handoff output even before response.finalized mirror arrives', () => {
    const sessionStream = 'apps/start/repo123/app-chat/sessions/thread-1'
    const runId = 'run_objective_handoff_objective_123_handoff_1'
    const projection = projectAppChatContextFromReceipts({
      sessionStream,
      updatedAt: 5000,
      receipts: [
        {
          stream: sessionStream,
          ts: 10,
          hash: 'hash-user',
          globalSeq: 1,
          body: {
            type: 'problem.set',
            runId: 'run-original',
            problem: 'Run an audit',
          },
        },
        {
          stream: sessionStream,
          ts: 40,
          hash: 'hash-objective-problem',
          globalSeq: 2,
          body: {
            type: 'problem.set',
            runId,
            problem: 'Objective handoff for Infrastructure audit',
          },
        },
        {
          stream: sessionStream,
          ts: 41,
          hash: 'hash-objective-bound',
          globalSeq: 3,
          body: {
            type: 'thread.bound',
            runId,
            objectiveId: 'objective_123',
            chatId: 'thread-1',
            reason: 'dispatch_update',
          },
        },
        {
          stream: sessionStream,
          ts: 42,
          hash: 'hash-objective-handoff',
          globalSeq: 4,
          body: {
            type: 'objective.handoff',
            runId,
            objectiveId: 'objective_123',
            title: 'Infrastructure audit',
            status: 'completed',
            summary: 'Top 10 findings are ready.',
            renderedBody: '## Infrastructure audit\n\nTop 10 findings are ready.',
            handoffKey: 'handoff_1',
            sourceUpdatedAt: 42,
          },
        },
        {
          stream: sessionStream,
          ts: 43,
          hash: 'hash-objective-status',
          globalSeq: 5,
          body: {
            type: 'run.status',
            runId,
            status: 'completed',
            note: 'objective completed handoff',
          },
        },
      ],
    })

    expect(projection?.conversation.map((message) => ({
      role: message.role,
      text: message.text,
      runId: message.runId,
    }))).toEqual([
      {
        role: 'user',
        text: 'Run an audit',
        runId: 'run-original',
      },
      {
        role: 'assistant',
        text: '## Infrastructure audit\n\nTop 10 findings are ready.',
        runId,
      },
    ])
    expect(projection?.bindings.objectiveId).toBe('objective_123')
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
        displayStatus: 'failed',
        firstTs: 10,
        updatedAt: 30,
        terminal: true,
        currentStep: expect.objectContaining({
          label: 'Failed',
          summary: 'structured model call timed out',
        }),
        steps: expect.any(Array),
        progress: expect.objectContaining({
          text: 'structured model call timed out',
          status: 'failed',
          updatedAt: 20,
        }),
      },
    ])
  })

  it('projects sanitized runtime activity without raw thoughts or AWS payloads', () => {
    const sessionStream = 'apps/start/repo123/app-chat/sessions/thread-1'
    const projection = projectAppChatContextFromReceipts({
      sessionStream,
      updatedAt: 80,
      receipts: [
        {
          stream: sessionStream,
          ts: 10,
          hash: 'hash-running',
          globalSeq: 1,
          body: {
            type: 'run.status',
            runId: 'run-1',
            status: 'running',
            note: 'Receipt queued job job_abc123.',
          },
        },
        {
          stream: sessionStream,
          ts: 20,
          hash: 'hash-thought',
          globalSeq: 2,
          body: {
            type: 'thought.logged',
            runId: 'run-1',
            iteration: 1,
            content:
              'Raw private chain with arn:aws:iam::123456789012:user/example',
          },
        },
        {
          stream: sessionStream,
          ts: 30,
          hash: 'hash-tool-called',
          globalSeq: 3,
          body: {
            type: 'tool.called',
            runId: 'run-1',
            iteration: 1,
            tool: 'shell',
            input: {
              command:
                'aws sts get-caller-identity && aws ec2 describe-instances --region us-east-1',
            },
            summary:
              'Running command: aws sts get-caller-identity for account 123456789012',
          },
        },
        {
          stream: sessionStream,
          ts: 40,
          hash: 'hash-tool-observed',
          globalSeq: 4,
          body: {
            type: 'tool.observed',
            runId: 'run-1',
            iteration: 1,
            tool: 'shell',
            output:
              '{"Account":"123456789012","Arn":"arn:aws:iam::123456789012:user/example","Reservations":[{"Instances":[{"InstanceId":"i-abc"}]}]}',
            truncated: false,
          },
        },
        {
          stream: sessionStream,
          ts: 50,
          hash: 'hash-progress',
          globalSeq: 5,
          body: {
            type: 'run.status',
            runId: 'run-1',
            status: 'running',
            note: 'Command completed: aws ec2 describe-instances --region us-east-1',
          },
        },
      ],
    })

    const run = projection?.runs[0]
    expect(run?.displayStatus).toBe('running')
    expect(run?.currentStep?.summary).toBe('Listed EC2 instances in us-east-1.')
    expect(run?.steps.map((step) => step.summary)).toEqual([
      'Receipt queued the run.',
      'Reasoning through the next action.',
      'Checked AWS account scope.',
      'Collected AWS evidence.',
      'Listed EC2 instances in us-east-1.',
    ])
    const serializedSteps = JSON.stringify(run?.steps)
    expect(serializedSteps).not.toContain('Raw private chain')
    expect(serializedSteps).not.toContain('123456789012')
    expect(serializedSteps).not.toContain('arn:aws')
    expect(serializedSteps).not.toContain('describe-instances --region')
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

  it('projects profile handoff progress with goal and queued job context', () => {
    const sessionStream = 'apps/start/repo123/app-chat/sessions/thread-1'
    const projection = projectAppChatContextFromReceipts({
      sessionStream,
      receipts: [
        {
          stream: sessionStream,
          ts: 8,
          hash: 'hash-tool-start',
          globalSeq: 1,
          body: {
            type: 'tool.called',
            runId: 'run-1',
            iteration: 1,
            tool: 'profile.handoff',
            input: {
              profileId: 'software',
            },
            summary: 'Queued software profile handoff.',
          },
        },
        {
          stream: sessionStream,
          ts: 10,
          hash: 'hash-handoff',
          globalSeq: 2,
          body: {
            type: 'profile.handoff',
            runId: 'run-1',
            fromProfileId: 'generalist',
            toProfileId: 'software',
            reason: 'Software owns UI fixes.',
            goal: 'Remove hardcoded tiles from chat home page.',
            currentState: 'The request was received in chat.',
            doneWhen: 'The hardcoded tiles are gone.',
            nextRunId: 'run-software',
            nextJobId: 'job-software',
          },
        },
        {
          stream: sessionStream,
          ts: 12,
          hash: 'hash-continuation-final',
          globalSeq: 3,
          body: {
            type: 'response.finalized',
            runId: 'run-1',
            content:
              'Reached the current iteration slice. Continuing automatically as run-software with a 10-step budget.',
          },
        },
        {
          stream: sessionStream,
          ts: 13,
          hash: 'hash-completed',
          globalSeq: 4,
          body: {
            type: 'run.status',
            runId: 'run-1',
            status: 'completed',
            note: 'chat turn completed from /api/chat',
          },
        },
      ],
    })

    expect(projection?.runs[0]?.steps.map((step) => `${step.label}:${step.summary}`)).toEqual([
      'Handoff:Handed off to software; for Remove hardcoded tiles from chat home page; queued job job-software.',
    ])
    expect(projection?.runs[0]?.currentStep).toMatchObject({
      label: 'Handoff',
      summary:
        'Handed off to software; for Remove hardcoded tiles from chat home page; queued job job-software.',
      state: 'running',
      jobId: 'job-software',
    })
  })

  it('projects durable thinking, delegation, and child progress receipts', () => {
    const sessionStream = 'apps/start/repo123/app-chat/sessions/thread-1'
    const projection = projectAppChatContextFromReceipts({
      sessionStream,
      updatedAt: 90,
      receipts: [
        {
          stream: sessionStream,
          ts: 10,
          hash: 'hash-context',
          globalSeq: 1,
          body: {
            type: 'context.pruned',
            runId: 'run-1',
            iteration: 2,
            mode: 'soft',
            before: 18000,
            after: 8500,
            note: 'soft trim applied',
          },
        },
        {
          stream: sessionStream,
          ts: 20,
          hash: 'hash-validation',
          globalSeq: 2,
          body: {
            type: 'validation.report',
            runId: 'run-1',
            iteration: 2,
            gate: 'model_json',
            ok: true,
            summary: 'native structured action parsed',
          },
        },
        {
          stream: sessionStream,
          ts: 30,
          hash: 'hash-tool-started',
          globalSeq: 3,
          body: {
            type: 'tool.called',
            runId: 'run-1',
            iteration: 2,
            tool: 'agent.delegate',
            input: {
              agentId: 'inspector',
            },
            summary: 'started',
          },
        },
        {
          stream: sessionStream,
          ts: 40,
          hash: 'hash-delegated',
          globalSeq: 4,
          body: {
            type: 'agent.delegated',
            runId: 'run-1',
            subJobId: 'job_child',
            delegatedTo: 'inspector',
            task: 'read-only audit',
            summary: 'Delegated read-only audit to inspector.',
          },
        },
        {
          stream: sessionStream,
          ts: 50,
          hash: 'hash-merged',
          globalSeq: 5,
          body: {
            type: 'subagent.merged',
            runId: 'run-1',
            subJobId: 'job_child',
            subRunId: 'run_child',
            task: 'read-only audit',
            summary: 'Inspector returned audit notes.',
          },
        },
      ],
    })

    expect(projection?.runs[0]?.steps.map((step) => step.summary)).toEqual([
      'soft trim applied (9,500 chars trimmed).',
      'native structured action parsed',
      'started',
      'Delegated read-only audit to inspector.',
      'Inspector returned audit notes.',
    ])
    expect(projection?.runs[0]?.currentStep).toEqual(
      expect.objectContaining({
        label: 'Merged',
        jobId: 'job_child',
      }),
    )
  })
})
