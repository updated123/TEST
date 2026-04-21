import { PgClient } from '@effect/sql-pg'
import { Effect } from 'effect'
import { MessagePersistenceError } from '@/lib/backend/chat/domain/errors'
import {
  formatSqlClientCause,
  sqlJson,
} from '@/lib/backend/server-effect/services/upstream-postgres.service'
import {
  nextBranchIndexForParent,
  normalizeThreadActiveChildMap,
} from '../helpers'
import type { MessageStoreServiceShape } from '../../message-store.service'

function serializeJson(input: unknown): string | null {
  return input === undefined ? null : JSON.stringify(input)
}

export const makeStartAssistantMessageOperation =
  ({ sql }: {
    readonly sql: PgClient.PgClient
  }): MessageStoreServiceShape['startAssistantMessage'] => {
    /**
     * Creates the durable assistant shell before a detached Receipt job finishes.
     * This lets Zero rehydrate the in-progress answer after reload while the
     * terminal completion still updates the same message id through finalization.
     */
    return Effect.fn('MessageStoreService.startAssistantMessage')(
      ({
        threadDbId,
        threadModel,
        threadId,
        userId,
        assistantMessageId,
        parentMessageId,
        branchAnchorMessageId,
        regenSourceMessageId,
        initialContent,
        modelParams,
        requestId,
      }) =>
        Effect.gen(function* () {
          const now = Date.now()

          yield* sql.withTransaction(
            Effect.gen(function* () {
              const [thread] = yield* sql<{
                active_child_by_parent: unknown
              }>`
                select active_child_by_parent
                from threads
                where id = ${threadDbId}
                  and user_id = ${userId}
                limit 1
              `

              if (!thread) {
                return yield* Effect.fail(new Error('thread not found'))
              }

              const [existing] = yield* sql<{ id: string }>`
                select id
                from messages
                where id = ${assistantMessageId}
                  and user_id = ${userId}
                limit 1
              `

              if (existing) {
                yield* sql`
                  update messages
                  set
                    content = ${initialContent},
                    reasoning = null,
                    status = 'streaming',
                    updated_at = ${now},
                    model_params = ${serializeJson(modelParams)}::jsonb,
                    server_error = null
                  where id = ${existing.id}
                    and user_id = ${userId}
                `
              } else {
                const [nextBranchIndexRow] = yield* sql<{
                  next_branch_index: number
                }>`
                  select coalesce(max(branch_index), 0) + 1 as next_branch_index
                  from messages
                  where thread_id = ${threadId}
                    and user_id = ${userId}
                    and parent_message_id is not distinct from ${
                      parentMessageId ?? null
                    }
                `
                const branchIndex =
                  nextBranchIndexRow?.next_branch_index ??
                  nextBranchIndexForParent({
                    messages: [],
                    parentMessageId,
                  })

                yield* sql`
                  insert into messages (
                    id,
                    message_id,
                    thread_id,
                    user_id,
                    content,
                    reasoning,
                    status,
                    parent_message_id,
                    branch_index,
                    branch_anchor_message_id,
                    regen_source_message_id,
                    role,
                    created_at,
                    updated_at,
                    model,
                    attachments_ids,
                    model_params,
                    server_error
                  ) values (
                    ${assistantMessageId},
                    ${assistantMessageId},
                    ${threadId},
                    ${userId},
                    ${initialContent},
                    null,
                    'streaming',
                    ${parentMessageId ?? null},
                    ${branchIndex},
                    ${branchAnchorMessageId ?? null},
                    ${regenSourceMessageId ?? null},
                    'assistant',
                    ${now},
                    ${now},
                    ${threadModel},
                    ${sqlJson(sql, [])},
                    ${serializeJson(modelParams)}::jsonb,
                    null
                  )
                `
              }

              const activeChildByParent = normalizeThreadActiveChildMap(
                thread.active_child_by_parent,
              )
              if (parentMessageId) {
                activeChildByParent[parentMessageId] = assistantMessageId
              }

              yield* sql`
                update threads
                set
                  active_child_by_parent = ${
                    sqlJson(sql, activeChildByParent)
                  },
                  generation_status = 'generation',
                  updated_at = ${now},
                  last_message_at = ${now}
                where id = ${threadDbId}
                  and user_id = ${userId}
              `
            }),
          )
        }).pipe(
          Effect.mapError((error) =>
            new MessagePersistenceError({
              message: 'Failed to start assistant message',
              requestId,
              threadId,
              cause: formatSqlClientCause(error),
            }),
          ),
        ),
    )
  }
