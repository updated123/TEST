'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@rocicorp/zero/react'
import { useServerFn } from '@tanstack/react-start'
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right'
import FileSearch from 'lucide-react/dist/esm/icons/file-search'
import Loader2 from 'lucide-react/dist/esm/icons/loader-2'
import ScrollText from 'lucide-react/dist/esm/icons/scroll-text'
import Workflow from 'lucide-react/dist/esm/icons/workflow'
import { Button } from '@receipt/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@receipt/ui/dialog'
import { cn } from '@receipt/utils'
import type {
  ChatReceiptViewerData,
  ChatReceiptViewerRecord,
} from '@/lib/frontend/chat/chat-receipts.functions'
import {
  getChatReceiptViewerData,
} from '@/lib/frontend/chat/chat-receipts.functions'
import { queries } from '@/integrations/zero'
import { CACHE_CHAT_NAV } from '@/integrations/zero/query-cache-policy'
import { useAppAuth } from '@/lib/frontend/auth/use-auth'
import { useChatMessages } from './chat-context'

const CONTROL_OPTIONS = {
  order: [
    { label: 'Newest', value: 'desc' as const },
    { label: 'Oldest', value: 'asc' as const },
  ],
  limit: [50, 200, 1000] as const,
  depth: [1, 2, 3] as const,
}

function formatReceiptTime(ts: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(ts)
}

