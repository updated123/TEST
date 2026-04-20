import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  prepareMigrationSql,
  RECEIPT_REPO_KEY_PLACEHOLDER,
  resolveReceiptRepoKey,
} from '../../scripts/zero-migrate'

describe('zero-migrate repo key substitution', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('uses the configured RECEIPT_REPO_KEY when rendering bridge migrations', () => {
    vi.stubEnv('RECEIPT_REPO_KEY', 'custom-repo-key')

    expect(
      prepareMigrationSql(
        `SELECT ${RECEIPT_REPO_KEY_PLACEHOLDER} AS repo_key;`,
      ),
    ).toBe(`SELECT 'custom-repo-key' AS repo_key;`)
  })

  it('escapes quotes in RECEIPT_REPO_KEY before embedding it into SQL', () => {
    vi.stubEnv('RECEIPT_REPO_KEY', "receipt'factory")

    expect(
      prepareMigrationSql(
        `VALUES (${RECEIPT_REPO_KEY_PLACEHOLDER});`,
      ),
    ).toBe(`VALUES ('receipt''factory');`)
  })

  it('falls back to the repo default when no explicit repo key is configured', () => {
    const repoRoot = resolve(
      fileURLToPath(new URL('../../../..', import.meta.url)),
    ).replaceAll('\\', '/')
    const expected = createHash('sha256').update(repoRoot).digest('hex').slice(0, 12)
    expect(resolveReceiptRepoKey()).toBe(expected)
  })
})
