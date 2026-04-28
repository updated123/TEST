import { ZeroProvider as ZeroProviderBase } from '@rocicorp/zero/react'
import { useEffect, useMemo, useRef } from 'react'
import { useLocation } from '@tanstack/react-router'
import { schema } from './schema'
import { mutators } from './mutators'
import type { ZeroContext } from './schema'
import { authClient } from '@/lib/frontend/auth/auth-client'
import { useAppAuth } from '@/lib/frontend/auth/use-auth'
import { resolveZeroAuthSnapshot } from './zero-auth'
import type { ZeroAuthSnapshot } from './zero-auth'
import { isSelfHosted } from '@/utils/app-feature-flags'
import { useZeroSelfHostedAccessToken } from './self-hosted-token'

const cacheURL = import.meta.env.VITE_ZERO_CACHE_URL

/**
 * Zero identity derives from Better Auth sessions.
 * Anonymous users are provisioned with Better Auth anonymous sessions.
 */
function useZeroAuth({
  skipAnonymousBootstrap = false,
}: {
  skipAnonymousBootstrap?: boolean
} = {}): {
  ready: boolean
  userID?: string
  context?: ZeroContext
} {
  const {
    user,
    loading,
    activeOrganizationId,
    isAnonymous,
    signInAnonymously,
    refetchSession,
  } = useAppAuth()
  const lastSnapshotRef = useRef<ZeroAuthSnapshot | null>(null)
  const anonymousBootstrapRef = useRef(false)
  const activeOrganizationRepairAttemptRef = useRef<string | null>(null)

  useEffect(() => {
    if (
      skipAnonymousBootstrap ||
      isSelfHosted ||
      loading ||
      user ||
      anonymousBootstrapRef.current
    ) {
      return
    }

    anonymousBootstrapRef.current = true
    void signInAnonymously().finally(() => {
      anonymousBootstrapRef.current = false
    })
  }, [loading, signInAnonymously, skipAnonymousBootstrap, user])

  useEffect(() => {
    if (
      isSelfHosted ||
      loading ||
      !user?.id ||
      isAnonymous ||
      activeOrganizationId
    ) {
      activeOrganizationRepairAttemptRef.current = null
      return
    }

    if (activeOrganizationRepairAttemptRef.current === user.id) {
      return
    }

    activeOrganizationRepairAttemptRef.current = user.id

    /**
     * Session creation can briefly win the race against default-workspace
     * provisioning, leaving the first post-login session without an active
     * organization. Repair it immediately so Zero and Receipt stay org-scoped.
     */
    void authClient.organization
      .list()
      .then(async ({ data, error }) => {
        if (error || !data || data.length === 0) {
          return
        }

        const firstOrganizationId = data[0]?.id?.trim()
        if (!firstOrganizationId) {
          return
        }

        const { error: setActiveError } = await authClient.organization.setActive(
          {
            organizationId: firstOrganizationId,
          },
        )

        if (!setActiveError) {
          await refetchSession()
        }
      })
  }, [
    activeOrganizationId,
    isAnonymous,
    loading,
    refetchSession,
    user?.id,
  ])

  return useMemo(() => {
    const resolved = resolveZeroAuthSnapshot({
      userId: user?.id,
      isAnonymous,
      activeOrganizationId,
      loading,
      lastSnapshot: lastSnapshotRef.current,
    })

    if (resolved.snapshot) {
      lastSnapshotRef.current = resolved.snapshot
      return {
        ready: true,
        userID: resolved.snapshot.userID,
        context: resolved.snapshot.context,
      }
    }

    return { ready: false }
  }, [activeOrganizationId, isAnonymous, loading, user?.id])
}

export default function ZeroProvider({
  children,
}: {
  children: React.ReactNode
}) {
  const location = useLocation()
  const isPublicRoute =
    location.pathname === '/' ||
    location.pathname === '/setup' ||
    location.pathname === '/pricing' ||
    location.pathname.startsWith('/auth') ||
    location.pathname.startsWith('/legal')
  const { ready, userID, context } = useZeroAuth({
    skipAnonymousBootstrap: isPublicRoute,
  })

  const isPublicSelfHostedRoute =
    isSelfHosted &&
    isPublicRoute

  const zeroToken = useZeroSelfHostedAccessToken({
    enabled:
      Boolean(cacheURL) &&
      isSelfHosted &&
      !isPublicSelfHostedRoute &&
      ready &&
      Boolean(userID) &&
      Boolean(context),
    userID,
    organizationId: context?.organizationId,
  })

  if (!cacheURL) {
    return <>{children}</>
  }

  if (isPublicRoute && (!ready || !userID || !context)) {
    return <>{children}</>
  }

  if (!ready || !userID || !context) {
    return null
  }

  if (isSelfHosted && (!zeroToken.ready || !zeroToken.token)) {
    return null
  }

  const zeroProviderKey = isSelfHosted
    ? `${userID}:${context.organizationId ?? 'personal'}:${zeroToken.token ?? 'missing'}`
    : `${userID}:${context.organizationId ?? 'personal'}:cookie`

  return (
    <ZeroProviderBase
      key={zeroProviderKey}
      userID={userID}
      context={context}
      cacheURL={cacheURL}
      {...(isSelfHosted ? { auth: zeroToken.token } : {})}
      schema={schema}
      mutators={mutators}
    >
      {children}
    </ZeroProviderBase>
  )
}
