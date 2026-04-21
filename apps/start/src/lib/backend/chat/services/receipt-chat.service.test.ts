import { describe, expect, it } from 'vitest'
import { __receiptChatInternals } from './receipt-chat.service'

describe('ReceiptChatService internals', () => {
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

  it('formats EC2 results as a Markdown table with escaped cells', () => {
    const markdown = __receiptChatInternals.formatEc2InstancesMarkdown({
      options: {
        region: 'us-east-1',
        profile: 'default',
      },
      instances: [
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
      '| InstanceId | Name | State | Type | AZ | Private IP | Public IP | LaunchTime |',
    )
    expect(markdown).toContain(
      '| i-123 | api \\| primary | running | t3.micro | us-east-1a | 10.0.0.1 | - | 2026-04-21T01:02:03+00:00 |',
    )
  })

  it('formats S3 results as a Markdown table with escaped cells', () => {
    const markdown = __receiptChatInternals.formatS3BucketsMarkdown({
      options: {
        profile: 'default',
      },
      buckets: [
        {
          CreationDate: '2025-06-07T16:49:02+00:00',
          Name: 'logs | archive',
        },
      ],
    })

    expect(markdown).toContain(
      'Here’s the S3 bucket list using profile **default**. Total: **1**',
    )
    expect(markdown).toContain('| CreationDate | Name |')
    expect(markdown).toContain(
      '| 2025-06-07T16:49:02+00:00 | logs \\| archive |',
    )
  })

  it('warns the Receipt agent away from Factory work for read-only inventory', () => {
    expect(
      __receiptChatInternals.buildReceiptProblem({
        threadId: 'thread-test',
        userText: 'show me list of ec2',
      }),
    ).toContain('do not start Factory objectives')
  })
})
