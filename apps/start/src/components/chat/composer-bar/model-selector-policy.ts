import type { CatalogProviderId } from '@/lib/shared/ai-catalog/provider-tools'

/**
 * The composer model picker is intentionally scoped to OpenAI-backed models for
 * now, even though the wider runtime catalog still contains other providers.
 * Keep this allowlist shared so the trigger label, initial selection, and
 * fallback logic all operate on the same visible model set.
 */
export const MODEL_SELECTOR_ALLOWED_PROVIDER_IDS: readonly CatalogProviderId[] = [
  'openai',
]

export function isModelSelectorProviderAllowed(
  providerId: string,
): providerId is CatalogProviderId {
  return MODEL_SELECTOR_ALLOWED_PROVIDER_IDS.includes(
    providerId as CatalogProviderId,
  )
}
