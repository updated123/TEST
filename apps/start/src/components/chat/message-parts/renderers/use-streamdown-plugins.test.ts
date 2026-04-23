import { describe, expect, it } from 'vitest'

import {
  containsMermaidFence,
  normalizeLooseMermaidBlocks,
} from './use-streamdown-plugins'

describe('containsMermaidFence', () => {
  it('detects fenced mermaid diagrams', () => {
    expect(containsMermaidFence('```mermaid\nflowchart TD\nA-->B\n```')).toBe(
      true,
    )
    expect(
      containsMermaidFence(
        '# Plan\n\n``` mermaid\nsequenceDiagram\nA->>B: sync\n```',
      ),
    ).toBe(true)
  })

  it('detects loose mermaid labels followed by a diagram directive', () => {
    expect(
      containsMermaidFence(
        'mermaid\nflowchart LR\nInternet --> SG\nSG --> Workload',
      ),
    ).toBe(true)
  })

  it('ignores plain code fences and prose mentions', () => {
    expect(containsMermaidFence('```ts\nconst x = 1\n```')).toBe(false)
    expect(containsMermaidFence('Use mermaid for a small diagram.')).toBe(false)
    expect(containsMermaidFence(undefined)).toBe(false)
  })

  it('normalizes loose mermaid blocks into fenced markdown blocks', () => {
    const normalized = normalizeLooseMermaidBlocks(
      [
        'Likely exposure path:',
        '',
        'mermaid',
        'flowchart LR',
        '  Internet((Internet)) --> SG[Security group]',
        '  SG --> Workload[Attached resource?]',
        '',
        'Next steps:',
        '- Confirm attached ENIs.',
      ].join('\n'),
    )

    expect(normalized).toContain(
      [
        '```mermaid',
        'flowchart LR',
        '  Internet((Internet)) --> SG[Security group]',
        '  SG --> Workload[Attached resource?]',
        '```',
      ].join('\n'),
    )
    expect(normalized).toContain('Next steps:')
  })
})
