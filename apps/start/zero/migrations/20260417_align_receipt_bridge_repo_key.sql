-- Align the temporary app-native -> Receipt compatibility bridge with the
-- embedded Receipt runtime's stable repo key contract.
--
-- The SQL is rendered through apps/start/scripts/zero-migrate.ts, which
-- substitutes __RECEIPT_REPO_KEY__ with the deploy-local stable repo key.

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
    repo_key = EXCLUDED.repo_key,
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