function ReceiptControlGroup<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: readonly T[]
  value: T
  onChange: (value: T) => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
        {label}
      </span>
      <div className="flex flex-wrap gap-1">
        {options.map((option) => {
          const active = option === value
          return (
            <button
              key={String(option)}
              type="button"
              onClick={() => onChange(option)}
              className={cn(
                'rounded-md border px-2.5 py-1 text-xs transition-colors',
                active
                  ? 'border-accent-primary/40 bg-accent-primary/10 text-foreground-strong'
                  : 'border-border-base bg-surface-base text-muted-foreground hover:text-foreground-strong',
              )}
            >
              {option}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function ReceiptStreamButton({
  active,
  name,
  updatedAt,
  receiptCount,
  category,
  onClick,
}: {
  active: boolean
  name: string
  updatedAt: number
  receiptCount: number
  category: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'w-full rounded-xl border px-3 py-3 text-left transition-colors',
        active
          ? 'border-accent-primary/40 bg-accent-primary/10'
          : 'border-border-base bg-surface-base hover:border-border-strong',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-foreground-strong">
            {name}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {receiptCount.toLocaleString()} receipts
          </div>
        </div>
        <span className="rounded-full border border-border-base px-2 py-0.5 text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          {category}
        </span>
      </div>
      <div className="mt-2 text-[11px] text-muted-foreground">
        {formatReceiptTime(updatedAt)}
      </div>
    </button>
  )
}

function ReceiptRecordCard({
  record,
  selected,
  onSelect,
}: {
  record: ChatReceiptViewerRecord
  selected: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'w-full rounded-2xl border px-4 py-3 text-left transition-colors',
        selected
          ? 'border-accent-primary/40 bg-accent-primary/10'
          : 'border-border-base bg-surface-base hover:border-border-strong',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-foreground-info">
            {record.type}
          </div>
          <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
            {record.hash}
          </div>
        </div>
        <div className="shrink-0 text-[11px] text-muted-foreground">
          {formatReceiptTime(record.ts)}
        </div>
      </div>
      <div className="mt-3 text-sm text-foreground-strong">{record.summary}</div>
    </button>
  )
}

export function ChatReceiptsDialog() {
  const { activeThreadId } = useChatMessages()
  const { activeOrganizationId } = useAppAuth()
  const getChatReceiptViewerDataFn = useServerFn(getChatReceiptViewerData)
  const [open, setOpen] = useState(false)
  const [order, setOrder] = useState<'asc' | 'desc'>('desc')
  const [limit, setLimit] = useState<(typeof CONTROL_OPTIONS.limit)[number]>(200)
  const [depth, setDepth] = useState<(typeof CONTROL_OPTIONS.depth)[number]>(2)
  const [selectedStream, setSelectedStream] = useState<string | undefined>()
  const [data, setData] = useState<ChatReceiptViewerData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestIdRef = useRef(0)
  const [selectedReceiptHash, setSelectedReceiptHash] = useState<string | null>(
    null,
  )
  const [recentThreads] = useQuery(
    queries.threads.historyPage({
      organizationId: activeOrganizationId?.trim() || undefined,
      limit: 1,
      start: null,
      dir: 'forward',
      inclusive: true,
    }),
    CACHE_CHAT_NAV,
  )
  const fallbackThreadId = recentThreads[0]?.threadId
  const resolvedThreadId = activeThreadId ?? fallbackThreadId

  const refresh = useCallback(async () => {
    if (!open || !resolvedThreadId) {
      return
    }

    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setLoading(true)
    setError(null)

    try {
      const next = await getChatReceiptViewerDataFn({
        data: {
          threadId: resolvedThreadId,
          selectedStream,
          order,
          limit,
          depth,
        },
      })

      if (requestId !== requestIdRef.current) {
        return
      }

      setData(next)
      setError(
        next
          ? null
          : 'Receipts are not available for this thread yet. Try again in a moment.',
      )
      setSelectedStream(next?.selectedStream)
      setSelectedReceiptHash((current) => {
        if (!next?.records.length) {
          return null
        }

        return next.records.some((record) => record.hash === current)
          ? current
          : next.records[0]?.hash ?? null
      })
    } catch (nextError) {
      if (requestId !== requestIdRef.current) {
        return
      }

      setError(
        nextError instanceof Error
          ? nextError.message
          : 'Unable to load receipts for this thread.',
      )
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false)
      }
    }
  }, [
    depth,
    getChatReceiptViewerDataFn,
    limit,
    open,
    order,
    resolvedThreadId,
    selectedStream,
  ])

  useEffect(() => {
    if (!open) {
      return
    }

    void refresh()
  }, [open, refresh])

  useEffect(() => {
    if (!open) {
      return
    }

    setSelectedStream(undefined)
    setData(null)
    setSelectedReceiptHash(null)
  }, [open, resolvedThreadId])

  const selectedReceipt = useMemo(
    () =>
      data?.records.find((record) => record.hash === selectedReceiptHash) ??
      data?.records[0] ??
      null,
    [data?.records, selectedReceiptHash],
  )

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="default"
            disabled={!resolvedThreadId}
            className="h-8 rounded-full border border-border-base bg-surface-base/80 px-3 text-xs text-foreground-secondary shadow-sm backdrop-blur-sm hover:text-foreground-strong"
          >
            <ScrollText className="size-3.5" aria-hidden />
            Receipts
          </Button>
        }
      />

      <DialogContent
        showCloseButton={false}
        className="!inset-4 !h-auto !w-auto !max-w-none !translate-x-0 !translate-y-0 !overflow-hidden !gap-0 rounded-[28px] border-border-base bg-surface-base !p-0 sm:!max-w-none"
      >
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <DialogHeader className="shrink-0 border-b border-border-base px-5 py-4">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <DialogTitle className="flex items-center gap-2">
                  <FileSearch className="size-4" aria-hidden />
                  Thread Receipts
                </DialogTitle>
                <DialogDescription className="mt-1">
                  Browse the Receipt evidence behind this chat thread without
                  leaving the app.
                </DialogDescription>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="iconSmall"
                onClick={() => setOpen(false)}
              >
                <ChevronRight className="size-4 rotate-180" aria-hidden />
                <span className="sr-only">Close receipts</span>
              </Button>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-4">
              <ReceiptControlGroup
                label="Order"
                options={CONTROL_OPTIONS.order.map((option) => option.value)}
                value={order}
                onChange={setOrder}
              />
              <ReceiptControlGroup
                label="Window"
                options={CONTROL_OPTIONS.limit}
                value={limit}
                onChange={setLimit}
              />
              <ReceiptControlGroup
                label="Depth"
                options={CONTROL_OPTIONS.depth}
                value={depth}
                onChange={setDepth}
              />
            </div>
          </DialogHeader>

          <div className="grid h-0 min-h-0 flex-1 overflow-hidden gap-0 xl:grid-cols-[280px_minmax(0,1fr)_380px]">
            <aside className="min-w-0 overflow-hidden border-b border-border-base bg-surface-raised/60 lg:border-r lg:border-b-0">
              <div className="flex h-full min-h-0 flex-col">
                <div className="border-b border-border-base px-4 py-3">
                  <div className="text-sm font-semibold text-foreground-strong">
                    Streams
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {data?.streams.length ?? 0} related streams for this thread
                  </div>
                </div>

                <div className="h-0 min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
                  {loading && !data ? (
                    <div className="flex items-center gap-2 rounded-xl border border-border-base px-3 py-3 text-sm text-muted-foreground">
                      <Loader2 className="size-4 animate-spin" aria-hidden />
                      Loading streams...
                    </div>
                  ) : data?.streams.length ? (
                    data.streams.map((stream) => (
                      <ReceiptStreamButton
                        key={stream.name}
                        active={stream.name === data.selectedStream}
                        name={stream.name}
                        updatedAt={stream.updatedAt}
                        receiptCount={stream.receiptCount}
                        category={stream.category}
                        onClick={() => {
                          setSelectedStream(stream.name)
                        }}
                      />
                    ))
                  ) : (
                    <div className="rounded-xl border border-dashed border-border-base px-3 py-3 text-sm text-muted-foreground">
                      No receipt streams are available for this thread yet.
                    </div>
                  )}
                </div>
              </div>
            </aside>

            <section className="min-h-0 min-w-0 overflow-hidden border-b border-border-base xl:border-r xl:border-b-0">
              <div className="flex h-full min-h-0 flex-col">
                <div className="border-b border-border-base px-4 py-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-foreground-strong">
                        {data?.selectedStream ?? 'Receipts'}
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {data
                          ? `${data.totalReceiptCount.toLocaleString()} receipts`
                          : 'Select a thread to inspect'}
                      </div>
                    </div>
                    {data?.boundObjectiveId ? (
                      <div className="rounded-full border border-border-base px-2.5 py-1 text-[11px] text-muted-foreground">
                        Objective {data.boundObjectiveId}
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="h-0 min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4 pb-6">
                  {error ? (
                    <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
                      {error}
                    </div>
                  ) : null}

                  {loading && !data ? (
                    <div className="flex items-center gap-2 rounded-xl border border-border-base px-4 py-3 text-sm text-muted-foreground">
                      <Loader2 className="size-4 animate-spin" aria-hidden />
                      Loading receipts...
                    </div>
                  ) : data?.records.length ? (
                    data.records.map((record) => (
                      <ReceiptRecordCard
                        key={record.hash}
                        record={record}
                        selected={record.hash === selectedReceipt?.hash}
                        onSelect={() => setSelectedReceiptHash(record.hash)}
                      />
                    ))
                  ) : (
                    <div className="rounded-xl border border-dashed border-border-base px-4 py-3 text-sm text-muted-foreground">
                      No receipts were found for the selected stream.
                    </div>
                  )}
                </div>
              </div>
            </section>

            <aside className="col-span-1 min-h-0 min-w-0 overflow-hidden bg-surface-raised/40 xl:col-span-1">
              <div className="flex h-full min-h-0 flex-col">
                <div className="border-b border-border-base px-4 py-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-foreground-strong">
                    <Workflow className="size-4" aria-hidden />
                    Details
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    Timeline, metadata, and raw receipt payload.
                  </div>
                </div>

                <div className="h-0 min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 pb-6">
                  <div className="rounded-2xl border border-border-base bg-surface-base px-4 py-3">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                      Thread
                    </div>
                    <div className="mt-2 break-words text-sm text-foreground-strong">
                      {data?.title?.trim() || resolvedThreadId || 'No active thread'}
                    </div>
                    {data?.latestRunId ? (
                      <div className="mt-2 text-xs text-muted-foreground">
                        Latest run {data.latestRunId}
                      </div>
                    ) : null}
                    {data?.generationStatus ? (
                      <div className="mt-1 text-xs text-muted-foreground">
                        Status {data.generationStatus}
                      </div>
                    ) : null}
                  </div>

                  <div className="rounded-2xl border border-border-base bg-surface-base px-4 py-3">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                      Timeline
                    </div>
                    <div className="mt-3 space-y-2">
                      {data?.timeline.length ? (
                        data.timeline.map((entry) => (
                          <div
                            key={entry.label}
                            className="flex items-center justify-between gap-3 text-sm"
                          >
                            <span className="min-w-0 truncate text-foreground-strong">
                              {entry.label}
                            </span>
                            <span className="shrink-0 text-muted-foreground">
                              {entry.count}
                            </span>
                          </div>
                        ))
                      ) : (
                        <div className="text-sm text-muted-foreground">
                          No timeline data yet.
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-border-base bg-surface-base px-4 py-3">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                      Selected Receipt
                    </div>
                    {selectedReceipt ? (
                      <>
                        <div className="mt-2 text-sm font-medium text-foreground-strong">
                          {selectedReceipt.type}
                        </div>
                        <div className="mt-1 break-all font-mono text-[11px] text-muted-foreground">
                          {selectedReceipt.hash}
                        </div>
                        <div className="mt-2 text-sm text-foreground-strong">
                          {selectedReceipt.summary}
                        </div>
                        <div className="mt-2 text-xs text-muted-foreground">
                          Stream seq {selectedReceipt.streamSeq} · Global seq{' '}
                          {selectedReceipt.globalSeq}
                        </div>
                        <pre className="mt-3 max-h-[240px] overflow-auto rounded-xl border border-border-base bg-background px-3 py-3 text-[11px] leading-5 text-muted-foreground whitespace-pre-wrap">
                          {selectedReceipt.rawJson}
                        </pre>
                      </>
                    ) : (
                      <div className="mt-2 text-sm text-muted-foreground">
                        Select a receipt to inspect its raw payload.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </aside>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
