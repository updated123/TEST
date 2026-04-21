import { describe, expect, it } from 'vitest'
import {
  normalizeFinalAnswerForChat,
  recordsToMarkdownTable,
} from '@/lib/backend/receipt/chat-formatting'

describe('Receipt chat formatting', () => {
  it('normalizes AWS CLI ASCII tables into Markdown tables', () => {
    const normalized = normalizeFinalAnswerForChat(`
Here’s the S3 bucket list:

+----------------------------+----------------+
| CreationDate               | Name           |
+----------------------------+----------------+
| 2025-06-07T16:49:02+00:00 | logs-archive   |
| 2024-11-04T19:00:58+00:00 | cloudscore1    |
+----------------------------+----------------+
`)

    expect(normalized).toContain('| CreationDate | Name |')
    expect(normalized).toContain('| --- | --- |')
    expect(normalized).toContain('| 2025-06-07T16:49:02+00:00 | logs-archive |')
  })

  it('does not rewrite ASCII tables inside fenced code blocks', () => {
    const normalized = normalizeFinalAnswerForChat(`
\`\`\`
+---+---+
| A | B |
+---+---+
\`\`\`
`)

    expect(normalized).toContain('+---+---+')
    expect(normalized).not.toContain('| --- | --- |')
  })

  it('renders generic record arrays without service-specific formatters', () => {
    expect(
      recordsToMarkdownTable([
        { Name: 'logs | archive', CreationDate: '2025-06-07T16:49:02+00:00' },
      ]),
    ).toContain('| logs \\| archive | 2025-06-07T16:49:02+00:00 |')
  })

  it('normalizes raw JSON arrays into Markdown tables', () => {
    expect(
      normalizeFinalAnswerForChat(
        JSON.stringify([{ Name: 'cloudscore1', CreationDate: '2024-11-04' }]),
      ),
    ).toContain('| cloudscore1 | 2024-11-04 |')
  })
})
