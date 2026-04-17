import {
  createSchema,
  table,
  string,
  number,
  boolean,
  json,
  enumeration,
  relationships,
} from '@rocicorp/zero'
import type { ChatErrorCode } from '@/lib/shared/chat-contracts/error-codes'
import type { ChatErrorI18nKey } from '@/lib/shared/chat-contracts/error-i18n'

// ---------------------------------------------------------------------------
// Table definitions
// ---------------------------------------------------------------------------

/**
 * Better Auth stores organization membership data in the same Postgres
 * database as the rest of the app. These table definitions intentionally map
 * only the fields needed by the members settings page so Zero can serve the
 * directory locally without duplicating the full auth model.
 */
const user = table('user')
  .from('user')
  .columns({
    id: string(),
    name: string(),
    email: string(),
    image: string().optional(),
  })
  .primaryKey('id')

const organization = table('organization')
  .from('organization')
  .columns({
    id: string(),
    name: string(),
    slug: string(),
    logo: string().optional(),
  })
  .primaryKey('id')

const member = table('member')
  .from('member')
  .columns({
    id: string(),
    organizationId: string(),
    userId: string(),
    role: string(),
  })
  .primaryKey('id')

const invitation = table('invitation')
  .from('invitation')
  .columns({
    id: string(),
    organizationId: string(),
    email: string(),
    role: string(),
    status: string(),
  })
  .primaryKey('id')

const orgAiPolicy = table('orgAiPolicy')
  .from('org_ai_policy')
  .columns({
    id: string(),
    organizationId: string().from('organization_id'),
    disabledProviderIds: json<readonly string[]>()
      .from('disabled_provider_ids'),
    disabledModelIds: json<readonly string[]>().from('disabled_model_ids'),
    complianceFlags: json<Record<string, boolean>>().from('compliance_flags'),
    providerNativeToolsEnabled: boolean()
      .from('provider_native_tools_enabled')
      .optional(),
    externalToolsEnabled: boolean().from('external_tools_enabled').optional(),
    disabledToolKeys: json<readonly string[]>()
      .from('disabled_tool_keys'),
    orgKnowledgeEnabled: boolean().from('org_knowledge_enabled').optional(),
    providerKeyStatus: json<{
      syncedAt: number
      hasAnyProviderKey: boolean
      providers: {
        openai: boolean
        anthropic: boolean
      }
    }>().from('provider_key_status'),
    enforcedModeId: string().from('enforced_mode_id').optional(),
    updatedAt: number().from('updated_at'),
  })
  .primaryKey('id')

const orgBillingAccount = table('orgBillingAccount')
  .from('org_billing_account')
  .columns({
    id: string(),
    organizationId: string().from('organization_id'),
    provider: string(),
    providerCustomerId: string().from('provider_customer_id').optional(),
    status: string(),
    createdAt: number().from('created_at'),
    updatedAt: number().from('updated_at'),
  })
  .primaryKey('id')

const orgSubscription = table('orgSubscription')
  .from('org_subscription')
  .columns({
    id: string(),
    organizationId: string().from('organization_id'),
    billingAccountId: string().from('billing_account_id'),
    providerSubscriptionId: string().from('provider_subscription_id').optional(),
    planId: string().from('plan_id'),
    billingInterval: string().from('billing_interval').optional(),
    seatCount: number().from('seat_count').optional(),
    status: string(),
    currentPeriodStart: number().from('current_period_start').optional(),
    currentPeriodEnd: number().from('current_period_end').optional(),
    cancelAtPeriodEnd: boolean().from('cancel_at_period_end').optional(),
    scheduledPlanId: string().from('scheduled_plan_id').optional(),
    scheduledSeatCount: number().from('scheduled_seat_count').optional(),
    scheduledChangeEffectiveAt: number()
      .from('scheduled_change_effective_at')
      .optional(),
    pendingChangeReason: string().from('pending_change_reason').optional(),
    metadata: json<Record<string, string | number | boolean | null>>(),
    createdAt: number().from('created_at'),
    updatedAt: number().from('updated_at'),
  })
  .primaryKey('id')

