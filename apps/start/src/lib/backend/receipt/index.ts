/**
 * Stable import boundary for the vendored Receipt runtime.
 *
 * The app should consume Receipt through this module while the migration
 * replaces native chat persistence with Receipt-backed orchestration. The
 * boundary uses direct source-path imports so the server can resolve Receipt
 * before the next workspace install links the new packages.
 */
export * as receiptDbSchema from '../../../../../../packages/receipt-app/src/db/schema.ts'
export { createServerComposition } from '../../../../../../packages/receipt-app/src/server/composition.ts'
export {
  APP_CHAT_PROFILE_ID,
  isAppChatSessionStream,
  parseAppChatSessionStream,
} from '../../../../../../packages/receipt-app/src/agents/app/chat-context.ts'
export { repoKeyForRoot } from '../../../../../../packages/receipt-app/src/services/factory-chat-profiles.ts'
export {
  syncChangedChatContextProjections,
  syncChatContextProjectionStream,
} from '../../../../../../packages/receipt-app/src/db/projectors.ts'
export {
  countReceiptsInStream,
  getReceiptDb,
  listReceiptStreams,
  readReceiptsByStream,
} from '../../../../../../packages/receipt-app/src/db/client.ts'
export { readSessionHistory } from '../../../../../../packages/receipt-app/src/services/session-history.ts'
export { buildReceiptTimeline } from '../../../../../../packages/receipt-app/src/adapters/receipt-tools.ts'
export type { AgentEvent } from '../../../../../../packages/receipt-app/src/modules/agent.ts'
export * from './chat-bridge'
