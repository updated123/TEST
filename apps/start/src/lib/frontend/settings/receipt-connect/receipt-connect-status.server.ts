import { getRequestHeaders } from '@tanstack/react-start/server'
import { issueReceiptConnectJwt } from '@receipt/app/receipt-connect-auth'
import { getSessionFromHeaders } from '@/lib/backend/auth/services/server-session.service'

const RECEIPT_CONNECT_STATUS_TIMEOUT_MS = 3_000
const DEFAULT_LOCAL_RECEIPT_CONNECT_PORT = '8787'

export type ReceiptConnectCapabilityView = {
  readonly name: string
  readonly command: string
  readonly path?: string
  readonly source?: string
  readonly discoveredAt?: string
}

export type ReceiptConnectSessionView = {
  readonly sessionId: string
  readonly connectedAt?: string
  readonly lastSeenAt?: string
  readonly capabilities: ReadonlyArray<string>
}

export type ReceiptConnectStatusResult = {
  readonly status: 'online' | 'offline'
  readonly runtimeReachable: boolean
  readonly userId?: string
  readonly organizationId?: string
  readonly connectedAt?: string
  readonly lastSeenAt?: string
  readonly capabilities: ReadonlyArray<ReceiptConnectCapabilityView>
  readonly sessions: ReadonlyArray<ReceiptConnectSessionView>
  readonly error?: string
}

type JsonRecord = Record<string, unknown>

const asRecord = (value: unknown): JsonRecord | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : undefined

const normalizeReceiptConnectGatewayUrl = (): string | undefined => {
  const value =
    process.env.RECEIPT_CONNECT_GATEWAY_URL?.trim() ||
    process.env.RECEIPT_CONNECT_SERVER_URL?.trim() ||
    process.env.RECEIPT_PROXY_SERVER_URL?.trim()

  if (value) return value.replace(/\/+$/, '')
  if (process.env.NODE_ENV === 'production') return undefined

  const port =
    process.env.RECEIPT_PORT?.trim() || DEFAULT_LOCAL_RECEIPT_CONNECT_PORT
  return `http://127.0.0.1:${port}`
}

const sortedUnique = (values: ReadonlyArray<string>): ReadonlyArray<string> =>
  [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort()

const capabilitiesFromRecord = (
  value: unknown,
): ReadonlyArray<ReceiptConnectCapabilityView> => {
  const record = asRecord(value)
  if (!record) return []

  return Object.entries(record)
    .map(([name, raw]) => {
      const capability = asRecord(raw)
      const command = asString(capability?.command) ?? name
      return {
        name,
        command,
        path: asString(capability?.path),
        source: asString(capability?.source),
        discoveredAt: asString(capability?.discoveredAt),
      }
    })
    .sort((left, right) => left.name.localeCompare(right.name))
}

const sessionsFromBody = (
  value: unknown,
): ReadonlyArray<ReceiptConnectSessionView> => {
  if (!Array.isArray(value)) return []

  return value.reduce<ReceiptConnectSessionView[]>((sessions, rawSession) => {
    const session = asRecord(rawSession)
    if (!session) return sessions
    const capabilities = sortedUnique(
      Object.keys(asRecord(session.capabilities) ?? {}),
    )
    sessions.push({
      sessionId: asString(session.sessionId) ?? 'unknown',
      connectedAt: asString(session.connectedAt),
      lastSeenAt: asString(session.lastSeenAt),
      capabilities,
    })
    return sessions
  }, [])
}

const offlineStatus = (
  input: Pick<ReceiptConnectStatusResult, 'userId' | 'organizationId'> & {
    readonly runtimeReachable?: boolean
    readonly error?: string
  },
): ReceiptConnectStatusResult => ({
  status: 'offline',
  runtimeReachable: input.runtimeReachable ?? false,
  userId: input.userId,
  organizationId: input.organizationId,
  capabilities: [],
  sessions: [],
  error: input.error,
})

/**
 * Reads the current user's Receipt Connect state through the app server. The
 * short-lived connect JWT stays server-side; the browser receives only display
 * metadata for settings UI.
 */
export async function getReceiptConnectStatusAction(): Promise<ReceiptConnectStatusResult> {
  const headers = getRequestHeaders()
  const session = await getSessionFromHeaders(headers)

  if (!session || session.user.isAnonymous) {
    throw new Error('Unauthorized')
  }

  const organizationId = session.session.activeOrganizationId ?? undefined
  const gatewayUrl = normalizeReceiptConnectGatewayUrl()
  if (!gatewayUrl) {
    return offlineStatus({
      userId: session.user.id,
      organizationId,
      runtimeReachable: false,
      error: 'Receipt Connect gateway is not configured.',
    })
  }

  const token = issueReceiptConnectJwt({
    userId: session.user.id,
    organizationId,
    sessionId: session.session.id,
  })
  const url = new URL(`${gatewayUrl}/connect/capabilities`)
  url.searchParams.set('userId', session.user.id)

  const controller = new AbortController()
  const timeout = setTimeout(() => {
    controller.abort()
  }, RECEIPT_CONNECT_STATUS_TIMEOUT_MS)

  let response: Response
  try {
    response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    })
  } catch {
    return offlineStatus({
      userId: session.user.id,
      organizationId,
      runtimeReachable: false,
      error: 'Receipt runtime is not reachable.',
    })
  } finally {
    clearTimeout(timeout)
  }

  if (!response.ok) {
    return offlineStatus({
      userId: session.user.id,
      organizationId,
      runtimeReachable: true,
      error: `Receipt runtime returned HTTP ${response.status}.`,
    })
  }

  const body = asRecord(await response.json().catch(() => undefined))
  const manifest = asRecord(body?.manifest)
  const manifestCapabilities = capabilitiesFromRecord(manifest?.capabilities)
  const fallbackCapabilities = Array.isArray(body?.capabilities)
    ? sortedUnique(
        body.capabilities.filter(
          (capability): capability is string => typeof capability === 'string',
        ),
      ).map((name) => ({ name, command: name }))
    : []
  const capabilities =
    manifestCapabilities.length > 0 ? manifestCapabilities : fallbackCapabilities
  const sessions = sessionsFromBody(body?.sessions)

  return {
    status: capabilities.length > 0 ? 'online' : 'offline',
    runtimeReachable: true,
    userId: asString(manifest?.userId) ?? session.user.id,
    organizationId: asString(manifest?.organizationId) ?? organizationId,
    connectedAt: asString(manifest?.connectedAt),
    lastSeenAt: asString(manifest?.lastSeenAt),
    capabilities,
    sessions,
  }
}
