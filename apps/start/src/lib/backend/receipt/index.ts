/**
 * Stable import boundary for the vendored Receipt runtime.
 *
 * The app should consume Receipt through this module while the migration
 * replaces native chat persistence with Receipt-backed orchestration. The
 * boundary uses direct source-path imports so the server can resolve Receipt
 * before the next workspace install links the new packages.
 */
export * as receiptDbSchema from '../../../../../../packages/receipt-app/src/db/schema.ts'