const orgEntitlementSnapshot = table('orgEntitlementSnapshot')
  .from('org_entitlement_snapshot')
  .columns({
    organizationId: string().from('organization_id'),
    planId: string().from('plan_id'),
    billingProvider: string().from('billing_provider'),
    subscriptionStatus: string().from('subscription_status'),
    seatCount: number().from('seat_count').optional(),
    activeMemberCount: number().from('active_member_count'),
    pendingInvitationCount: number().from('pending_invitation_count'),
    isOverSeatLimit: boolean().from('is_over_seat_limit'),
    effectiveFeatures: json<Record<string, boolean | string | number>>()
      .from('effective_features'),
    usagePolicy: json<Record<string, boolean | string | number>>()
      .from('usage_policy'),
    usageSyncStatus: string().from('usage_sync_status'),
    usageSyncError: string().from('usage_sync_error').optional(),
    computedAt: number().from('computed_at'),
    version: number(),
  })
  .primaryKey('organizationId')

const orgMemberAccess = table('orgMemberAccess')
  .from('org_member_access')
  .columns({
    id: string(),
    organizationId: string().from('organization_id'),
    userId: string().from('user_id'),
    status: string(),
    reasonCode: string().from('reason_code').optional(),
    suspendedAt: number().from('suspended_at').optional(),
    reactivatedAt: number().from('reactivated_at').optional(),
    sourceSubscriptionId: string().from('source_subscription_id').optional(),
    createdAt: number().from('created_at'),
    updatedAt: number().from('updated_at'),
  })
  .primaryKey('id')

const orgUserUsageSummary = table('orgUserUsageSummary')
  .from('org_user_usage_summary')
  .columns({
    id: string(),
    organizationId: string().from('organization_id'),
    userId: string().from('user_id'),
    kind: enumeration<'free' | 'paid'>(),
    seatIndex: number().from('seat_index').optional(),
    monthlyUsedPercent: number().from('monthly_used_percent'),
    monthlyRemainingPercent: number().from('monthly_remaining_percent'),
    monthlyResetAt: number().from('monthly_reset_at'),
    createdAt: number().from('created_at'),
    updatedAt: number().from('updated_at'),
  })
  .primaryKey('id')

const thread = table('thread')
  .from('threads')
  .columns({
    id: string(),
    threadId: string().from('thread_id'),
    title: string(),
    createdAt: number().from('created_at'),
    updatedAt: number().from('updated_at'),
    lastMessageAt: number().from('last_message_at'),
    generationStatus: enumeration<
      'pending' | 'generation' | 'completed' | 'failed'
    >()
      .from('generation_status'),
    visibility: enumeration<'visible' | 'archived'>(),
    userSetTitle: boolean().from('user_set_title').optional(),
    userId: string().from('user_id'),
    model: string(),
    reasoningEffort: enumeration<
      'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    >()
      .from('reasoning_effort')
      .optional(),
    responseStyle: enumeration<
      'regular' | 'learning' | 'technical' | 'concise'
    >()
      .from('response_style')
      .optional(),
    pinned: boolean(),
    activeChildByParent: json<Record<string, string>>()
      .from('active_child_by_parent'),
    branchVersion: number().from('branch_version'),
    shareId: string().from('share_id').optional(),
    shareStatus: enumeration<'active' | 'revoked'>()
      .from('share_status')
      .optional(),
    sharedAt: number().from('shared_at').optional(),
    allowAttachments: boolean().from('allow_attachments').optional(),
    orgOnly: boolean().from('org_only').optional(),
    shareName: boolean().from('share_name').optional(),
    ownerOrgId: string().from('owner_org_id').optional(),
    customInstructionId: string().from('custom_instruction_id').optional(),
    modeId: string().from('mode_id').optional(),
    disabledToolKeys: json<readonly string[]>()
      .from('disabled_tool_keys')
      .optional(),
    contextWindowMode: enumeration<'standard' | 'max'>()
      .from('context_window_mode')
      .optional(),
  })
  .primaryKey('id')

