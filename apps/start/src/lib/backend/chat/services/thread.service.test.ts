import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveTitleGenerationModelId } from './thread.service'

describe('thread title generation model selection', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('defaults to the thread model when no explicit override is configured', () => {
    expect(
      resolveTitleGenerationModelId({
        threadModel: 'openai/gpt-5-mini',
      }),
    ).toBe('openai/gpt-5-mini')
  })

  it('prefers the explicit title generation override when configured', () => {
    vi.stubEnv('CHAT_TITLE_GENERATION_MODEL', 'anthropic/claude-3.5-haiku')

    expect(
      resolveTitleGenerationModelId({
        threadModel: 'openai/gpt-5-mini',
      }),
    ).toBe('anthropic/claude-3.5-haiku')
  })

  it('falls back to the legacy default only when no thread model exists', () => {
    expect(resolveTitleGenerationModelId()).toBe('meta/llama-4-maverick')
  })

  it('does not let ambient provider env keys change title model selection', () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-openai-key')
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key')

    expect(
      resolveTitleGenerationModelId({
        threadModel: 'openai/gpt-5-mini',
      }),
    ).toBe('openai/gpt-5-mini')
  })
})
