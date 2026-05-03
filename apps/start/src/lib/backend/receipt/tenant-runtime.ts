import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ensureReceiptTenantDirectories as ensureCoreReceiptTenantDirectories,
  resolveReceiptTenantContext as resolveCoreReceiptTenantContext,
} from '@receipt/app/server/tenant-context'
import type { ReceiptTenantContext } from '@receipt/app/server/tenant-context'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const isReceiptRepoRoot = (candidate: string): boolean =>
  fs.existsSync(path.join(candidate, 'apps', 'start')) &&
  fs.existsSync(path.join(candidate, 'packages', 'receipt-app'))

const findReceiptRepoRoot = (): string => {
  const candidates = [
    process.env.RECEIPT_REPO_ROOT?.trim(),
    process.cwd(),
    path.resolve(process.cwd(), '../..'),
    path.resolve(__dirname, '../../../../../../'),
  ].filter((candidate): candidate is string => Boolean(candidate))

  for (const candidate of candidates) {
    let current = path.resolve(candidate)

    for (let depth = 0; depth < 8; depth += 1) {
      if (isReceiptRepoRoot(current)) return current

      const parent = path.dirname(current)
      if (parent === current) break
      current = parent
    }
  }

  return path.resolve(process.cwd(), '../..')
}

const REPO_ROOT = findReceiptRepoRoot()
const DEFAULT_RECEIPT_DATA_DIR = path.join(REPO_ROOT, '.receipt', 'data')
const RECEIPT_REPO_KEY =
  process.env.RECEIPT_REPO_KEY?.trim()
  || createHash('sha256')
    .update(path.resolve(REPO_ROOT).replace(/\\/g, '/'), 'utf-8')
    .digest('hex')
    .slice(0, 12)

/**
 * Local app-chat receipts live alongside the shared Receipt runtime data so the
 * app can materialize transcript projections without depending on the factory
 * server process.
 */
export const resolveReceiptDataDir = (): string =>
  process.env.RECEIPT_DATA_DIR?.trim()
  || process.env.DATA_DIR?.trim()
  || DEFAULT_RECEIPT_DATA_DIR

export const resolveReceiptRepoRoot = (): string => REPO_ROOT

export const resolveReceiptRepoKey = (): string => RECEIPT_REPO_KEY

export const resolveReceiptTenantContext = (input: {
  readonly userId?: string
  readonly organizationId?: string | null
} = {}): ReceiptTenantContext =>
  resolveCoreReceiptTenantContext({
    repoRoot: REPO_ROOT,
    legacyDataDir: resolveReceiptDataDir(),
    userId: input.userId,
    organizationId: input.organizationId,
  })

export const resolveReceiptTenantDataDir = (input: {
  readonly userId?: string
  readonly organizationId?: string | null
} = {}): string => resolveReceiptTenantContext(input).dataDir

/**
 * Eagerly provisions the tenant directory tree for a Better Auth organization.
 * Request-time receipt writes still create missing storage lazily, but the auth
 * hook calls this so a freshly signed-up workspace is ready for Receipt jobs.
 */
export const ensureReceiptTenantDirectories = async (input: {
  readonly userId?: string
  readonly organizationId?: string | null
}): Promise<ReceiptTenantContext> => {
  const context = resolveReceiptTenantContext(input)
  await ensureCoreReceiptTenantDirectories(context)
  return context
}
