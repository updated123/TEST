import path from 'node:path'
import fs from 'node:fs/promises'
import os from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ensureReceiptTenantDirectories,
  receiptTenantStorageKey,
  resolveReceiptTenantContext,
} from '../../../../../../packages/receipt-app/src/server/tenant-context'

const ORIGINAL_RECEIPT_TENANT_ROOT = process.env.RECEIPT_TENANT_ROOT

afterEach(() => {
  if (ORIGINAL_RECEIPT_TENANT_ROOT === undefined) {
    delete process.env.RECEIPT_TENANT_ROOT
  } else {
    process.env.RECEIPT_TENANT_ROOT = ORIGINAL_RECEIPT_TENANT_ROOT
  }
})

describe('Receipt tenant context', () => {
  it('maps Better Auth organization ids to isolated tenant directories', () => {
    process.env.RECEIPT_TENANT_ROOT = '/srv/receipt/tenants'

    const context = resolveReceiptTenantContext({
      repoRoot: '/repo',
      legacyDataDir: '/repo/.receipt/data',
      userId: 'user_123',
      organizationId: 'org_abc',
    })

    const storageKey = receiptTenantStorageKey('org_abc')

    expect(context).toMatchObject({
      userId: 'user_123',
      organizationId: 'org_abc',
      tenantId: 'org_abc',
      tenantStorageKey: storageKey,
      tenantRoot: path.join('/srv/receipt/tenants', storageKey),
      dataDir: path.join('/srv/receipt/tenants', storageKey, 'receipt'),
      repoCacheRoot: path.join('/srv/receipt/tenants', storageKey, 'repos'),
      worktreeRoot: path.join('/srv/receipt/tenants', storageKey, 'worktrees'),
      artifactRoot: path.join('/srv/receipt/tenants', storageKey, 'artifacts'),
    })
  })

  it('keeps unsafe organization ids out of path traversal segments', () => {
    const storageKey = receiptTenantStorageKey('../../org/evil')

    expect(storageKey).not.toContain('..')
    expect(storageKey).not.toContain('/')
    expect(storageKey).toMatch(/org-evil-[a-f0-9]{16}$/)
  })

  it('falls back to the legacy data dir when no organization is active', () => {
    const context = resolveReceiptTenantContext({
      repoRoot: '/repo',
      legacyDataDir: '/repo/.receipt/data',
      userId: 'user_123',
    })

    expect(context).toMatchObject({
      userId: 'user_123',
      tenantId: 'legacy',
      tenantStorageKey: 'legacy',
      tenantRoot: path.resolve('/repo/.receipt/data'),
      dataDir: path.resolve('/repo/.receipt/data'),
      repoCacheRoot: path.resolve('/repo/.receipt/data/repos'),
      worktreeRoot: path.resolve('/repo/.receipt/data/worktrees'),
      artifactRoot: path.resolve('/repo/.receipt/data/artifacts'),
    })
  })

  it('provisions tenant directories idempotently for new workspaces', async () => {
    const tenantRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), 'receipt-tenant-test-'),
    )

    try {
      const context = resolveReceiptTenantContext({
        repoRoot: '/repo',
        legacyDataDir: '/repo/.receipt/data',
        organizationId: 'org_new',
        tenantRootDir: tenantRoot,
      })

      await ensureReceiptTenantDirectories(context)
      await ensureReceiptTenantDirectories(context)

      const stats = await Promise.all([
        fs.stat(context.dataDir),
        fs.stat(context.repoCacheRoot),
        fs.stat(context.worktreeRoot),
        fs.stat(context.artifactRoot),
      ])

      expect(stats.every((stat) => stat.isDirectory())).toBe(true)
    } finally {
      await fs.rm(tenantRoot, { recursive: true, force: true })
    }
  })
})
