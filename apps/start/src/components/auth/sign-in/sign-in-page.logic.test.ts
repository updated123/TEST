import { describe, expect, it } from 'vitest'

import {
  getRedirectTarget,
  requiresDocumentRedirect,
} from './sign-in-page.logic'

describe('sign-in redirect helpers', () => {
  it('keeps only app-local redirect targets', () => {
    expect(getRedirectTarget(undefined)).toBe('/chat')
    expect(getRedirectTarget('/chat/thread-1')).toBe('/chat/thread-1')
    expect(getRedirectTarget('https://example.com')).toBe('/chat')
  })

  it('uses document navigation for Receipt Connect CLI login callbacks', () => {
    expect(requiresDocumentRedirect('/api/receipt-connect/cli-login')).toBe(true)
    expect(
      requiresDocumentRedirect(
        '/api/receipt-connect/cli-login?callback=http%3A%2F%2F127.0.0.1%3A5000%2Fcallback&state=abc',
      ),
    ).toBe(true)
    expect(requiresDocumentRedirect('/chat')).toBe(false)
  })
})
