-- Drop Zero publication and app tables for dev reset.
-- Run via db:reset or zero:reset (scripts/db-reset.ts, scripts/zero-dev-reset.ts).
-- Do not use as a forward migration.

DROP PUBLICATION IF EXISTS zero_data;

DROP TABLE IF EXISTS attachments;
DROP TABLE IF EXISTS messages;
DROP TABLE IF EXISTS threads;
DROP TABLE IF EXISTS org_ai_policy;
DROP TABLE IF EXISTS org_member_access;
DROP TABLE IF EXISTS org_entitlement_snapshot;
DROP TABLE IF EXISTS org_subscription;
DROP TABLE IF EXISTS org_billing_account;
DROP TABLE IF EXISTS receipt_memory_embeddings;
DROP TABLE IF EXISTS receipt_memory_accesses;
DROP TABLE IF EXISTS receipt_memory_entries;
DROP TABLE IF EXISTS receipt_session_messages;
DROP TABLE IF EXISTS receipt_chat_context_projection;
DROP TABLE IF EXISTS receipt_objective_projection;
DROP TABLE IF EXISTS receipt_job_pending_commands;
DROP TABLE IF EXISTS receipt_job_projection;
DROP TABLE IF EXISTS receipt_change_log;
DROP TABLE IF EXISTS receipt_projection_offsets;
DROP TABLE IF EXISTS receipt_branches;
DROP TABLE IF EXISTS receipt_receipts;
DROP TABLE IF EXISTS receipt_streams;
DROP TABLE IF EXISTS subscription;
