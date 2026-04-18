/**
 * Compatibility shim for the original Receipt smoke-test import surface.
 *
 * The active implementation now lives under packages/receipt-app/src, but the
 * upstream smoke suite still imports from the historical repo-root src/ tree.
 */
export * from "../../../../packages/receipt-app/src/services/factory/runtime/objective-handoff-renderer.ts";