const message = table('message')
  .from('messages')
  .columns({
    id: string(),
    messageId: string().from('message_id'),
    threadId: string().from('thread_id'),
    userId: string().from('user_id'),
    reasoning: string().optional(),
    content: string(),
    status: enumeration<
      | 'waiting'
      | 'thinking'
      | 'streaming'
      | 'done'
      | 'error'
      | 'error.rejected'
      | 'deleted'
      | 'cancelled'
    >(),
    updated_at: number().optional(),
    parentMessageId: string().from('parent_message_id').optional(),
    branchIndex: number().from('branch_index'),
    branchAnchorMessageId: string()
      .from('branch_anchor_message_id')
      .optional(),
    regenSourceMessageId: string()
      .from('regen_source_message_id')
      .optional(),
    role: enumeration<'user' | 'assistant' | 'system'>(),
    created_at: number(),
    serverError: json<{
      type: string
      message: string
      code?: ChatErrorCode
      i18nKey?: ChatErrorI18nKey
    }>()
      .from('server_error')
      .optional(),
    model: string(),
    attachmentsIds: json<readonly string[]>().from('attachments_ids'),
    sources: json<
      readonly { sourceId: string; url: string; title?: string }[]
    >().optional(),
    modelParams: json<{
      temperature?: number
      topP?: number
      topK?: number
      reasoningEffort?:
        | 'none'
        | 'minimal'
        | 'low'
        | 'medium'
        | 'high'
        | 'xhigh'
        | 'max'
      includeSearch?: boolean
    }>()
      .from('model_params')
      .optional(),
    providerMetadata: json().from('provider_metadata').optional(),
    generationMetadata: json().from('generation_metadata').optional(),
    publicCost: number().from('public_cost').optional(),
    inputTokens: number().from('input_tokens').optional(),
    outputTokens: number().from('output_tokens').optional(),
    totalTokens: number().from('total_tokens').optional(),
    reasoningTokens: number().from('reasoning_tokens').optional(),
    textTokens: number().from('text_tokens').optional(),
    cacheReadTokens: number().from('cache_read_tokens').optional(),
    cacheWriteTokens: number().from('cache_write_tokens').optional(),
    noCacheTokens: number().from('no_cache_tokens').optional(),
    billableWebSearchCalls: number()
      .from('billable_web_search_calls')
      .optional(),
  })
  .primaryKey('id')

const receiptStream = table('receiptStream')
  .from('receipt_streams')
  .columns({
    name: string(),
    headHash: string().from('head_hash').optional(),
    receiptCount: number().from('receipt_count'),
    updatedAt: number().from('updated_at'),
    lastTs: number().from('last_ts').optional(),
  })
  .primaryKey('name')

const receiptReceipt = table('receiptReceipt')
  .from('receipt_receipts')
  .columns({
    globalSeq: number().from('global_seq'),
    stream: string(),
    streamSeq: number().from('stream_seq'),
    receiptId: string().from('receipt_id'),
    ts: number(),
    prevHash: string().from('prev_hash').optional(),
    hash: string(),
    eventType: string().from('event_type'),
    bodyJson: json().from('body_json'),
    hintsJson: json().from('hints_json').optional(),
  })
  .primaryKey('globalSeq')

const receiptBranch = table('receiptBranch')
  .from('receipt_branches')
  .columns({
    name: string(),
    parent: string().optional(),
    forkAt: number().from('fork_at').optional(),
    createdAt: number().from('created_at'),
  })
  .primaryKey('name')

const receiptProjectionOffset = table('receiptProjectionOffset')
  .from('receipt_projection_offsets')
  .columns({
    projector: string(),
    lastGlobalSeq: number().from('last_global_seq'),
    updatedAt: number().from('updated_at'),
  })
  .primaryKey('projector')

const receiptChangeLog = table('receiptChangeLog')
  .from('receipt_change_log')
  .columns({
    seq: number(),
    globalSeq: number().from('global_seq'),
    stream: string(),
    eventType: string().from('event_type'),
    changedAt: number().from('changed_at'),
  })
  .primaryKey('seq')

const receiptJobProjection = table('receiptJobProjection')
  .from('receipt_job_projection')
  .columns({
    jobId: string().from('job_id'),
    stream: string(),
    userId: string().from('user_id').optional(),
    ownerOrgId: string().from('owner_org_id').optional(),
    agentId: string().from('agent_id'),
    lane: string(),
    sessionKey: string().from('session_key').optional(),
    singletonMode: string().from('singleton_mode').optional(),
    payloadJson: json().from('payload_json'),
    status: string(),
    attempt: number(),
    maxAttempts: number().from('max_attempts'),
    createdAt: number().from('created_at'),
    updatedAt: number().from('updated_at'),
    leaseOwner: string().from('lease_owner').optional(),
    leaseUntil: number().from('lease_until').optional(),
    lastError: string().from('last_error').optional(),
    resultJson: json().from('result_json').optional(),
    canceledReason: string().from('canceled_reason').optional(),
    abortRequested: boolean().from('abort_requested').optional(),
    commandsJson: json().from('commands_json'),
  })
  .primaryKey('jobId')

