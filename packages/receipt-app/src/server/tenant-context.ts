import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export type ReceiptConnectCapability = {
  readonly command?: string;
  readonly path?: string;
  readonly source?: "local-cli";
  readonly discoveredAt?: string;
  readonly connectedAt?: string;
  readonly lastHeartbeatAt?: string;
};

export type ReceiptConnectContext = {
  readonly kind?: "receipt-connect.capability-manifest";
  readonly schemaVersion?: 1;
  readonly transport?: "receipt-connect";
  readonly userId: string;
  readonly organizationId?: string;
  readonly status: "online" | "offline";
  readonly sessionId?: string;
  readonly connectedAt?: string;
  readonly lastSeenAt?: string;
  readonly capabilities: Readonly<Record<string, ReceiptConnectCapability>>;
};

export type ReceiptTenantContext = {
  readonly userId?: string;
  readonly organizationId?: string;
  readonly tenantId: string;
  readonly tenantStorageKey: string;
  readonly tenantRoot: string;
  readonly dataDir: string;
  readonly repoCacheRoot: string;
  readonly worktreeRoot: string;
  readonly artifactRoot: string;
  readonly connect?: ReceiptConnectContext;
};

const DEFAULT_TENANT_ROOT_SEGMENT = ".receipt/tenants";
const LEGACY_TENANT_ID = "legacy";

const normalizeId = (value: string | undefined | null): string | undefined => {
  const normalized = value?.trim();
  return normalized ? normalized : undefined;
};

const sanitizeLabel = (value: string): string => {
  const label = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return label || "tenant";
};

/**
 * Creates a stable filesystem key for an auth organization without trusting the
 * organization id as a path segment. The readable prefix helps operators map
 * directories during incident response; the hash preserves uniqueness when ids
 * normalize to the same label.
 */
export const receiptTenantStorageKey = (organizationId: string): string => {
  const normalized = normalizeId(organizationId);
  if (!normalized) {
    throw new Error("Receipt tenant storage key requires organizationId");
  }
  const digest = createHash("sha256")
    .update(`receipt-org:${normalized}`, "utf-8")
    .digest("hex")
    .slice(0, 16);
  return `${sanitizeLabel(normalized)}-${digest}`;
};

export const resolveReceiptTenantBaseDir = (input: {
  readonly repoRoot: string;
  readonly tenantRootDir?: string;
}): string => {
  const explicitRoot =
    input.tenantRootDir?.trim() || process.env.RECEIPT_TENANT_ROOT?.trim();
  return path.resolve(explicitRoot || path.join(input.repoRoot, DEFAULT_TENANT_ROOT_SEGMENT));
};

export const resolveReceiptTenantContext = (input: {
  readonly repoRoot: string;
  readonly legacyDataDir: string;
  readonly userId?: string;
  readonly organizationId?: string | null;
  readonly tenantRootDir?: string;
  readonly connect?: ReceiptConnectContext;
}): ReceiptTenantContext => {
  const userId = normalizeId(input.userId);
  const organizationId = normalizeId(input.organizationId);

  if (!organizationId) {
    const legacyRoot = path.resolve(input.legacyDataDir);
    return {
      userId,
      tenantId: LEGACY_TENANT_ID,
      tenantStorageKey: LEGACY_TENANT_ID,
      tenantRoot: legacyRoot,
      dataDir: legacyRoot,
      repoCacheRoot: path.join(legacyRoot, "repos"),
      worktreeRoot: path.join(legacyRoot, "worktrees"),
      artifactRoot: path.join(legacyRoot, "artifacts"),
      connect: input.connect,
    };
  }

  const tenantStorageKey = receiptTenantStorageKey(organizationId);
  const tenantRoot = path.join(
    resolveReceiptTenantBaseDir({
      repoRoot: input.repoRoot,
      tenantRootDir: input.tenantRootDir,
    }),
    tenantStorageKey,
  );

  return {
    userId,
    organizationId,
    tenantId: organizationId,
    tenantStorageKey,
    tenantRoot,
    dataDir: path.join(tenantRoot, "receipt"),
    repoCacheRoot: path.join(tenantRoot, "repos"),
    worktreeRoot: path.join(tenantRoot, "worktrees"),
    artifactRoot: path.join(tenantRoot, "artifacts"),
    connect: input.connect,
  };
};

/**
 * Materializes the tenant-scoped directories used by receipt storage, repo
 * caches, VM worktrees, and artifacts. This is intentionally idempotent so auth
 * hooks, deploy repair jobs, and request paths can all call it safely.
 */
export const ensureReceiptTenantDirectories = async (
  context: ReceiptTenantContext,
): Promise<void> => {
  await Promise.all([
    fs.mkdir(context.dataDir, { recursive: true }),
    fs.mkdir(context.repoCacheRoot, { recursive: true }),
    fs.mkdir(context.worktreeRoot, { recursive: true }),
    fs.mkdir(context.artifactRoot, { recursive: true }),
  ]);
};
