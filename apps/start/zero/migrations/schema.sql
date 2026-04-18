CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Zero upstream schema (run against ZERO_UPSTREAM_DB).
-- Single source of truth for a fresh DB. zero-cache replicates via publication
-- zero_data (created by zero-dev-reset after applying this file).
--
-- Execution order: Run db:reset (Better Auth migrate first, then zero-dev-reset)
-- so user/organization/member/invitation exist before this schema runs.

-- instance_settings
CREATE TABLE IF NOT EXISTS instance_settings (
  id TEXT PRIMARY KEY,
  setup_completed_at TIMESTAMPTZ,
  first_admin_user_id TEXT,
  signup_policy TEXT NOT NULL DEFAULT 'invite_only',
  signup_secret_hash TEXT,
  public_app_locked BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE instance_settings
ADD COLUMN IF NOT EXISTS setup_completed_at TIMESTAMPTZ;
ALTER TABLE instance_settings
ADD COLUMN IF NOT EXISTS first_admin_user_id TEXT;
ALTER TABLE instance_settings
ADD COLUMN IF NOT EXISTS signup_policy TEXT NOT NULL DEFAULT 'invite_only';
ALTER TABLE instance_settings
ADD COLUMN IF NOT EXISTS signup_secret_hash TEXT;
ALTER TABLE instance_settings
ADD COLUMN IF NOT EXISTS public_app_locked BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE instance_settings
ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE instance_settings
ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
DO $$
BEGIN
  ALTER TABLE instance_settings
  ADD CONSTRAINT instance_settings_signup_policy_check
  CHECK (signup_policy IN ('invite_only', 'shared_secret', 'open'));
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;
INSERT INTO instance_settings (
  id,
  signup_policy,
  public_app_locked
)
VALUES (
  'default',
  'invite_only',
  TRUE
)
ON CONFLICT (id) DO NOTHING;

-- threads
CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  last_message_at BIGINT NOT NULL,
  generation_status TEXT NOT NULL,
  visibility TEXT NOT NULL,
  user_set_title BOOLEAN,
  user_id TEXT NOT NULL,
  model TEXT NOT NULL,
  response_style TEXT,
  pinned BOOLEAN NOT NULL,
  active_child_by_parent JSONB NOT NULL DEFAULT '{}'::jsonb,
  branch_version BIGINT NOT NULL DEFAULT 1,
  share_id TEXT,
  share_status TEXT,
  shared_at BIGINT,
  allow_attachments BOOLEAN,
  org_only BOOLEAN,
  share_name BOOLEAN,
  owner_org_id TEXT,
  custom_instruction_id TEXT,
  reasoning_effort TEXT,
  mode_id TEXT,
  disabled_tool_keys JSONB NOT NULL DEFAULT '[]'::jsonb,
  context_window_mode TEXT NOT NULL DEFAULT 'standard'
);
ALTER TABLE threads
ADD COLUMN IF NOT EXISTS active_child_by_parent JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE threads
ADD COLUMN IF NOT EXISTS branch_version BIGINT NOT NULL DEFAULT 1;
ALTER TABLE threads
ADD COLUMN IF NOT EXISTS mode_id TEXT;
ALTER TABLE threads
ADD COLUMN IF NOT EXISTS disabled_tool_keys JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE threads
ADD COLUMN IF NOT EXISTS context_window_mode TEXT NOT NULL DEFAULT 'standard';
CREATE INDEX IF NOT EXISTS threads_user_id ON threads (user_id);
CREATE INDEX IF NOT EXISTS threads_thread_id ON threads (thread_id);
CREATE INDEX IF NOT EXISTS threads_user_updated ON threads (user_id, updated_at);
CREATE INDEX IF NOT EXISTS threads_user_org_visibility_updated
  ON threads (user_id, owner_org_id, visibility, updated_at DESC);
CREATE INDEX IF NOT EXISTS threads_share_id ON threads (share_id);
CREATE INDEX IF NOT EXISTS threads_reasoning_effort ON threads (reasoning_effort);
CREATE INDEX IF NOT EXISTS threads_context_window_mode ON threads (context_window_mode);
CREATE INDEX IF NOT EXISTS threads_title_search_fts
  ON threads
  USING GIN (to_tsvector('simple', COALESCE(title, '')));
CREATE INDEX IF NOT EXISTS threads_title_search_trgm
  ON threads
  USING GIN (LOWER(title) gin_trgm_ops);