const receiptJobPendingCommand = table('receiptJobPendingCommand')
  .from('receipt_job_pending_commands')
  .columns({
    commandId: string().from('command_id'),
    jobId: string().from('job_id'),
    command: string(),
    lane: string(),
    payloadJson: json().from('payload_json').optional(),
    byActor: string().from('by_actor').optional(),
    createdAt: number().from('created_at'),
    consumedAt: number().from('consumed_at').optional(),
  })
  .primaryKey('commandId')

const receiptObjectiveProjection = table('receiptObjectiveProjection')
  .from('receipt_objective_projection')
  .columns({
    objectiveId: string().from('objective_id'),
    stream: string(),
    userId: string().from('user_id').optional(),
    ownerOrgId: string().from('owner_org_id').optional(),
    title: string(),
    objectiveMode: string().from('objective_mode'),
    severity: number(),
    status: string(),
    archivedAt: number().from('archived_at').optional(),
    createdAt: number().from('created_at'),
    updatedAt: number().from('updated_at'),
    latestSummary: string().from('latest_summary').optional(),
    blockedReason: string().from('blocked_reason').optional(),
    integrationStatus: string().from('integration_status'),
    slotState: string().from('slot_state'),
    activeTaskCount: number().from('active_task_count'),
    readyTaskCount: number().from('ready_task_count'),
    taskCount: number().from('task_count'),
    stateJson: json().from('state_json'),
    projectionJson: json().from('projection_json'),
  })
  .primaryKey('objectiveId')

const receiptChatContextProjection = table('receiptChatContextProjection')
  .from('receipt_chat_context_projection')
  .columns({
    stream: string(),
    chatId: string().from('chat_id'),
    profileId: string().from('profile_id'),
    userId: string().from('user_id').optional(),
    ownerOrgId: string().from('owner_org_id').optional(),
    title: string().optional(),
    updatedAt: number().from('updated_at'),
    boundObjectiveId: string().from('bound_objective_id').optional(),
    latestRunId: string().from('latest_run_id').optional(),
    lastGlobalSeq: number().from('last_global_seq'),
    contextJson: json().from('context_json'),
    generationStatus: string().from('generation_status'),
    visibility: string(),
    pinned: boolean(),
    model: string().optional(),
    reasoningEffort: string().from('reasoning_effort').optional(),
    responseStyle: string().from('response_style').optional(),
    activeChildByParent: json<Record<string, string>>().from('active_child_by_parent'),
    branchVersion: number().from('branch_version'),
    shareId: string().from('share_id').optional(),
    shareStatus: string().from('share_status').optional(),
    sharedAt: number().from('shared_at').optional(),
    allowAttachments: boolean().from('allow_attachments').optional(),
    userSetTitle: boolean().from('user_set_title').optional(),
    modeId: string().from('mode_id').optional(),
    disabledToolKeys: json<readonly string[]>().from('disabled_tool_keys'),
    contextWindowMode: string().from('context_window_mode'),
  })
  .primaryKey('stream')

