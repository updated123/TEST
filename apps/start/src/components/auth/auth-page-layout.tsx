'use client'

/**
 * Shared layout shell for auth-related pages that keeps the form centered and
 * visually quiet across sign-in, sign-up, setup, and invitation flows.
 */
export function AuthPageLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 flex h-dvh w-dvw min-w-0 items-center justify-center overflow-hidden bg-surface-base px-3 py-3 text-foreground-primary sm:px-4 sm:py-4">
      {children}
    </div>
  )
}
