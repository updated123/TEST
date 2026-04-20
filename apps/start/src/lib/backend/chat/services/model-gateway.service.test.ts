import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resolveRuntimeModel,
} from './model-gateway.service'

describe('model gateway runtime routing', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('keeps the gateway model id when no direct provider key is configured', () => {
    vi.stubEnv('OPENAI_API_KEY', '')

    expect(resolveRuntimeModel({ modelId: 'openai/gpt-5-mini' })).toBe(
      'openai/gpt-5-mini',
    )
  })

  it('uses direct OpenAI for OpenAI-backed models when OPENAI_API_KEY is configured', () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-openai-key')

    expect(
      typeof resolveRuntimeModel({
        modelId: 'openai/gpt-5-mini',
      }),
    ).not.toBe('string')
  })

  it('uses an explicit OpenAI provider override when one is provided', () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-openai-key')

    expect(
      typeof resolveRuntimeModel({
        modelId: 'openai/gpt-5-mini',
        providerApiKeyOverride: {
          providerId: 'openai',
          apiKey: process.env.OPENAI_API_KEY!,
        },
      }),
    ).not.toBe('string')
  })

  it('keeps gateway-only models on the gateway path even when OPENAI_API_KEY exists', () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-openai-key')
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key')

    expect(resolveRuntimeModel({ modelId: 'meta/llama-4-scout' })).toBe(
      'meta/llama-4-scout',
    )
  })

  it('uses an explicit Anthropic provider override when one is provided', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key')

    expect(
      typeof resolveRuntimeModel({
        modelId: 'anthropic/claude-3.5-haiku',
        providerApiKeyOverride: {
          providerId: 'anthropic',
          apiKey: process.env.ANTHROPIC_API_KEY!,
        },
      }),
    ).not.toBe('string')
  })
})
