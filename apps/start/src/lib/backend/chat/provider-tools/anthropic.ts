import { anthropic } from '@ai-sdk/anthropic'
import type { ProviderToolIdByProvider } from '@/lib/shared/ai-catalog/provider-tools'
import type { ProviderToolFactory, ProviderToolRegistry } from './types'

function getAnthropicToolMethod<TOptions>(
  methodName: string,
): ((options: TOptions) => ReturnType<ProviderToolFactory>) | undefined {
  const candidate = Reflect.get(anthropic.tools, methodName)
  if (typeof candidate !== 'function') {
    return undefined
  }

  return candidate as (options: TOptions) => ReturnType<ProviderToolFactory>
}

function getAnthropicToolFactory(
  toolId: ProviderToolIdByProvider['anthropic'],
): ProviderToolFactory | undefined {
  if (toolId.startsWith('web_search_')) {
    const version = toolId.slice('web_search_'.length)
    const fn = getAnthropicToolMethod<{ maxUses: number }>(
      `webSearch_${version}`,
    )
    if (!fn) return undefined
    return () => fn({ maxUses: 3 })
  }

  if (toolId.startsWith('web_fetch_')) {
    const version = toolId.slice('web_fetch_'.length)
    const fn = getAnthropicToolMethod<{ maxUses: number }>(
      `webFetch_${version}`,
    )
    if (!fn) return undefined
    return () => fn({ maxUses: 3 })
  }

  if (toolId.startsWith('text_editor_')) {
    const version = toolId.slice('text_editor_'.length)
    const fn = getAnthropicToolMethod<Record<string, never>>(
      `textEditor_${version}`,
    )
    if (!fn) return undefined
    return () => fn({})
  }

  if (toolId.startsWith('code_execution_')) {
    const version = toolId.slice('code_execution_'.length)
    const fn = getAnthropicToolMethod<Record<string, never>>(
      `codeExecution_${version}`,
    )
    if (!fn) return undefined
    return () => fn({})
  }

  if (toolId.startsWith('computer_')) {
    const version = toolId.slice('computer_'.length)
    const fn = getAnthropicToolMethod<{
      displayWidthPx: number
      displayHeightPx: number
    }>(`computer_${version}`)
    if (!fn) return undefined
    return () =>
      fn({
        displayWidthPx: 1280,
        displayHeightPx: 800,
      })
  }

  return undefined
}

/**
 * Anthropic provider tool factories.
 * Version resolution is inferred from catalog tool ids so models can choose
 * exact tool versions without adding duplicate backend id mappings.
 */
export const ANTHROPIC_PROVIDER_TOOL_REGISTRY: ProviderToolRegistry<'anthropic'> = {
  resolve: (toolId, context) => {
    const factory = getAnthropicToolFactory(toolId)
    if (!factory) return undefined
    return factory(context)
  },
}
