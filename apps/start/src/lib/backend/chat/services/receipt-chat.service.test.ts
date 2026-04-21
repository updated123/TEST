import { afterEach, describe, expect, it, vi } from 'vitest'
import { __receiptChatInternals } from './receipt-chat.service'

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