-- messages
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  reasoning TEXT,
  content TEXT NOT NULL,
  status TEXT NOT NULL,
  updated_at BIGINT,
  parent_message_id TEXT,
  branch_index INTEGER NOT NULL DEFAULT 1,
  branch_anchor_message_id TEXT,
  regen_source_message_id TEXT,
  role TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  server_error JSONB,
  model TEXT NOT NULL,
  attachments_ids JSONB NOT NULL,
  sources JSONB,
  model_params JSONB,
  provider_metadata JSONB,
  generation_metadata JSONB,
  ai_cost DOUBLE PRECISION,
  public_cost DOUBLE PRECISION,
  used_byok BOOLEAN,
  input_tokens BIGINT,
  output_tokens BIGINT,
  total_tokens BIGINT,
  reasoning_tokens BIGINT,
  text_tokens BIGINT,
  cache_read_tokens BIGINT,
  cache_write_tokens BIGINT,
  no_cache_tokens BIGINT,
  billable_web_search_calls BIGINT
);
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS parent_message_id TEXT;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS branch_index INTEGER NOT NULL DEFAULT 1;
DO $$
BEGIN
  ALTER TABLE messages
  ADD CONSTRAINT messages_branch_index_positive CHECK (branch_index >= 1);
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS branch_anchor_message_id TEXT;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS regen_source_message_id TEXT;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS generation_metadata JSONB;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS ai_cost DOUBLE PRECISION;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS public_cost DOUBLE PRECISION;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS used_byok BOOLEAN;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS input_tokens BIGINT;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS output_tokens BIGINT;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS total_tokens BIGINT;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS reasoning_tokens BIGINT;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS text_tokens BIGINT;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS cache_read_tokens BIGINT;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS cache_write_tokens BIGINT;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS no_cache_tokens BIGINT;
ALTER TABLE messages
ADD COLUMN IF NOT EXISTS billable_web_search_calls BIGINT;
CREATE INDEX IF NOT EXISTS messages_thread_id ON messages (thread_id);
CREATE INDEX IF NOT EXISTS messages_thread_user ON messages (thread_id, user_id);
CREATE INDEX IF NOT EXISTS messages_user ON messages (user_id);
CREATE INDEX IF NOT EXISTS messages_thread_created ON messages (thread_id, created_at);
CREATE INDEX IF NOT EXISTS messages_thread_parent ON messages (thread_id, parent_message_id);
CREATE INDEX IF NOT EXISTS messages_user_ai_cost ON messages (user_id, ai_cost);
CREATE INDEX IF NOT EXISTS messages_user_public_cost ON messages (user_id, public_cost);
CREATE INDEX IF NOT EXISTS messages_user_total_tokens ON messages (user_id, total_tokens);
CREATE INDEX IF NOT EXISTS messages_content_search_fts
  ON messages
  USING GIN (to_tsvector('simple', COALESCE(content, '')));
CREATE INDEX IF NOT EXISTS messages_content_search_trgm
  ON messages
  USING GIN (LOWER(content) gin_trgm_ops)
  WHERE status = 'done' AND role IN ('user', 'assistant');
