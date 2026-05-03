import type { UIMessage } from 'ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { __receiptChatInternals } from './receipt-chat.service'

const restoreEnv = (key: string, value: string | undefined): void => {
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
}

describe('ReceiptChatService internals', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('detects simple EC2 inventory requests for the deterministic fast path', () => {
    expect(
      __receiptChatInternals.shouldUseAwsEc2InventoryFastPath(
        'show me list of ec2',
      ),
    ).toBe(true)
    expect(
      __receiptChatInternals.shouldUseAwsEc2InventoryFastPath(
        'describe instances in us-east-1',
      ),
    ).toBe(true)
    expect(
      __receiptChatInternals.shouldUseAwsEc2InventoryFastPath(
        'what is ec2 and how does it work?',
      ),
    ).toBe(false)
  })

  it('detects simple S3 inventory requests for the deterministic fast path', () => {
    expect(
      __receiptChatInternals.shouldUseAwsS3InventoryFastPath(
        'show me list of s3 in a table',
      ),
    ).toBe(true)
    expect(
      __receiptChatInternals.shouldUseAwsS3InventoryFastPath('list buckets'),
    ).toBe(true)
    expect(
      __receiptChatInternals.shouldUseAwsS3InventoryFastPath(
        'what is s3 used for?',
      ),
    ).toBe(false)
  })

  it('parses model decisions for chat-layer responses', () => {
    expect(
      __receiptChatInternals.parseChatLayerModelDecision(
        '{"route":"chat","answer":"Hello. What can I help with?"}',
      ),
    ).toEqual({
      route: 'chat',
      answer: 'Hello. What can I help with?',
    })
    expect(
      __receiptChatInternals.parseChatLayerModelDecision(
        '```json\n{"route":"chat","answer":"Sure."}\n```',
      ),
    ).toEqual({
      route: 'chat',
      answer: 'Sure.',
    })
  })

  it('parses model decisions that route work to Factory', () => {
    expect(
      __receiptChatInternals.parseChatLayerModelDecision('{"route":"factory"}'),
    ).toEqual({ route: 'factory' })
    expect(
      __receiptChatInternals.parseChatLayerModelDecision(
        '{"route":"chat","answer":""}',
      ),
    ).toBeUndefined()
    expect(
      __receiptChatInternals.parseChatLayerModelDecision(
        'AWS costs are usually driven by compute and data transfer.',
      ),
    ).toBeUndefined()
  })

  it('formats inventory rows as a Markdown table with escaped cells', () => {
    const markdown = __receiptChatInternals.formatInventoryRowsMarkdown({
      intro: 'Here’s the EC2 instance list found in **us-east-1** using profile **default**. Total: **1**',
      empty: 'No EC2 instances found.',
      rows: [
        {
          InstanceId: 'i-123',
          Name: 'api | primary',
          State: 'running',
          InstanceType: 't3.micro',
          AZ: 'us-east-1a',
          PrivateIp: '10.0.0.1',
          PublicIp: null,
          LaunchTime: '2026-04-21T01:02:03+00:00',
        },
      ],
    })

    expect(markdown).toContain(
      'Here’s the EC2 instance list found in **us-east-1** using profile **default**. Total: **1**',
    )
    expect(markdown).toContain(
      '| InstanceId | Name | State | InstanceType | AZ | PrivateIp | PublicIp | LaunchTime |',
    )
    expect(markdown).toContain(
      '| i-123 | api \\| primary | running | t3.micro | us-east-1a | 10.0.0.1 | - | 2026-04-21T01:02:03+00:00 |',
    )
  })

  it('returns the configured empty inventory message when no rows are present', () => {
    const markdown = __receiptChatInternals.formatInventoryRowsMarkdown({
      intro: 'Here’s the S3 bucket list. Total: **0**',
      empty: 'No S3 buckets found.',
      rows: [],
    })

    expect(markdown).toBe('No S3 buckets found.')
  })

  it('warns the Receipt agent away from Factory work for read-only inventory', () => {
    expect(
      __receiptChatInternals.buildReceiptProblem({
        threadId: 'thread-test',
        userText: 'show me list of ec2',
      }),
    ).toContain('do not start Factory objectives')
  })

  it('adds Mermaid authoring guidance for explicit diagram requests', () => {
    const problem = __receiptChatInternals.buildReceiptProblem({
      threadId: 'thread-test',
      userText: 'Create a mermaid flowchart for our AWS request path',
    })

    expect(problem).toContain('include at least one fenced ```mermaid block')
    expect(problem).toContain(
      'follow the diagram with a short plain-language explanation',
    )
  })

  it('does not force Mermaid output for normal text-only requests', () => {
    const problem = __receiptChatInternals.buildReceiptProblem({
      threadId: 'thread-test',
      userText: 'Summarize the deployment plan in a few bullets',
    })

    expect(problem).not.toContain('```mermaid')
  })

  it('routes plain Mermaid authoring requests through the direct model path', () => {
    expect(
      __receiptChatInternals.shouldUseDirectModelMermaidPath(
        'Create a mermaid flowchart of the user signup flow',
      ),
    ).toBe(true)
  })

  it('keeps repo-aware diagram requests on the Receipt investigation path', () => {
    expect(
      __receiptChatInternals.shouldUseDirectModelMermaidPath(
        'Inspect the repo and create a mermaid architecture diagram',
      ),
    ).toBe(false)
  })

  it('keeps cloud metric chart requests on the Receipt investigation path', () => {
    expect(
      __receiptChatInternals.shouldUseDirectModelMermaidPath(
        'chart CloudWatch CPU for ECS',
      ),
    ).toBe(false)
  })

  it('preserves additional chat instructions in the Receipt problem', () => {
    const problem = __receiptChatInternals.buildReceiptProblem({
      threadId: 'thread-test',
      userText: 'Show me the latest run status',
      systemPrompt: 'Keep responses concise and operator-focused.',
    })

    expect(problem).toContain('Additional chat instructions:')
    expect(problem).toContain('Keep responses concise and operator-focused.')
  })

  it('includes recent visible app context for short follow-up turns', () => {
    const messages: UIMessage[] = [
      {
        id: 'user-1',
        role: 'user',
        parts: [{ type: 'text', text: 'tell me something hidden about AWS' }],
      },
      {
        id: 'assistant-1',
        role: 'assistant',
        parts: [
          {
            type: 'text',
            text: [
              'Hidden fact: S3 public exposure is clean.',
              '',
              'Next step:',
              '- Cost leak check: unused EBS volumes, idle NAT Gateways, old snapshots.',
              '- Security oddities: IAM users with old access keys, roles with AdministratorAccess, permissive security groups.',
              '- Resilience gaps: unencrypted RDS/EBS, missing backups, single-AZ critical services.',
            ].join('\n'),
          },
        ],
      },
      {
        id: 'user-2',
        role: 'user',
        parts: [{ type: 'text', text: 'do all 3 from next step' }],
      },
    ]

    const problem = __receiptChatInternals.buildReceiptProblem({
      threadId: 'thread-test',
      userText: 'do all 3 from next step',
      messages,
    })
    const beforeLatestRequest = problem.split('\nUser request:\n')[0] ?? ''

    expect(problem).toContain('Recent app chat context, oldest to newest:')
    expect(problem).toContain('Cost leak check')
    expect(problem).toContain('Security oddities')
    expect(problem).toContain('Resilience gaps')
    expect(beforeLatestRequest).not.toContain('do all 3 from next step')
    expect(problem.endsWith('do all 3 from next step')).toBe(true)
  })

  it('includes the bound objective in Receipt prompts for follow-up turns', () => {
    const problem = __receiptChatInternals.buildReceiptProblem({
      threadId: 'thread-test',
      objectiveId: 'objective_cost_audit',
      userText: 'continue',
    })

    expect(problem).toContain('Thread: thread-test')
    expect(problem).toContain('Bound objective: objective_cost_audit')
    expect(problem.endsWith('continue')).toBe(true)
  })

  it('defaults /api/chat Factory runs to the generalist profile without UI profile input', () => {
    const originalProfile = process.env.RECEIPT_APP_CHAT_PROFILE_ID
    const originalFallbackProfile = process.env.RECEIPT_FACTORY_CHAT_PROFILE_ID
    delete process.env.RECEIPT_APP_CHAT_PROFILE_ID
    delete process.env.RECEIPT_FACTORY_CHAT_PROFILE_ID

    try {
      expect(__receiptChatInternals.resolveReceiptFactoryProfileId()).toBe(
        'generalist',
      )
    } finally {
      restoreEnv('RECEIPT_APP_CHAT_PROFILE_ID', originalProfile)
      restoreEnv('RECEIPT_FACTORY_CHAT_PROFILE_ID', originalFallbackProfile)
    }
  })

  it('lets Factory resolve chat memory from the effective objective context', () => {
    expect(__receiptChatInternals.resolveReceiptFactoryChatMemoryScope()).toBe(
      'factory-chat:auto',
    )
  })

  it('builds objective-bound Factory chat jobs with auto memory scope', () => {
    const payload = __receiptChatInternals.buildReceiptFactoryChatJobPayload({
      requestId: 'run-follow-up',
      sessionStream: 'session-follow-up',
      factoryProfileId: 'operator',
      threadId: 'thread-follow-up',
      userId: 'user-follow-up',
      organizationId: 'org-follow-up',
      objectiveId: 'objective-cost-audit',
      userText: 'do all 3 from next step',
      messages: [
        {
          id: 'user-1',
          role: 'user',
          parts: [{ type: 'text', text: 'tell me something hidden about AWS' }],
        },
        {
          id: 'assistant-1',
          role: 'assistant',
          parts: [
            {
              type: 'text',
              text: 'Next step: Cost leak check, security oddities, resilience gaps.',
            },
          ],
        },
      ],
    })

    expect(payload).toMatchObject({
      jobId: 'run-follow-up',
      lane: 'chat',
      sessionKey: 'factory-chat:session-follow-up',
      stream: 'session-follow-up',
      profileId: 'operator',
      chatId: 'thread-follow-up',
      objectiveId: 'objective-cost-audit',
      config: {
        memoryScope: 'factory-chat:auto',
      },
    })
    expect(payload.problem).toContain('Bound objective: objective-cost-audit')
    expect(payload.problem).toContain('Next step: Cost leak check')
  })

  it('formats Factory handoff progress as user-safe status text', () => {
    expect(
      __receiptChatInternals.formatReceiptProgressEvent({
        type: 'tool.called',
        runId: 'run-1',
        iteration: 1,
        tool: 'profile.handoff',
        input: {
          profileId: 'infrastructure',
        },
        summary: 'Queued infrastructure profile handoff.',
      }),
    ).toBe('Handing off to infrastructure.')

    expect(
      __receiptChatInternals.formatReceiptProgressEvent({
        type: 'response.finalized',
        runId: 'run-1',
        content: 'Continuing automatically as run_next.',
      }),
    ).toBeUndefined()

    expect(
      __receiptChatInternals.formatReceiptProgressEvent({
        type: 'run.status',
        runId: 'run-1',
        status: 'completed',
        note: 'chat turn completed from /api/chat',
      }),
    ).toBeUndefined()

    expect(
      __receiptChatInternals.formatReceiptProgressEvent({
        type: 'thread.bound',
        runId: 'run-1',
        objectiveId: 'objective_ui',
        created: true,
      }),
    ).toBe('Factory created objective objective_ui.')

    expect(
      __receiptChatInternals.formatReceiptProgressEvent({
        type: 'objective.handoff',
        runId: 'run_objective_handoff_objective_ui_handoff_1',
        objectiveId: 'objective_ui',
        title: 'Handoff UI',
        status: 'completed',
        summary: 'Final report is ready.',
      }),
    ).toBe('Factory objective completed: Final report is ready.')
  })

  it('summarizes Factory objective live progress for chat handoff status', () => {
    expect(
      __receiptChatInternals.summarizeReceiptFactoryObjectiveProgress({
        objectiveId: 'objective-ui',
        status: 'running',
        phase: 'agent_running',
        eventType: 'computer.codex.running',
        summary: 'Codex is running inside the computer.',
        active: true,
      }),
    ).toBe('Codex is running inside the computer.')

    expect(
      __receiptChatInternals.summarizeReceiptFactoryObjectiveProgress({
        objectiveId: 'objective-ui',
        status: 'stalled',
        summary: 'Running command: aws ec2 describe-vpcs',
        active: false,
      }),
    ).toBe('Factory objective appears stalled: Running command: aws ec2 describe-vpcs')

    expect(
      __receiptChatInternals.summarizeReceiptFactoryObjectiveProgress({
        objectiveId: 'objective-ui',
        status: 'blocked',
        summary: 'AWS denied events:ListRules, so schedule evidence is incomplete.',
        active: false,
      }),
    ).toBe(
      'Factory objective blocked: AWS denied events:ListRules, so schedule evidence is incomplete.',
    )

    expect(
      __receiptChatInternals.summarizeReceiptFactoryObjectiveProgress({
        objectiveId: 'objective-ui',
        status: 'completed',
        summary: 'Network topology diagram is ready.',
        active: false,
      }),
    ).toBe('Factory objective completed: Network topology diagram is ready.')

    expect(
      __receiptChatInternals.receiptProgressTone({
        id: 'objective-ui',
        status: 'blocked',
      }),
    ).toBe('error')

    expect(
      __receiptChatInternals.formatReceiptObjectiveHeartbeat({
        summary: 'Codex is running inside the computer.',
        elapsedMs: 65_000,
      }),
    ).toBe('Still working (1m 05s): Codex is running inside the computer.')
  })

  it('formats Factory lifecycle receipts instead of leaking raw event names', () => {
    expect(
      __receiptChatInternals.formatReceiptProgressEvent({
        type: 'objective.execution.updated',
        objectiveId: 'objective-ui',
      }),
    ).toBe('Factory execution environment updated.')

    expect(
      __receiptChatInternals.formatReceiptProgressEvent({
        type: 'task.ready',
        objectiveId: 'objective-ui',
        taskId: 'task_01',
      }),
    ).toBe('Factory task task_01 is ready.')

    expect(
      __receiptChatInternals.formatReceiptProgressEvent({
        type: 'candidate.created',
        objectiveId: 'objective-ui',
        candidate: {
          taskId: 'task_01',
          candidateId: 'task_01_candidate_01',
        },
      }),
    ).toBe('Factory started a candidate for task_01.')

    expect(
      __receiptChatInternals.formatReceiptProgressEvent({
        type: 'task.dispatched',
        objectiveId: 'objective-ui',
        taskId: 'task_01',
      }),
    ).toBe('Factory dispatched task_01.')
  })

  it('formats Receipt runtime failures as assistant-visible responses', () => {
    const response = __receiptChatInternals.formatReceiptJobFailureResponse({
      id: 'job-failed',
      status: 'failed',
      result: {
        failure: {
          message: 'structured model call (iteration 13) timed out after 60000ms',
        },
      },
    })

    expect(response).toContain('Receipt stopped before completing this response.')
    expect(response).toContain('Status: failed.')
    expect(response).toContain(
      'Reason: structured model call (iteration 13) timed out after 60000ms',
    )
  })

  it('reconnects when Receipt wait loses a transient socket connection', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(
        new Error(
          'The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()',
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'job-1',
            status: 'completed',
            result: {
              finalResponse: 'Done.',
            },
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
            },
          },
        ),
      )
    vi.stubGlobal('fetch', fetchMock)
    const progress: string[] = []

    const job = await __receiptChatInternals.waitForReceiptJob({
      serverUrl: 'http://receipt.local',
      initialJobId: 'job-1',
      reconnectDelayMs: 0,
      onProgress: (summary) => progress.push(summary),
    })

    expect(job.status).toBe('completed')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(progress).toContain(
      'Receipt runtime connection interrupted; reconnecting to the job.',
    )
  })

  it('does not count long-running wait polls as continuation hops', async () => {
    const runningJob = {
      id: 'job-1',
      status: 'running',
    }
    const completedJob = {
      id: 'job-1',
      status: 'completed',
      result: {
        finalResponse: 'Done after polling.',
      },
    }
    const fetchMock = vi.fn<typeof fetch>()
    for (let index = 0; index < 12; index += 1) {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(runningJob), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
          },
        }),
      )
    }
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(completedJob), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const job = await __receiptChatInternals.waitForReceiptJob({
      serverUrl: 'http://receipt.local',
      initialJobId: 'job-1',
      reconnectDelayMs: 0,
    })

    expect(job.status).toBe('completed')
    expect(job.result?.finalResponse).toBe('Done after polling.')
    expect(fetchMock).toHaveBeenCalledTimes(13)
  })

  it('follows profile handoff continuation jobs instead of returning the handoff message', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'job-generalist',
            status: 'completed',
            result: {
              finalResponse: 'Handing this over to infrastructure.',
              followUpJobId: 'job-infrastructure',
              followUpRunId: 'run-infrastructure',
            },
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'job-infrastructure',
            status: 'completed',
            result: {
              finalResponse: 'Infrastructure audit complete.',
            },
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
            },
          },
        ),
      )
    vi.stubGlobal('fetch', fetchMock)

    const job = await __receiptChatInternals.waitForReceiptJob({
      serverUrl: 'http://receipt.local',
      initialJobId: 'job-generalist',
      reconnectDelayMs: 0,
    })

    expect(job.id).toBe('job-infrastructure')
    expect(job.result?.finalResponse).toBe('Infrastructure audit complete.')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('resolves final text from a completed Codex child wrapper job', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 'job-child',
          status: 'completed',
          result: {
            status: 'completed',
            summary: 'Full billing report from the Codex child.',
            lastMessage: 'Full billing report with the complete Markdown table.',
          },
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
          },
        },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const finalResponse =
      await __receiptChatInternals.resolveReceiptFinalResponse({
        serverUrl: 'http://receipt.local',
        job: {
          id: 'job-parent',
          status: 'completed',
          result: {
            note: 'codex child job-child completed',
            finalResponse: '...only the clipped tail rendered here.',
          },
        },
      })

    expect(finalResponse).toBe(
      'Full billing report with the complete Markdown table.',
    )
    expect(fetchMock).toHaveBeenCalledWith(
      'http://receipt.local/jobs/job-child',
      { signal: undefined },
    )
  })
})
