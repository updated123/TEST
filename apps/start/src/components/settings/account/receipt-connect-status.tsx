'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useServerFn } from '@tanstack/react-start'
import { Badge } from '@receipt/ui/badge'
import { Form } from '@receipt/ui/form'
import { cn } from '@receipt/utils'
import { RefreshCw, Terminal, Wifi, WifiOff } from 'lucide-react'
import {
  getReceiptConnectStatus,
} from '@/lib/frontend/settings/receipt-connect'
import type {
  ReceiptConnectCapabilityView,
  ReceiptConnectStatusResult,
} from '@/lib/frontend/settings/receipt-connect'

const REFRESH_INTERVAL_MS = 15_000

const EMPTY_STATUS: ReceiptConnectStatusResult = {
  status: 'offline',
  runtimeReachable: false,
  capabilities: [],
  sessions: [],
}

function formatTimestamp(value: string | undefined): string {
  if (!value) return 'Never'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
}

function StatusPill({
  status,
  loading,
}: {
  readonly status: ReceiptConnectStatusResult['status']
  readonly loading: boolean
}) {
  const online = status === 'online'
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium',
        online
          ? 'border-foreground-success/25 bg-surface-success/40 text-foreground-success'
          : 'border-border-base bg-surface-overlay text-foreground-secondary',
      )}
    >
      {online ? (
        <Wifi className="size-3.5" aria-hidden />
      ) : (
        <WifiOff className="size-3.5" aria-hidden />
      )}
      {loading ? 'Checking' : online ? 'Online' : 'Offline'}
    </span>
  )
}

function CapabilityRow({
  capability,
}: {
  readonly capability: ReceiptConnectCapabilityView
}) {
  return (
    <div className="grid gap-2 border-t border-border-base py-3 first:border-t-0 sm:grid-cols-[minmax(7rem,0.4fr)_1fr_minmax(8rem,0.35fr)] sm:items-center">
      <div className="flex min-w-0 items-center gap-2">
        <Terminal className="size-4 shrink-0 text-foreground-tertiary" aria-hidden />
        <span className="truncate font-medium text-foreground-strong">
          {capability.name}
        </span>
      </div>
      <code className="min-w-0 truncate rounded-md bg-surface-overlay px-2 py-1 text-xs text-foreground-secondary">
        {capability.path ?? capability.command}
      </code>
      <span className="text-sm text-foreground-tertiary sm:text-right">
        {formatTimestamp(capability.discoveredAt)}
      </span>
    </div>
  )
}

function compactId(value: string): string {
  if (value.length <= 18) return value
  return `${value.slice(0, 10)}...${value.slice(-6)}`
}

/**
 * Account-level status panel for the user's local Receipt Connect bridge. This
 * intentionally avoids exposing gateway URLs or connect tokens in the browser.
 */