CREATE INDEX IF NOT EXISTS messages_user_created_desc
  ON messages (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS messages_user_thread_search_scope
  ON messages (user_id, thread_id, created_at DESC)
  WHERE status = 'done' AND role IN ('user', 'assistant');

-- org_ai_policy
CREATE TABLE IF NOT EXISTS org_ai_policy (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL UNIQUE,
  disabled_provider_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  disabled_model_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  compliance_flags JSONB NOT NULL DEFAULT '{}'::jsonb,
  provider_native_tools_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  external_tools_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  disabled_tool_keys JSONB NOT NULL DEFAULT '[]'::jsonb,
  org_knowledge_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  active_org_knowledge_count BIGINT NOT NULL DEFAULT 0,
  provider_key_status JSONB NOT NULL DEFAULT '{"syncedAt": 0, "hasAnyProviderKey": false, "providers": {"openai": false, "anthropic": false}}'::jsonb,
  enforced_mode_id TEXT,
  version BIGINT NOT NULL DEFAULT 1,
  updated_at BIGINT NOT NULL
);
ALTER TABLE org_ai_policy
ADD COLUMN IF NOT EXISTS provider_key_status JSONB NOT NULL DEFAULT '{"syncedAt": 0, "hasAnyProviderKey": false, "providers": {"openai": false, "anthropic": false}}'::jsonb;
ALTER TABLE org_ai_policy
ADD COLUMN IF NOT EXISTS enforced_mode_id TEXT;
ALTER TABLE org_ai_policy
ADD COLUMN IF NOT EXISTS provider_native_tools_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE org_ai_policy
ADD COLUMN IF NOT EXISTS external_tools_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE org_ai_policy
ADD COLUMN IF NOT EXISTS disabled_tool_keys JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE org_ai_policy
ADD COLUMN IF NOT EXISTS org_knowledge_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE org_ai_policy
ADD COLUMN IF NOT EXISTS active_org_knowledge_count BIGINT NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS org_ai_policy_organization_id ON org_ai_policy (organization_id);
CREATE INDEX IF NOT EXISTS org_ai_policy_updated_at ON org_ai_policy (updated_at);

-- org_provider_api_key
CREATE TABLE IF NOT EXISTS org_provider_api_key (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS org_provider_api_key_org_provider_unique
  ON org_provider_api_key (organization_id, provider_id);
CREATE INDEX IF NOT EXISTS org_provider_api_key_org_idx
  ON org_provider_api_key (organization_id);

-- org_billing_account
CREATE TABLE IF NOT EXISTS org_billing_account (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  provider_customer_id TEXT,
  status TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS org_billing_account_organization_id ON org_billing_account (organization_id);

-- org_subscription
CREATE TABLE IF NOT EXISTS org_subscription (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  billing_account_id TEXT NOT NULL,
  provider_subscription_id TEXT,
  plan_id TEXT NOT NULL,
  billing_interval TEXT,
  seat_count INTEGER,
  status TEXT NOT NULL,
  current_period_start BIGINT,
  current_period_end BIGINT,
  cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
  scheduled_plan_id TEXT,
  scheduled_seat_count INTEGER,
  scheduled_change_effective_at BIGINT,
  pending_change_reason TEXT,
  usage_policy_template_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS org_subscription_organization_id ON org_subscription (organization_id);
CREATE INDEX IF NOT EXISTS org_subscription_billing_account_id ON org_subscription (billing_account_id);
CREATE INDEX IF NOT EXISTS org_subscription_status ON org_subscription (status);

-- org_entitlement_snapshot
CREATE TABLE IF NOT EXISTS org_entitlement_snapshot (
  organization_id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  billing_provider TEXT NOT NULL,
  subscription_status TEXT NOT NULL,
  seat_count INTEGER,
  active_member_count INTEGER NOT NULL DEFAULT 0,
  pending_invitation_count INTEGER NOT NULL DEFAULT 0,
  is_over_seat_limit BOOLEAN NOT NULL DEFAULT FALSE,
  effective_features JSONB NOT NULL DEFAULT '{}'::jsonb,
  usage_policy JSONB NOT NULL DEFAULT '{}'::jsonb,
  usage_sync_status TEXT NOT NULL DEFAULT 'ok',
  usage_sync_error TEXT,
  computed_at BIGINT NOT NULL,
  version BIGINT NOT NULL DEFAULT 1
);

-- org_member_access
CREATE TABLE IF NOT EXISTS org_member_access (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL,
  reason_code TEXT,
  suspended_at BIGINT,
  reactivated_at BIGINT,
  source_subscription_id TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS org_member_access_org_user ON org_member_access (organization_id, user_id);
CREATE INDEX IF NOT EXISTS org_member_access_status ON org_member_access (status);

-- Better Auth owns user/organization; we add app-specific columns. Run db:reset so
-- auth migrations run first and these tables exist.
ALTER TABLE "user"
ADD COLUMN IF NOT EXISTS "stripeCustomerId" TEXT;

ALTER TABLE organization
ADD COLUMN IF NOT EXISTS "stripeCustomerId" TEXT;

CREATE TABLE IF NOT EXISTS subscription (
  id TEXT PRIMARY KEY,
  plan TEXT NOT NULL,
  "referenceId" TEXT NOT NULL,
  "stripeCustomerId" TEXT,
  "stripeSubscriptionId" TEXT,
  status TEXT NOT NULL DEFAULT 'incomplete',
  "periodStart" TIMESTAMPTZ,
  "periodEnd" TIMESTAMPTZ,
  "trialStart" TIMESTAMPTZ,
  "trialEnd" TIMESTAMPTZ,
  "cancelAtPeriodEnd" BOOLEAN DEFAULT FALSE,
  "cancelAt" TIMESTAMPTZ,
  "canceledAt" TIMESTAMPTZ,
  "endedAt" TIMESTAMPTZ,
  seats INTEGER,
  "billingInterval" TEXT,
  "stripeScheduleId" TEXT
);
CREATE INDEX IF NOT EXISTS subscription_reference_id ON subscription ("referenceId");
CREATE INDEX IF NOT EXISTS subscription_stripe_subscription_id ON subscription ("stripeSubscriptionId");

CREATE OR REPLACE FUNCTION org_current_seat_limit(target_organization_id TEXT)
RETURNS INTEGER
LANGUAGE SQL
STABLE
AS $$
  SELECT coalesce(
    (
      SELECT GREATEST(coalesce(seat_count, 1), 1)
      FROM org_subscription
      WHERE organization_id = target_organization_id
        AND status IN ('active', 'trialing', 'past_due')
      ORDER BY updated_at DESC
      LIMIT 1
    ),
    1
  );
$$;

CREATE OR REPLACE FUNCTION enforce_pending_invitation_seat_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  seat_limit INTEGER;
  active_member_count INTEGER;
  pending_invitation_count INTEGER;
BEGIN
  IF NEW.status <> 'pending' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.status = 'pending'
     AND OLD."organizationId" = NEW."organizationId" THEN
    RETURN NEW;
  END IF;

  PERFORM 1
  FROM organization
  WHERE id = NEW."organizationId"
  FOR UPDATE;

  seat_limit := org_current_seat_limit(NEW."organizationId");

  SELECT count(*)::int
  INTO active_member_count
  FROM member
  WHERE "organizationId" = NEW."organizationId";

  SELECT count(*)::int
  INTO pending_invitation_count
  FROM invitation
  WHERE "organizationId" = NEW."organizationId"
    AND status = 'pending'
    AND id <> coalesce(NEW.id, '');

  IF active_member_count + pending_invitation_count + 1 > seat_limit THEN
    RAISE EXCEPTION 'Organization seat limit reached';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS invitation_seat_limit_guard ON invitation;
CREATE TRIGGER invitation_seat_limit_guard
BEFORE INSERT OR UPDATE OF status, "organizationId"
ON invitation
FOR EACH ROW
EXECUTE FUNCTION enforce_pending_invitation_seat_limit();

CREATE OR REPLACE FUNCTION enforce_active_member_seat_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  seat_limit INTEGER;
  active_member_count INTEGER;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."organizationId" = NEW."organizationId" THEN
    RETURN NEW;
  END IF;

  PERFORM 1
  FROM organization
  WHERE id = NEW."organizationId"
  FOR UPDATE;

  seat_limit := org_current_seat_limit(NEW."organizationId");

  SELECT count(*)::int
  INTO active_member_count
  FROM member
  WHERE "organizationId" = NEW."organizationId"
    AND id <> coalesce(NEW.id, '');

  IF active_member_count + 1 > seat_limit THEN
    RAISE EXCEPTION 'Organization seat limit reached';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS member_seat_limit_guard ON member;
CREATE TRIGGER member_seat_limit_guard
BEFORE INSERT OR UPDATE OF "organizationId"
ON member
FOR EACH ROW
EXECUTE FUNCTION enforce_active_member_seat_limit();

-- usage_policy_template
CREATE TABLE IF NOT EXISTS usage_policy_template (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  feature_key TEXT NOT NULL,
  target_margin_ratio_bps INTEGER NOT NULL,
  reserve_headroom_ratio_bps INTEGER NOT NULL,
  min_reserve_nano_usd BIGINT NOT NULL,
  max_reserve_nano_usd BIGINT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS usage_policy_template_plan_feature ON usage_policy_template (plan_id, feature_key);

-- org_usage_policy_override
CREATE TABLE IF NOT EXISTS org_usage_policy_override (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  feature_key TEXT NOT NULL,
  target_margin_ratio_bps INTEGER,
  reserve_headroom_ratio_bps INTEGER,
  min_reserve_nano_usd BIGINT,
  organization_monthly_budget_nano_usd BIGINT,
  max_reserve_nano_usd BIGINT,
  enabled BOOLEAN,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS org_usage_policy_override_org_feature ON org_usage_policy_override (organization_id, feature_key);

-- org_seat_slot
CREATE TABLE IF NOT EXISTS org_seat_slot (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  org_subscription_id TEXT,
  plan_id TEXT NOT NULL,
  cycle_start_at BIGINT NOT NULL,
  cycle_end_at BIGINT NOT NULL,
  seat_index INTEGER NOT NULL,
  status TEXT NOT NULL,
  current_assignee_user_id TEXT,
  first_assigned_at BIGINT,
  last_assigned_at BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS org_seat_slot_unique_cycle_index ON org_seat_slot (organization_id, cycle_start_at, cycle_end_at, seat_index);
CREATE INDEX IF NOT EXISTS org_seat_slot_org_assignee ON org_seat_slot (organization_id, current_assignee_user_id);

-- org_seat_slot_assignment
CREATE TABLE IF NOT EXISTS org_seat_slot_assignment (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  seat_slot_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  cycle_start_at BIGINT NOT NULL,
  cycle_end_at BIGINT NOT NULL,
  assignment_status TEXT NOT NULL,
  assigned_at BIGINT NOT NULL,
  released_at BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS org_seat_slot_assignment_org_user ON org_seat_slot_assignment (organization_id, user_id, cycle_start_at);
CREATE UNIQUE INDEX IF NOT EXISTS org_seat_slot_assignment_active_slot ON org_seat_slot_assignment (seat_slot_id) WHERE assignment_status = 'active';

-- org_seat_bucket_balance
CREATE TABLE IF NOT EXISTS org_seat_bucket_balance (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  seat_slot_id TEXT NOT NULL,
  bucket_type TEXT NOT NULL,
  total_nano_usd BIGINT NOT NULL,
  remaining_nano_usd BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS org_seat_bucket_balance_slot_bucket ON org_seat_bucket_balance (seat_slot_id, bucket_type);

-- org_seat_bucket_ledger
CREATE TABLE IF NOT EXISTS org_seat_bucket_ledger (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  seat_slot_id TEXT NOT NULL,
  bucket_balance_id TEXT NOT NULL,
  reservation_id TEXT,
  monetization_event_id TEXT,
  entry_type TEXT NOT NULL,
  amount_nano_usd BIGINT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS org_seat_bucket_ledger_bucket_balance ON org_seat_bucket_ledger (bucket_balance_id, created_at);

-- org_usage_reservation
CREATE TABLE IF NOT EXISTS org_usage_reservation (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  organization_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  seat_slot_id TEXT NOT NULL,
  status TEXT NOT NULL,
  estimated_nano_usd BIGINT NOT NULL,
  reserved_nano_usd BIGINT NOT NULL,
  released_nano_usd BIGINT NOT NULL DEFAULT 0,
  allocation JSONB NOT NULL DEFAULT '[]'::jsonb,
  failure_code TEXT,
  expires_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS org_usage_reservation_org_status ON org_usage_reservation (organization_id, status, expires_at);

-- org_usage_event
CREATE TABLE IF NOT EXISTS org_usage_event (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  organization_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  seat_slot_id TEXT,
  assistant_message_id TEXT,
  model_id TEXT NOT NULL,
  used_byok BOOLEAN NOT NULL DEFAULT FALSE,
  estimated_nano_usd BIGINT,
  actual_nano_usd BIGINT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS org_usage_event_org_created_at ON org_usage_event (organization_id, created_at);

-- org_monetization_event
CREATE TABLE IF NOT EXISTS org_monetization_event (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  organization_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  seat_slot_id TEXT,
  usage_event_id TEXT,
  reservation_id TEXT,
  estimated_nano_usd BIGINT NOT NULL,
  actual_nano_usd BIGINT NOT NULL,
  captured_nano_usd BIGINT NOT NULL DEFAULT 0,
  refunded_nano_usd BIGINT NOT NULL DEFAULT 0,
  forgiven_nano_usd BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS org_monetization_event_org_status ON org_monetization_event (organization_id, status, updated_at);

-- org_user_usage_summary
CREATE TABLE IF NOT EXISTS org_user_usage_summary (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('free', 'paid')),
  seat_index INTEGER,
  monthly_used_percent BIGINT NOT NULL,
  monthly_remaining_percent BIGINT NOT NULL,
  monthly_reset_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS org_user_usage_summary_org_user ON org_user_usage_summary (organization_id, user_id);
CREATE INDEX IF NOT EXISTS org_user_usage_summary_org_updated_at ON org_user_usage_summary (organization_id, updated_at);

-- chat_request_rate_limit_window
CREATE TABLE IF NOT EXISTS chat_request_rate_limit_window (
  user_id TEXT NOT NULL,
  window_started_at BIGINT NOT NULL,
  hits INTEGER NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, window_started_at)
);

-- chat_free_allowance_window
CREATE TABLE IF NOT EXISTS chat_free_allowance_window (
  user_id TEXT NOT NULL,
  policy_key TEXT NOT NULL,
  window_started_at BIGINT NOT NULL,
  hits INTEGER NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, policy_key, window_started_at)
);

-- attachments
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  message_id TEXT,
  thread_id TEXT,
  user_id TEXT NOT NULL,
  file_key TEXT NOT NULL,
  attachment_url TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size BIGINT NOT NULL,
  file_content TEXT NOT NULL,
  status TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  embedding_model TEXT,
  embedding_tokens BIGINT,
  embedding_dimensions BIGINT,
  embedding_chunks BIGINT,
  embedding_status TEXT,
  owner_org_id TEXT,
  workspace_id TEXT,
  access_scope TEXT DEFAULT 'user',
  org_knowledge_kind TEXT,
  org_knowledge_active BOOLEAN NOT NULL DEFAULT FALSE,
  access_group_ids JSONB,
  vector_indexed_at BIGINT,
  vector_error TEXT
);
ALTER TABLE attachments
ADD COLUMN IF NOT EXISTS org_knowledge_kind TEXT;
ALTER TABLE attachments
ADD COLUMN IF NOT EXISTS org_knowledge_active BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS attachments_thread_id ON attachments (thread_id);
CREATE INDEX IF NOT EXISTS attachments_message_id ON attachments (message_id);
CREATE INDEX IF NOT EXISTS attachments_user_id ON attachments (user_id);
CREATE INDEX IF NOT EXISTS attachments_org_knowledge_lookup
  ON attachments (owner_org_id, org_knowledge_kind, org_knowledge_active, status, updated_at DESC);


-- receipt_* canonical tables
CREATE TABLE IF NOT EXISTS receipt_streams (
  name TEXT PRIMARY KEY,
  head_hash TEXT,
  receipt_count BIGINT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL,
  last_ts BIGINT
);
CREATE INDEX IF NOT EXISTS receipt_streams_updated_at_idx ON receipt_streams (updated_at);

CREATE TABLE IF NOT EXISTS receipt_receipts (
  global_seq BIGSERIAL PRIMARY KEY,
  stream TEXT NOT NULL,
  stream_seq BIGINT NOT NULL,
  receipt_id TEXT NOT NULL,
  ts BIGINT NOT NULL,
  prev_hash TEXT,
  hash TEXT NOT NULL,
  event_type TEXT NOT NULL,
  body_json JSONB NOT NULL,
  hints_json JSONB
);
CREATE UNIQUE INDEX IF NOT EXISTS receipt_receipts_stream_seq_uq ON receipt_receipts (stream, stream_seq);
CREATE UNIQUE INDEX IF NOT EXISTS receipt_receipts_stream_hash_uq ON receipt_receipts (stream, hash);
CREATE UNIQUE INDEX IF NOT EXISTS receipt_receipts_stream_receipt_id_uq ON receipt_receipts (stream, receipt_id);
CREATE UNIQUE INDEX IF NOT EXISTS receipt_receipts_hash_uq ON receipt_receipts (hash);
CREATE INDEX IF NOT EXISTS receipt_receipts_stream_ts_idx ON receipt_receipts (stream, ts);
CREATE INDEX IF NOT EXISTS receipt_receipts_event_type_idx ON receipt_receipts (event_type);
CREATE INDEX IF NOT EXISTS receipt_receipts_stream_event_type_idx ON receipt_receipts (stream, event_type);

CREATE TABLE IF NOT EXISTS receipt_branches (
  name TEXT PRIMARY KEY,
  parent TEXT,
  fork_at BIGINT,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS receipt_branches_parent_idx ON receipt_branches (parent);

CREATE TABLE IF NOT EXISTS receipt_projection_offsets (
  projector TEXT PRIMARY KEY,
  last_global_seq BIGINT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS receipt_change_log (
  seq BIGSERIAL PRIMARY KEY,
  global_seq BIGINT NOT NULL,
  stream TEXT NOT NULL,
  event_type TEXT NOT NULL,
  changed_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS receipt_change_log_global_seq_idx ON receipt_change_log (global_seq);
CREATE INDEX IF NOT EXISTS receipt_change_log_global_seq_stream_idx ON receipt_change_log (global_seq, stream);
CREATE INDEX IF NOT EXISTS receipt_change_log_stream_idx ON receipt_change_log (stream);
CREATE INDEX IF NOT EXISTS receipt_change_log_changed_at_idx ON receipt_change_log (changed_at);

CREATE TABLE IF NOT EXISTS receipt_job_projection (
  job_id TEXT PRIMARY KEY,
  stream TEXT NOT NULL,
  user_id TEXT,
  owner_org_id TEXT,
  agent_id TEXT NOT NULL,
  lane TEXT NOT NULL,
  session_key TEXT,
  singleton_mode TEXT,
  payload_json JSONB NOT NULL,
  status TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  max_attempts INTEGER NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  lease_owner TEXT,
  lease_until BIGINT,
  last_error TEXT,
  result_json JSONB,
  canceled_reason TEXT,
  abort_requested BOOLEAN NOT NULL DEFAULT FALSE,
  commands_json JSONB NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS receipt_job_projection_stream_uq ON receipt_job_projection (stream);
CREATE INDEX IF NOT EXISTS receipt_job_projection_status_idx ON receipt_job_projection (status, updated_at);
CREATE INDEX IF NOT EXISTS receipt_job_projection_session_key_idx ON receipt_job_projection (session_key);
CREATE INDEX IF NOT EXISTS receipt_job_projection_agent_lane_idx ON receipt_job_projection (agent_id, lane, status);
CREATE INDEX IF NOT EXISTS receipt_job_projection_user_idx ON receipt_job_projection (user_id, owner_org_id, updated_at);

CREATE TABLE IF NOT EXISTS receipt_job_pending_commands (
  command_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  command TEXT NOT NULL,
  lane TEXT NOT NULL,
  payload_json JSONB,
  by_actor TEXT,
  created_at BIGINT NOT NULL,
  consumed_at BIGINT
);
CREATE INDEX IF NOT EXISTS receipt_job_pending_commands_job_idx ON receipt_job_pending_commands (job_id, created_at);
CREATE INDEX IF NOT EXISTS receipt_job_pending_commands_unconsumed_idx ON receipt_job_pending_commands (job_id, consumed_at);

CREATE TABLE IF NOT EXISTS receipt_objective_projection (
  objective_id TEXT PRIMARY KEY,
  stream TEXT NOT NULL,
  user_id TEXT,
  owner_org_id TEXT,
  title TEXT NOT NULL,
  objective_mode TEXT NOT NULL,
  severity INTEGER NOT NULL,
  status TEXT NOT NULL,
  archived_at BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  latest_summary TEXT,
  blocked_reason TEXT,
  integration_status TEXT NOT NULL,
  slot_state TEXT NOT NULL,
  active_task_count INTEGER NOT NULL,
  ready_task_count INTEGER NOT NULL,
  task_count INTEGER NOT NULL,
  state_json JSONB NOT NULL,
  projection_json JSONB NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS receipt_objective_projection_stream_uq ON receipt_objective_projection (stream);
CREATE INDEX IF NOT EXISTS receipt_objective_projection_status_idx ON receipt_objective_projection (status, updated_at);
CREATE INDEX IF NOT EXISTS receipt_objective_projection_slot_state_idx ON receipt_objective_projection (slot_state, updated_at);
CREATE INDEX IF NOT EXISTS receipt_objective_projection_user_idx ON receipt_objective_projection (user_id, owner_org_id, updated_at);

CREATE TABLE IF NOT EXISTS receipt_chat_context_projection (
  stream TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  user_id TEXT,
  owner_org_id TEXT,
  title TEXT,
  updated_at BIGINT NOT NULL,
  bound_objective_id TEXT,
  latest_run_id TEXT,
  last_global_seq BIGINT NOT NULL,
  context_json JSONB NOT NULL,
  generation_status TEXT NOT NULL DEFAULT 'completed',
  visibility TEXT NOT NULL DEFAULT 'visible',
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  model TEXT,
  reasoning_effort TEXT,
  response_style TEXT,
  active_child_by_parent JSONB NOT NULL DEFAULT '{}'::jsonb,
  branch_version BIGINT NOT NULL DEFAULT 1,
  share_id TEXT,
  share_status TEXT,
  shared_at BIGINT,
  allow_attachments BOOLEAN,
  user_set_title BOOLEAN,
  mode_id TEXT,
  disabled_tool_keys JSONB NOT NULL DEFAULT '[]'::jsonb,
  context_window_mode TEXT NOT NULL DEFAULT 'standard'
);
CREATE INDEX IF NOT EXISTS receipt_chat_context_projection_chat_idx ON receipt_chat_context_projection (chat_id, updated_at);
CREATE INDEX IF NOT EXISTS receipt_chat_context_projection_profile_idx ON receipt_chat_context_projection (profile_id, updated_at);
CREATE INDEX IF NOT EXISTS receipt_chat_context_projection_objective_idx ON receipt_chat_context_projection (bound_objective_id, updated_at);
CREATE INDEX IF NOT EXISTS receipt_chat_context_projection_owner_idx ON receipt_chat_context_projection (user_id, owner_org_id, updated_at);

CREATE TABLE IF NOT EXISTS receipt_session_messages (
  message_id TEXT PRIMARY KEY,
  session_stream TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  user_id TEXT,
  owner_org_id TEXT,
  repo_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  ts BIGINT NOT NULL,
  order_key BIGINT NOT NULL,
  receipt_refs_json JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'done',
  model TEXT,
  reasoning TEXT,
  parent_message_id TEXT,
  branch_index INTEGER NOT NULL DEFAULT 1,
  branch_anchor_message_id TEXT,
  regen_source_message_id TEXT,
  attachments_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  sources JSONB,
  model_params JSONB,
  provider_metadata JSONB,
  generation_metadata JSONB,
  server_error JSONB,
  input_tokens BIGINT,
  output_tokens BIGINT,
  total_tokens BIGINT,
  reasoning_tokens BIGINT,
  text_tokens BIGINT,
  cache_read_tokens BIGINT,
  cache_write_tokens BIGINT,
  no_cache_tokens BIGINT,
  billable_web_search_calls BIGINT
);
CREATE INDEX IF NOT EXISTS receipt_session_messages_session_idx ON receipt_session_messages (session_stream, order_key);
CREATE INDEX IF NOT EXISTS receipt_session_messages_chat_idx ON receipt_session_messages (chat_id, ts);
CREATE INDEX IF NOT EXISTS receipt_session_messages_repo_profile_ts_idx ON receipt_session_messages (repo_key, profile_id, ts);
CREATE INDEX IF NOT EXISTS receipt_session_messages_owner_idx ON receipt_session_messages (user_id, owner_org_id, ts);

CREATE TABLE IF NOT EXISTS receipt_memory_entries (
  entry_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  user_id TEXT,
  owner_org_id TEXT,
  text TEXT NOT NULL,
  tags_json JSONB,
  meta_json JSONB,
  ts BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS receipt_memory_entries_scope_ts_idx ON receipt_memory_entries (scope, ts);
CREATE INDEX IF NOT EXISTS receipt_memory_entries_owner_idx ON receipt_memory_entries (user_id, owner_org_id, ts);

CREATE TABLE IF NOT EXISTS receipt_memory_accesses (
  access_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  user_id TEXT,
  owner_org_id TEXT,
  operation TEXT NOT NULL,
  strategy TEXT NOT NULL,
  query TEXT,
  limit_count INTEGER,
  max_chars INTEGER,
  from_ts BIGINT,
  to_ts BIGINT,
  result_count INTEGER NOT NULL,
  result_ids_json JSONB,
  summary_chars INTEGER,
  meta_json JSONB,
  ts BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS receipt_memory_accesses_scope_ts_idx ON receipt_memory_accesses (scope, ts);
CREATE INDEX IF NOT EXISTS receipt_memory_accesses_owner_idx ON receipt_memory_accesses (user_id, owner_org_id, ts);

CREATE TABLE IF NOT EXISTS receipt_memory_embeddings (
  entry_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  user_id TEXT,
  owner_org_id TEXT,
  vector_json JSONB NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS receipt_memory_embeddings_scope_idx ON receipt_memory_embeddings (scope, updated_at);
CREATE INDEX IF NOT EXISTS receipt_memory_embeddings_owner_idx ON receipt_memory_embeddings (user_id, owner_org_id, updated_at);



-- Compatibility bridge: keep receipt chat projections warm while the app still
-- writes to native threads/messages during the migration period.
CREATE OR REPLACE FUNCTION sync_thread_to_receipt_chat_context_projection()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO receipt_chat_context_projection (
    stream,
    chat_id,
    profile_id,
    user_id,
    owner_org_id,
    title,
    updated_at,
    last_global_seq,
    context_json,
    generation_status,
    visibility,
    pinned,
    model,
    reasoning_effort,
    response_style,
    active_child_by_parent,
    branch_version,
    share_id,
    share_status,
    shared_at,
    allow_attachments,
    user_set_title,
    mode_id,
    disabled_tool_keys,
    context_window_mode
  ) VALUES (
    'compat/chat/' || NEW.thread_id,
    NEW.thread_id,
    COALESCE(NULLIF(NEW.owner_org_id, ''), NEW.user_id),
    NEW.user_id,
    NEW.owner_org_id,
    NEW.title,
    NEW.updated_at,
    0,
    '{}'::jsonb,
    NEW.generation_status,
    NEW.visibility,
    NEW.pinned,
    NULLIF(NEW.model, ''),
    NEW.reasoning_effort,
    NEW.response_style,
    COALESCE(NEW.active_child_by_parent, '{}'::jsonb),
    COALESCE(NEW.branch_version, 1),
    NEW.share_id,
    NEW.share_status,
    NEW.shared_at,
    NEW.allow_attachments,
    NEW.user_set_title,
    NEW.mode_id,
    COALESCE(NEW.disabled_tool_keys, '[]'::jsonb),
    COALESCE(NEW.context_window_mode, 'standard')
  )
  ON CONFLICT (stream) DO UPDATE SET
    chat_id = EXCLUDED.chat_id,
    profile_id = EXCLUDED.profile_id,
    user_id = EXCLUDED.user_id,
    owner_org_id = EXCLUDED.owner_org_id,
    title = EXCLUDED.title,
    updated_at = EXCLUDED.updated_at,
    generation_status = EXCLUDED.generation_status,
    visibility = EXCLUDED.visibility,
    pinned = EXCLUDED.pinned,
    model = EXCLUDED.model,
    reasoning_effort = EXCLUDED.reasoning_effort,
    response_style = EXCLUDED.response_style,
    active_child_by_parent = EXCLUDED.active_child_by_parent,
    branch_version = EXCLUDED.branch_version,
    share_id = EXCLUDED.share_id,
    share_status = EXCLUDED.share_status,
    shared_at = EXCLUDED.shared_at,
    allow_attachments = EXCLUDED.allow_attachments,
    user_set_title = EXCLUDED.user_set_title,
    mode_id = EXCLUDED.mode_id,
    disabled_tool_keys = EXCLUDED.disabled_tool_keys,
    context_window_mode = EXCLUDED.context_window_mode;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION delete_thread_from_receipt_chat_context_projection()
RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM receipt_chat_context_projection
  WHERE stream = 'compat/chat/' || OLD.thread_id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sync_thread_to_receipt_chat_context_projection_trigger ON threads;
CREATE TRIGGER sync_thread_to_receipt_chat_context_projection_trigger
AFTER INSERT OR UPDATE ON threads
FOR EACH ROW
EXECUTE FUNCTION sync_thread_to_receipt_chat_context_projection();

DROP TRIGGER IF EXISTS delete_thread_from_receipt_chat_context_projection_trigger ON threads;
CREATE TRIGGER delete_thread_from_receipt_chat_context_projection_trigger
AFTER DELETE ON threads
FOR EACH ROW
EXECUTE FUNCTION delete_thread_from_receipt_chat_context_projection();

CREATE OR REPLACE FUNCTION sync_message_to_receipt_session_messages()
RETURNS TRIGGER AS $$
DECLARE
  thread_user_id TEXT;
  thread_owner_org_id TEXT;
  profile_value TEXT;
BEGIN
  SELECT user_id, owner_org_id
  INTO thread_user_id, thread_owner_org_id
  FROM threads
  WHERE thread_id = NEW.thread_id;

  profile_value := COALESCE(NULLIF(thread_owner_org_id, ''), thread_user_id, NEW.user_id);

  INSERT INTO receipt_session_messages (
    message_id,
    session_stream,
    chat_id,
    profile_id,
    user_id,
    owner_org_id,
    repo_key,
    run_id,
    role,
    text,
    ts,
    order_key,
    receipt_refs_json,
    status,
    model,
    reasoning,
    parent_message_id,
    branch_index,
    branch_anchor_message_id,
    regen_source_message_id,
    attachments_ids,
    sources,
    model_params,
    provider_metadata,
    generation_metadata,
    server_error,
    input_tokens,
    output_tokens,
    total_tokens,
    reasoning_tokens,
    text_tokens,
    cache_read_tokens,
    cache_write_tokens,
    no_cache_tokens,
    billable_web_search_calls
  ) VALUES (
    NEW.message_id,
    'compat/chat/' || NEW.thread_id || '/session',
    NEW.thread_id,
    COALESCE(profile_value, NEW.user_id),
    COALESCE(thread_user_id, NEW.user_id),
    thread_owner_org_id,
    __RECEIPT_REPO_KEY__,
    COALESCE(NEW.regen_source_message_id, NEW.message_id),
    NEW.role,
    NEW.content,
    NEW.created_at,
    NEW.created_at,
    '[]'::jsonb,
    NEW.status,
    NULLIF(NEW.model, ''),
    NEW.reasoning,
    NEW.parent_message_id,
    COALESCE(NEW.branch_index, 1),
    NEW.branch_anchor_message_id,
    NEW.regen_source_message_id,
    COALESCE(NEW.attachments_ids, '[]'::jsonb),
    NEW.sources,
    NEW.model_params,
    NEW.provider_metadata,
    NEW.generation_metadata,
    NEW.server_error,
    NEW.input_tokens,
    NEW.output_tokens,
    NEW.total_tokens,
    NEW.reasoning_tokens,
    NEW.text_tokens,
    NEW.cache_read_tokens,
    NEW.cache_write_tokens,
    NEW.no_cache_tokens,
    NEW.billable_web_search_calls
  )
  ON CONFLICT (message_id) DO UPDATE SET
    session_stream = EXCLUDED.session_stream,
    chat_id = EXCLUDED.chat_id,
    profile_id = EXCLUDED.profile_id,
    user_id = EXCLUDED.user_id,
    owner_org_id = EXCLUDED.owner_org_id,
    role = EXCLUDED.role,
    text = EXCLUDED.text,
    ts = EXCLUDED.ts,
    order_key = EXCLUDED.order_key,
    status = EXCLUDED.status,
    model = EXCLUDED.model,
    reasoning = EXCLUDED.reasoning,
    parent_message_id = EXCLUDED.parent_message_id,
    branch_index = EXCLUDED.branch_index,
    branch_anchor_message_id = EXCLUDED.branch_anchor_message_id,
    regen_source_message_id = EXCLUDED.regen_source_message_id,
    attachments_ids = EXCLUDED.attachments_ids,
    sources = EXCLUDED.sources,
    model_params = EXCLUDED.model_params,
    provider_metadata = EXCLUDED.provider_metadata,
    generation_metadata = EXCLUDED.generation_metadata,
    server_error = EXCLUDED.server_error,
    input_tokens = EXCLUDED.input_tokens,
    output_tokens = EXCLUDED.output_tokens,
    total_tokens = EXCLUDED.total_tokens,
    reasoning_tokens = EXCLUDED.reasoning_tokens,
    text_tokens = EXCLUDED.text_tokens,
    cache_read_tokens = EXCLUDED.cache_read_tokens,
    cache_write_tokens = EXCLUDED.cache_write_tokens,
    no_cache_tokens = EXCLUDED.no_cache_tokens,
    billable_web_search_calls = EXCLUDED.billable_web_search_calls;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION delete_message_from_receipt_session_messages()
RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM receipt_session_messages
  WHERE message_id = OLD.message_id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sync_message_to_receipt_session_messages_trigger ON messages;
CREATE TRIGGER sync_message_to_receipt_session_messages_trigger
AFTER INSERT OR UPDATE ON messages
FOR EACH ROW
EXECUTE FUNCTION sync_message_to_receipt_session_messages();

DROP TRIGGER IF EXISTS delete_message_from_receipt_session_messages_trigger ON messages;
CREATE TRIGGER delete_message_from_receipt_session_messages_trigger
AFTER DELETE ON messages
FOR EACH ROW
EXECUTE FUNCTION delete_message_from_receipt_session_messages();