const receiptSessionMessage = table('receiptSessionMessage')
  .from('receipt_session_messages')
  .columns({
    messageId: string().from('message_id'),
    sessionStream: string().from('session_stream'),
    chatId: string().from('chat_id'),
    profileId: string().from('profile_id'),
    userId: string().from('user_id').optional(),
    ownerOrgId: string().from('owner_org_id').optional(),
    repoKey: string().from('repo_key'),
    runId: string().from('run_id'),
    role: string(),
    text: string(),
    ts: number(),
    orderKey: number().from('order_key'),
    receiptRefsJson: json().from('receipt_refs_json'),
    status: string(),
    model: string().optional(),
    reasoning: string().optional(),
    parentMessageId: string().from('parent_message_id').optional(),
    branchIndex: number().from('branch_index'),
    branchAnchorMessageId: string().from('branch_anchor_message_id').optional(),
    regenSourceMessageId: string().from('regen_source_message_id').optional(),
    attachmentsIds: json<readonly string[]>().from('attachments_ids'),
    sources: json().optional(),
    modelParams: json().from('model_params').optional(),
    providerMetadata: json().from('provider_metadata').optional(),
    generationMetadata: json().from('generation_metadata').optional(),
    serverError: json().from('server_error').optional(),
    inputTokens: number().from('input_tokens').optional(),
    outputTokens: number().from('output_tokens').optional(),
    totalTokens: number().from('total_tokens').optional(),
    reasoningTokens: number().from('reasoning_tokens').optional(),
    textTokens: number().from('text_tokens').optional(),
    cacheReadTokens: number().from('cache_read_tokens').optional(),
    cacheWriteTokens: number().from('cache_write_tokens').optional(),
    noCacheTokens: number().from('no_cache_tokens').optional(),
    billableWebSearchCalls: number().from('billable_web_search_calls').optional(),
  })
  .primaryKey('messageId')

const receiptMemoryEntry = table('receiptMemoryEntry')
  .from('receipt_memory_entries')
  .columns({
    entryId: string().from('entry_id'),
    scope: string(),
    userId: string().from('user_id').optional(),
    ownerOrgId: string().from('owner_org_id').optional(),
    text: string(),
    tagsJson: json().from('tags_json').optional(),
    metaJson: json().from('meta_json').optional(),
    ts: number(),
  })
  .primaryKey('entryId')

const receiptMemoryAccess = table('receiptMemoryAccess')
  .from('receipt_memory_accesses')
  .columns({
    accessId: string().from('access_id'),
    scope: string(),
    userId: string().from('user_id').optional(),
    ownerOrgId: string().from('owner_org_id').optional(),
    operation: string(),
    strategy: string(),
    query: string().optional(),
    limitCount: number().from('limit_count').optional(),
    maxChars: number().from('max_chars').optional(),
    fromTs: number().from('from_ts').optional(),
    toTs: number().from('to_ts').optional(),
    resultCount: number().from('result_count'),
    resultIdsJson: json().from('result_ids_json').optional(),
    summaryChars: number().from('summary_chars').optional(),
    metaJson: json().from('meta_json').optional(),
    ts: number(),
  })
  .primaryKey('accessId')

const receiptMemoryEmbedding = table('receiptMemoryEmbedding')
  .from('receipt_memory_embeddings')
  .columns({
    entryId: string().from('entry_id'),
    scope: string(),
    userId: string().from('user_id').optional(),
    ownerOrgId: string().from('owner_org_id').optional(),
    vectorJson: json().from('vector_json'),
    updatedAt: number().from('updated_at'),
  })
  .primaryKey('entryId')

const attachment = table('attachment')
  .from('attachments')
  .columns({
    id: string(),
    messageId: string().from('message_id').optional(),
    threadId: string().from('thread_id').optional(),
    userId: string().from('user_id'),
    fileKey: string().from('file_key'),
    attachmentUrl: string().from('attachment_url'),
    fileName: string().from('file_name'),
    mimeType: string().from('mime_type'),
    fileSize: number().from('file_size'),
    embeddingStatus: string().from('embedding_status').optional(),
    ownerOrgId: string().from('owner_org_id').optional(),
    workspaceId: string().from('workspace_id').optional(),
    accessScope: enumeration<'user' | 'workspace' | 'org'>()
      .from('access_scope')
      .optional(),
    orgKnowledgeKind: string().from('org_knowledge_kind').optional(),
    orgKnowledgeActive: boolean().from('org_knowledge_active').optional(),
    accessGroupIds: json<readonly string[]>().from('access_group_ids').optional(),
    vectorIndexedAt: number().from('vector_indexed_at').optional(),
    vectorError: string().from('vector_error').optional(),
    status: enumeration<'deleted' | 'uploaded'>().optional(),
    createdAt: number().from('created_at'),
    updatedAt: number().from('updated_at'),
  })
  .primaryKey('id')

// ---------------------------------------------------------------------------
// Relationships (optional; use for .related() in ZQL)
// ---------------------------------------------------------------------------