export function ReceiptConnectStatusSection() {
  const getStatus = useServerFn(getReceiptConnectStatus)
  const [status, setStatus] = useState<ReceiptConnectStatusResult>(EMPTY_STATUS)
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setMessage(null)
    try {
      const next = await getStatus()
      setStatus(next ?? EMPTY_STATUS)
    } catch (cause) {
      setStatus(EMPTY_STATUS)
      setMessage(cause instanceof Error ? cause.message : 'Unable to load Receipt Connect status.')
    } finally {
      setLoading(false)
    }
  }, [getStatus])

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      setLoading(true)
      setMessage(null)
      try {
        const next = await getStatus()
        if (!cancelled) setStatus(next ?? EMPTY_STATUS)
      } catch (cause) {
        if (!cancelled) {
          setStatus(EMPTY_STATUS)
          setMessage(
            cause instanceof Error
              ? cause.message
              : 'Unable to load Receipt Connect status.',
          )
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void load()
    const interval = window.setInterval(() => {
      void load()
    }, REFRESH_INTERVAL_MS)

    return () => {
      cancelled = true
      window.clearInterval(interval)
    }
  }, [getStatus])

  const sessionSummary = useMemo(() => {
    const count = status.sessions.length
    if (count === 0) return 'No active sessions'
    return `${count} active ${count === 1 ? 'session' : 'sessions'}`
  }, [status.sessions.length])

  const statusHelp =
    message ??
    status.error ??
    'Receipt Connect sessions are scoped to your user and only expose active local CLI capabilities.'

  return (
    <Form
      title="Receipt Connect"
      description="Local CLI bridge status for cloud workers."
      headerSlot={<StatusPill status={status.status} loading={loading} />}
      contentSlot={
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-4">
            <div>
              <p className="text-xs font-medium uppercase text-foreground-tertiary">
                Capabilities
              </p>
              <p className="mt-1 text-sm text-foreground-strong">
                {status.capabilities.length}
              </p>
            </div>
            <div>
              <p className="text-xs font-medium uppercase text-foreground-tertiary">
                Sessions
              </p>
              <p className="mt-1 text-sm text-foreground-strong">
                {sessionSummary}
              </p>
            </div>
            <div>
              <p className="text-xs font-medium uppercase text-foreground-tertiary">
                Connected
              </p>
              <p className="mt-1 text-sm text-foreground-strong">
                {formatTimestamp(status.connectedAt)}
              </p>
            </div>
            <div>
              <p className="text-xs font-medium uppercase text-foreground-tertiary">
                Last seen
              </p>
              <p className="mt-1 text-sm text-foreground-strong">
                {formatTimestamp(status.lastSeenAt)}
              </p>
            </div>
          </div>

          {status.capabilities.length > 0 ? (
            <div>
              <div className="mb-2 flex flex-wrap gap-2">
                {status.capabilities.map((capability) => (
                  <Badge
                    key={capability.name}
                    variant="outline"
                    className="bg-surface-info/15 text-foreground-info"
                  >
                    {capability.name}
                  </Badge>
                ))}
              </div>
              <div className="divide-y-0">
                {status.capabilities.map((capability) => (
                  <CapabilityRow
                    key={capability.name}
                    capability={capability}
                  />
                ))}
              </div>
            </div>
          ) : (
            <div className="rounded-md border border-border-base bg-surface-overlay px-3 py-2 text-sm text-foreground-secondary">
              No connected local CLI capabilities.
            </div>
          )}

          {status.sessions.length > 0 ? (
            <div className="border-t border-border-base pt-3">
              <p className="mb-2 text-xs font-medium uppercase text-foreground-tertiary">
                Active sessions
              </p>
              <div>
                {status.sessions.map((session) => (
                  <div
                    key={session.sessionId}
                    className="grid gap-2 border-t border-border-base py-3 first:border-t-0 sm:grid-cols-[minmax(8rem,0.45fr)_minmax(8rem,0.3fr)_minmax(8rem,0.3fr)_minmax(6rem,0.2fr)] sm:items-center"
                  >
                    <code className="truncate text-xs text-foreground-secondary">
                      {compactId(session.sessionId)}
                    </code>
                    <span className="text-sm text-foreground-tertiary">
                      {formatTimestamp(session.connectedAt)}
                    </span>
                    <span className="text-sm text-foreground-tertiary">
                      {formatTimestamp(session.lastSeenAt)}
                    </span>
                    <span className="text-sm text-foreground-tertiary sm:text-right">
                      {session.capabilities.length} tools
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      }
      forceActions
      buttonText="Refresh"
      buttonDisabled={loading}
      buttonVariant="ghost"
      handleSubmit={async () => {
        await refresh()
      }}
      helpText={
        <div className="flex items-center gap-2 text-sm text-foreground-tertiary">
          <RefreshCw className={cn('size-4', loading && 'animate-spin')} aria-hidden />
          <span>{statusHelp}</span>
        </div>
      }
    />
  )
}
