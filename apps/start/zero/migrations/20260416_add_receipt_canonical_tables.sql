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
    'receiptfactory',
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

