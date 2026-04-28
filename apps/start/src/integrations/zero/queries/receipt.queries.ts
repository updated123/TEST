import { defineQuery } from '@rocicorp/zero'
import { z } from 'zod'
import { getOrgContext } from '../org-access'
import { zql } from '../zql'

const scopedChatArgs = z.object({
  chatId: z.string().trim().min(1),
})

const scopedScopeArgs = z.object({
  scope: z.string().trim().min(1),
  limit: z.number().int().positive().max(200).optional(),
})

const recentProjectionArgs = z.object({
  limit: z.number().int().positive().max(100).optional(),
})

/**
 * Receipt-backed debug and engineering-state queries. These are intentionally
 * read-only and org-scoped so the app can inspect canonical Receipt
 * projections without bypassing Better Auth / active-organization checks.
 */
export const receiptQueryDefinitions = {
  receipt: {
    recentObjectives: defineQuery(recentProjectionArgs, ({ args, ctx }) => {
      const scoped = getOrgContext(ctx)
      let q = zql.receiptObjectiveProjection
        .where('userId', ctx.userID)
        .orderBy('updatedAt', 'desc')
        .limit(args.limit ?? 25)

      if (scoped?.organizationId) {
        q = q.where('ownerOrgId', scoped.organizationId)
      }

      return q
    }),
    recentJobs: defineQuery(recentProjectionArgs, ({ args, ctx }) => {
      const scoped = getOrgContext(ctx)
      let q = zql.receiptJobProjection
        .where('userId', ctx.userID)
        .orderBy('updatedAt', 'desc')
        .limit(args.limit ?? 25)

      if (scoped?.organizationId) {
        q = q.where('ownerOrgId', scoped.organizationId)
      }

      return q
    }),
    chatContextByChatId: defineQuery(scopedChatArgs, ({ args, ctx }) => {
      const scoped = getOrgContext(ctx)
      let q = zql.receiptChatContextProjection
        .where('chatId', args.chatId)
        .where('profileId', 'app-chat')
        .where('userId', ctx.userID)

      if (scoped?.organizationId) {
        q = q.where('ownerOrgId', scoped.organizationId)
      }

      return q.one()
    }),
    chatContextsByChatId: defineQuery(scopedChatArgs, ({ args, ctx }) => {
      const scoped = getOrgContext(ctx)
      let q = zql.receiptChatContextProjection
        .where('chatId', args.chatId)
        .where('userId', ctx.userID)

      if (scoped?.organizationId) {
        q = q.where('ownerOrgId', scoped.organizationId)
      }

      return q.orderBy('updatedAt', 'desc').limit(8)
    }),
    sessionMessagesByChatId: defineQuery(scopedChatArgs, ({ args, ctx }) => {
      const scoped = getOrgContext(ctx)
      let q = zql.receiptSessionMessage
        .where('chatId', args.chatId)
        .where('userId', ctx.userID)
        .orderBy('ts', 'asc')

      if (scoped?.organizationId) {
        q = q.where('ownerOrgId', scoped.organizationId)
      }

      return q
    }),
    memoryEntriesByScope: defineQuery(scopedScopeArgs, ({ args, ctx }) => {
      const scoped = getOrgContext(ctx)
      let q = zql.receiptMemoryEntry
        .where('scope', args.scope)
        .where('userId', ctx.userID)
        .orderBy('ts', 'desc')
        .limit(args.limit ?? 50)

      if (scoped?.organizationId) {
        q = q.where('ownerOrgId', scoped.organizationId)
      }

      return q
    }),
    memoryAccessesByScope: defineQuery(scopedScopeArgs, ({ args, ctx }) => {
      const scoped = getOrgContext(ctx)
      let q = zql.receiptMemoryAccess
        .where('scope', args.scope)
        .where('userId', ctx.userID)
        .orderBy('ts', 'desc')
        .limit(args.limit ?? 50)

      if (scoped?.organizationId) {
        q = q.where('ownerOrgId', scoped.organizationId)
      }

      return q
    }),
  },
}
