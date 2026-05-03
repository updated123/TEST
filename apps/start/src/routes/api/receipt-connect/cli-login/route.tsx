import { createFileRoute } from '@tanstack/react-router'
import { issueReceiptConnectJwt } from '@receipt/app/receipt-connect-auth'
import { getSessionFromHeaders } from '@/lib/backend/auth/services/server-session.service'

const CALLBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })

const isAllowedCliCallback = (value: string): boolean => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return url.protocol === 'http:' && CALLBACK_HOSTS.has(url.hostname)
}

const signInRedirect = (requestUrl: URL): Response => {
  const redirectUrl = new URL('/auth/sign-in', requestUrl.origin)
  redirectUrl.searchParams.set('redirect', `${requestUrl.pathname}${requestUrl.search}`)
  return Response.redirect(redirectUrl, 302)
}

/**
 * Browser endpoint for `receipt connect`.
 *
 * Better Auth remains the source of identity. The CLI opens this route in the
 * user's browser, the app reads the existing Better Auth session cookie, then
 * redirects back to the local CLI callback with a short-lived Receipt Connect
 * JWT. The gateway derives user scope from that JWT instead of trusting CLI
 * supplied user ids.
 */
export const Route = createFileRoute('/api/receipt-connect/cli-login')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const requestUrl = new URL(request.url)
        const callback = requestUrl.searchParams.get('callback')?.trim() ?? ''
        const state = requestUrl.searchParams.get('state')?.trim() ?? ''

        const session = await getSessionFromHeaders(request.headers)
        if (!session || session.user.isAnonymous) {
          return signInRedirect(requestUrl)
        }

        const token = issueReceiptConnectJwt({
          userId: session.user.id,
          organizationId: session.session.activeOrganizationId,
          sessionId: session.session.id,
        })

        if (!callback) {
          return json(200, {
            token,
            userId: session.user.id,
            organizationId: session.session.activeOrganizationId ?? null,
          })
        }

        if (!isAllowedCliCallback(callback)) {
          return json(400, { error: 'Invalid CLI callback URL' })
        }

        const callbackUrl = new URL(callback)
        callbackUrl.searchParams.set('token', token)
        callbackUrl.searchParams.set('userId', session.user.id)
        if (session.session.activeOrganizationId) {
          callbackUrl.searchParams.set('organizationId', session.session.activeOrganizationId)
        }
        if (state) callbackUrl.searchParams.set('state', state)
        return Response.redirect(callbackUrl, 302)
      },
    },
  },
})
