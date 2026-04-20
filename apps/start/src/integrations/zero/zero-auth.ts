import type { ZeroContext } from './schema'

export type ZeroAuthSnapshot = {
  readonly userID: string
  readonly context: ZeroContext
}

export function resolveZeroAuthSnapshot(input: {
  readonly userId?: string | null
  readonly isAnonymous: boolean
  readonly activeOrganizationId?: string | null
  readonly loading: boolean
  readonly lastSnapshot?: ZeroAuthSnapshot | null
}): {
  readonly ready: boolean
  readonly snapshot?: ZeroAuthSnapshot
} {
  const userId = input.userId?.trim()
  const organizationId = input.activeOrganizationId?.trim()

  if (userId) {
    /**
     * Signed-in cloud users are expected to operate inside an active
     * organization. Returning a personal-scope snapshot here would boot Zero
     * against the wrong viewer context and hide org-scoped Receipt data until a
     * later refresh repairs the session.
     */
    if (!input.isAnonymous && !organizationId) {
      return { ready: false }
    }

    const context: ZeroContext = organizationId
      ? { userID: userId, organizationId, isAnonymous: input.isAnonymous }
      : { userID: userId, isAnonymous: input.isAnonymous }

    return {
      ready: true,
      snapshot: {
        userID: userId,
        context,
      },
    }
  }

  if (input.loading && input.lastSnapshot) {
    return { ready: true, snapshot: input.lastSnapshot }
  }

  return { ready: false }
}