const organizationRelationships = relationships(organization, ({ many }) => ({
  members: many({
    sourceField: ['id'],
    destSchema: member,
    destField: ['organizationId'],
  }),
  invitations: many({
    sourceField: ['id'],
    destSchema: invitation,
    destField: ['organizationId'],
  }),
  billingAccounts: many({
    sourceField: ['id'],
    destSchema: orgBillingAccount,
    destField: ['organizationId'],
  }),
  subscriptions: many({
    sourceField: ['id'],
    destSchema: orgSubscription,
    destField: ['organizationId'],
  }),
  entitlementSnapshots: many({
    sourceField: ['id'],
    destSchema: orgEntitlementSnapshot,
    destField: ['organizationId'],
  }),
  orgAiPolicies: many({
    sourceField: ['id'],
    destSchema: orgAiPolicy,
    destField: ['organizationId'],
  }),
  memberAccess: many({
    sourceField: ['id'],
    destSchema: orgMemberAccess,
    destField: ['organizationId'],
  }),
  usageSummaries: many({
    sourceField: ['id'],
    destSchema: orgUserUsageSummary,
    destField: ['organizationId'],
  }),
}))

const memberRelationships = relationships(member, ({ one }) => ({
  organization: one({
    sourceField: ['organizationId'],
    destField: ['id'],
    destSchema: organization,
  }),
  user: one({
    sourceField: ['userId'],
    destField: ['id'],
    destSchema: user,
  }),
  access: one({
    sourceField: ['organizationId', 'userId'],
    destField: ['organizationId', 'userId'],
    destSchema: orgMemberAccess,
  }),
}))

const orgAiPolicyRelationships = relationships(orgAiPolicy, ({ one }) => ({
  organization: one({
    sourceField: ['organizationId'],
    destField: ['id'],
    destSchema: organization,
  }),
}))

const attachmentRelationships = relationships(attachment, ({ one }) => ({
  organization: one({
    sourceField: ['ownerOrgId'],
    destField: ['id'],
    destSchema: organization,
  }),
}))

const orgSubscriptionRelationships = relationships(orgSubscription, ({ one }) => ({
  organization: one({
    sourceField: ['organizationId'],
    destField: ['id'],
    destSchema: organization,
  }),
  billingAccount: one({
    sourceField: ['billingAccountId'],
    destField: ['id'],
    destSchema: orgBillingAccount,
  }),
}))

const orgUserUsageSummaryRelationships = relationships(orgUserUsageSummary, ({ one }) => ({
  organization: one({
    sourceField: ['organizationId'],
    destField: ['id'],
    destSchema: organization,
  }),
}))

const messageRelationships = relationships(message, ({ one }) => ({
  thread: one({
    sourceField: ['threadId'],
    destField: ['threadId'],
    destSchema: thread,
  }),
}))

// ---------------------------------------------------------------------------
// Schema export and default types
// ---------------------------------------------------------------------------

export const schema = createSchema({
  tables: [
    user,
    organization,
    member,
    invitation,
    orgAiPolicy,
    orgBillingAccount,
    orgSubscription,
    orgEntitlementSnapshot,
    orgMemberAccess,
    orgUserUsageSummary,
    thread,
    message,
    receiptStream,
    receiptReceipt,
    receiptBranch,
    receiptProjectionOffset,
    receiptChangeLog,
    receiptJobProjection,
    receiptJobPendingCommand,
    receiptObjectiveProjection,
    receiptChatContextProjection,
    receiptSessionMessage,
    receiptMemoryEntry,
    receiptMemoryAccess,
    receiptMemoryEmbedding,
    attachment,
  ],
  relationships: [
    organizationRelationships,
    memberRelationships,
    orgAiPolicyRelationships,
    attachmentRelationships,
    orgSubscriptionRelationships,
    orgUserUsageSummaryRelationships,
    messageRelationships,
  ],
})

export type Schema = typeof schema

/**
 * Auth context passed through Zero query/mutate endpoints.
 * `organizationId` is optional because users can browse without an active org,
 * but org-scoped queries/mutators must explicitly guard against that case.
 */
export type ZeroContext = {
  userID: string
  organizationId?: string
  isAnonymous: boolean
}

declare module '@rocicorp/zero' {
  interface DefaultTypes {
    schema: Schema
    context: ZeroContext
  }
}
