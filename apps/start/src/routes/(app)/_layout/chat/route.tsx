import { Outlet, createFileRoute, useLocation } from '@tanstack/react-router'
import { ChatProvider } from '@/components/chat'
import { ChatPageShell } from '@/components/chat/chat-page-shell'

export const Route = createFileRoute('/(app)/_layout/chat')({
  component: ChatLayout,
})

// Reserved segments that are not thread IDs (static chat pages).
const reservedSegments = new Set(['projects'])

function ChatLayout() {
  const { pathname, searchStr } = useLocation()

  const normalized = pathname.replace(/\/+$/, '')
  const maybeSegment = normalized.startsWith('/chat/')
    ? normalized.slice('/chat/'.length).split('/')[0]
    : undefined
  const decodedSegment = maybeSegment
    ? safeDecodeURIComponent(maybeSegment)
    : undefined
  const searchThreadId = resolveThreadIdFromSearch(searchStr)

  const threadId =
    decodedSegment && !reservedSegments.has(decodedSegment)
      ? decodedSegment
      : searchThreadId
  const objectiveId = resolveObjectiveIdFromSearch(searchStr)

  return (
    <ChatProvider threadId={threadId} objectiveId={objectiveId}>
      <ChatPageShell />
      <Outlet />
    </ChatProvider>
  )
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function resolveObjectiveIdFromSearch(searchStr: string): string | undefined {
  const params = new URLSearchParams(searchStr)
  return (
    params.get('objectiveId')?.trim() ||
    params.get('objective')?.trim() ||
    params.get('objectId')?.trim() ||
    undefined
  )
}

function resolveThreadIdFromSearch(searchStr: string): string | undefined {
  const params = new URLSearchParams(searchStr)
  return (
    params.get('threadId')?.trim() ||
    params.get('chatId')?.trim() ||
    params.get('chat')?.trim() ||
    undefined
  )
}
