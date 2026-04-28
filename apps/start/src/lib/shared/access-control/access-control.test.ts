import { describe, expect, it } from 'vitest'
import {
  getFeatureAccessState,
  getPlanEffectiveFeatures,
  getModelAccess,
  getWorkspaceFeatureAccessState,
  hasFeatureAccess,
  resolveWorkspacePlanIdFromStripePriceId,
} from './index'

const ALL_WORKSPACE_FEATURES_ENABLED = {
  byok: true,
  providerPolicy: true,
  compliancePolicy: true,
  toolPolicy: true,
  verifiedDomains: true,
  singleSignOn: true,
  directoryProvisioning: true,
}

describe('access-control', () => {
  it('keeps workspace features open while preserving minimum-plan metadata', () => {
    const access = getFeatureAccessState({
      feature: 'byok',
      planId: 'free',
    })

    expect(access.allowed).toBe(true)
    expect(access.minimumPlanId).toBe('plus')
  })

  it('allows file uploads on the free tier', () => {
    expect(
      hasFeatureAccess('chat.fileUpload', {
        isAnonymous: false,
        planId: 'free',
      }),
    ).toBe(true)
  })

  it('allows the OpenAI free-tier models on the free tier', () => {
    const access = getModelAccess({
      modelId: 'openai/gpt-5-mini',
      context: {
        isAnonymous: true,
        planId: 'free',
      },
    })

    expect(access.allowed).toBe(true)
  })

  it('allows previously paid-only models on the free tier', () => {
    const access = getModelAccess({
      modelId: 'openai/gpt-5.4',
      context: {
        isAnonymous: false,
        planId: 'free',
      },
    })

    expect(access.visible).toBe(true)
    expect(access.allowed).toBe(true)
    expect(access.reason).toBeUndefined()
    expect(access.minimumPlanId).toBeUndefined()
  })

  it('enables every workspace feature on free', () => {
    expect(getPlanEffectiveFeatures('free')).toEqual(
      ALL_WORKSPACE_FEATURES_ENABLED,
    )
  })

  it('enables every workspace feature on plus', () => {
    expect(getPlanEffectiveFeatures('plus')).toEqual(
      ALL_WORKSPACE_FEATURES_ENABLED,
    )
  })

  it('enables every workspace feature on pro', () => {
    expect(getPlanEffectiveFeatures('pro')).toEqual(
      ALL_WORKSPACE_FEATURES_ENABLED,
    )
  })

  it('enables every workspace feature on enterprise', () => {
    expect(getPlanEffectiveFeatures('enterprise')).toEqual(
      ALL_WORKSPACE_FEATURES_ENABLED,
    )
  })

  it('keeps self-hosted workspaces on the full capability matrix', () => {
    expect(getPlanEffectiveFeatures('self_hosted')).toEqual(
      ALL_WORKSPACE_FEATURES_ENABLED,
    )
  })

  it('returns historical minimum-plan metadata for workspace features', () => {
    expect(
      getWorkspaceFeatureAccessState({
        planId: 'free',
        feature: 'byok',
      }),
    ).toMatchObject({
      allowed: true,
      minimumPlanId: 'plus',
    })
  })

  it('keeps enterprise metadata on formerly enterprise workspace features', () => {
    expect(
      getWorkspaceFeatureAccessState({
        planId: 'scale',
        feature: 'singleSignOn',
      }),
    ).toMatchObject({
      allowed: true,
      minimumPlanId: 'enterprise',
    })
  })

  it('maps Stripe price ids back to managed workspace plans', () => {
    process.env.STRIPE_PRICE_PLUS_MONTHLY = 'price_plus_test'
    process.env.STRIPE_PRICE_PRO_MONTHLY = 'price_pro_test'

    expect(resolveWorkspacePlanIdFromStripePriceId('price_plus_test')).toBe(
      'plus',
    )
    expect(resolveWorkspacePlanIdFromStripePriceId('price_pro_test')).toBe(
      'pro',
    )
    expect(resolveWorkspacePlanIdFromStripePriceId('price_unknown')).toBeNull()
  })
})
