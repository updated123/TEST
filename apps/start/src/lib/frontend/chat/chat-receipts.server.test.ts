import { beforeEach, describe, expect, it, vi } from 'vitest'

const getSessionFromHeadersMock = vi.fn()
const runUpstreamPostgresEffectMock = vi.fn()
const syncChangedChatContextProjectionsMock = vi.fn()
const readSessionHistoryMock = vi.fn()
const readReceiptsByStreamMock = vi.fn()

vi.mock('@tanstack/react-start/server', () => ({
  getRequestHeaders: () => new Headers(),
}))

vi.mock('@/lib/backend/auth/services/server-session.service', () => ({
  getSessionFromHeaders: (...args: readonly unknown[]) =>
    getSessionFromHeadersMock(...args),
}))

vi.mock('@/lib/backend/server-effect/runtime/upstream-postgres-runtime', () => ({
  runUpstreamPostgresEffect: (...args: readonly unknown[]) =>
    runUpstreamPostgresEffectMock(...args),
}))

vi.mock('@/lib/backend/receipt', () => ({
  appChatSessionStream: (threadId: string) => `app-chat/${threadId}`,
  buildReceiptTimeline: () => [],
  countReceiptsInStream: () => 0,
  getReceiptDb: () => ({
    read: <T>(operation: () => T) => operation(),
    sqlite: {
      query: () => ({
        get: () => null,
      }),
    },
  }),
  listReceiptStreams: () => [],
  readReceiptsByStream: (...args: readonly unknown[]) =>
    readReceiptsByStreamMock(...args),
  readSessionHistory: (...args: readonly unknown[]) =>
    readSessionHistoryMock(...args),
  resolveReceiptDataDir: () => '.receipt',
  resolveReceiptTenantDataDir: () => Promise.resolve('.receipt/tenants/org-1/receipt'),
  syncChangedChatContextProjections: (...args: readonly unknown[]) =>
    syncChangedChatContextProjectionsMock(...args),
}))

describe('getChatReceiptViewerDataAction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('does not read Receipt storage when the user cannot access the thread', async () => {
    getSessionFromHeadersMock.mockResolvedValue({
      session: {
        id: 'session-1',
        userId: 'user-1',
        activeOrganizationId: 'org-1',
      },
      user: {
        id: 'user-1',
        email: 'user@example.com',
      },
    })
    runUpstreamPostgresEffectMock.mockResolvedValue(false)

    const { getChatReceiptViewerDataAction } = await import(
      './chat-receipts.server'
    )

    await expect(
      getChatReceiptViewerDataAction({ threadId: 'thread-owned-by-other' }),
    ).resolves.toBeNull()

    expect(runUpstreamPostgresEffectMock).toHaveBeenCalledTimes(1)
    expect(syncChangedChatContextProjectionsMock).not.toHaveBeenCalled()
    expect(readSessionHistoryMock).not.toHaveBeenCalled()
    expect(readReceiptsByStreamMock).not.toHaveBeenCalled()
  })
})
