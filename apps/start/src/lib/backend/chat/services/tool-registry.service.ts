import type { ToolSet } from 'ai'
import type { SharedV3ProviderOptions } from '@ai-sdk/provider'
import { Effect, Layer, ServiceMap } from 'effect'
import { AI_CATALOG_BY_ID } from '@/lib/shared/ai-catalog'
import {
  resolveAnthropicRuntimeToolIds
  
} from '@/lib/shared/ai-catalog/provider-tools/anthropic'
import type {AnthropicProviderToolId} from '@/lib/shared/ai-catalog/provider-tools/anthropic';
import { TOOL_CATALOG_BY_KEY } from '@/lib/shared/ai-catalog/tool-catalog'
import type { AiReasoningEffort } from '@/lib/shared/ai-catalog/types'
import { resolveProviderToolSet } from '../provider-tools'

/**
 * Tool registry returns tool-calling capabilities available to a request.
 */
export type ToolRegistryResult = {
  readonly tools: ToolSet
  readonly activeTools: readonly string[]
  readonly defaultProviderOptions?: SharedV3ProviderOptions
  readonly providerOptionsByReasoning: Partial<
    Record<AiReasoningEffort, SharedV3ProviderOptions>
  >
}

/** Service contract for resolving per-request tool availability. */
export type ToolRegistryServiceShape = {
  readonly resolveForModel: (input: {
    readonly modelId: string
    readonly resolvedToolKeys: readonly string[]
  }) => Effect.Effect<ToolRegistryResult>
}

function emptyToolRegistryResult(): ToolRegistryResult {
  return {
    tools: {},
    activeTools: [],
    providerOptionsByReasoning: {},
  }
}

/**
 * The AI catalog stores provider options as generic JSON-shaped records. The
 * runtime contract is stricter, so we centralize the cast here rather than
 * leaking `unknown` maps through the chat service boundary.
 */
function toSharedProviderOptions(
  providerOptions?: Record<string, unknown>,
): SharedV3ProviderOptions | undefined {
  return providerOptions as SharedV3ProviderOptions | undefined
}

function toProviderOptionsByReasoning(
  providerOptionsByReasoning?: Partial<
    Record<AiReasoningEffort, Record<string, unknown>>
  >,
): Partial<Record<AiReasoningEffort, SharedV3ProviderOptions>> {
  if (!providerOptionsByReasoning) {
    return {}
  }

  return Object.fromEntries(
    Object.entries(providerOptionsByReasoning).map(([effort, providerOptions]) => [
      effort,
      toSharedProviderOptions(providerOptions),
    ]),
  ) as Partial<Record<AiReasoningEffort, SharedV3ProviderOptions>>
}

/**
 * Runtime provider adapters can have stricter dependency requirements than the
 * visible catalog. Anthropic's dynamic web-search/web-fetch tools are one
 * example: they must be downgraded to the legacy runtime versions when code
 * execution is not active.
 */
function resolveRuntimeProviderToolIds(input: {
  readonly providerId: string
  readonly providerToolIds: readonly string[]
}): readonly string[] {
  if (input.providerId !== 'anthropic') {
    return input.providerToolIds
  }

  return resolveAnthropicRuntimeToolIds(
    input.providerToolIds as readonly AnthropicProviderToolId[],
  )
}

/** Injectable tool registry token. */
export class ToolRegistryService extends ServiceMap.Service<
  ToolRegistryService,
  ToolRegistryServiceShape
>()('chat-backend/ToolRegistryService') {
  /** Live tool registry resolving provider-specific tool capabilities. */
  static readonly layer = Layer.succeed(this, {
    resolveForModel: Effect.fn('ToolRegistryService.resolveForModel')(
      ({
        modelId,
        resolvedToolKeys,
      }: {
        readonly modelId: string
        readonly resolvedToolKeys: readonly string[]
      }) => {
        const model = AI_CATALOG_BY_ID.get(modelId)
        if (!model) {
          return Effect.succeed(emptyToolRegistryResult())
        }

        const enabledProviderTools = resolvedToolKeys
          .map((toolKey) => TOOL_CATALOG_BY_KEY.get(toolKey))
          .filter(
            (entry): entry is NonNullable<typeof entry> =>
              !!entry && entry.providerId === model.providerId,
          )
          .map(
            (entry) =>
              entry.providerToolId as (typeof model.providerToolIds)[number],
          )
        const runtimeProviderToolIds = resolveRuntimeProviderToolIds({
          providerId: model.providerId,
          providerToolIds: enabledProviderTools,
        }) as (typeof model.providerToolIds)[number][]
        const tools =
          runtimeProviderToolIds.length > 0
            ? resolveProviderToolSet({
                providerId: model.providerId,
                providerToolIds: runtimeProviderToolIds,
                context: { modelId: model.id },
              })
            : {}
        const activeTools = Object.keys(tools)

        return Effect.succeed({
          tools,
          activeTools,
          defaultProviderOptions: toSharedProviderOptions(
            model?.defaultProviderOptions,
          ),
          providerOptionsByReasoning: toProviderOptionsByReasoning(
            model?.providerOptionsByReasoning,
          ),
        })
      },
    ),
  })

  /** Memory adapter for tests/local runs. */
  static readonly layerMemory = Layer.succeed(this, {
    resolveForModel: Effect.fn('ToolRegistryService.resolveForModelMemory')(
      () => Effect.succeed(emptyToolRegistryResult()),
    ),
  })
}
