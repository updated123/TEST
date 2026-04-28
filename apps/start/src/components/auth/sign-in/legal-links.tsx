'use client'

import { motion } from 'motion/react'
import { m } from '@/paraglide/messages.js'
import { staggerChildVariants } from '@/lib/shared/animations'

export type LegalLinksProps = {
  isSignUp: boolean
}

const linkClassName =
  'break-words font-medium text-foreground-info hover:text-accent-primary'

/**
 * Legal links section: terms, acceptable use, and privacy policy.
 */
export function LegalLinks({ isSignUp }: LegalLinksProps) {
  const prefix = isSignUp ? m.auth_legal_sign_up_prefix() : m.auth_legal_sign_in_prefix()
  return (
    <motion.div
      variants={staggerChildVariants}
      className="mt-3 text-center"
    >
      <p className="mx-auto max-w-sm break-words text-[11px] leading-4 text-foreground-secondary">
        {prefix}
        <a href="/legal/terms" className={linkClassName}>
          {m.auth_legal_terms()}
        </a>
        {m.auth_legal_comma()}
        <a href="/legal/acceptable-use" className={linkClassName}>
          {m.auth_legal_acceptable_use()}
        </a>
        {m.auth_legal_and()}
        <a href="/legal/privacy" className={linkClassName}>
          {m.auth_legal_privacy()}
        </a>
        {m.auth_legal_suffix()}
      </p>
    </motion.div>
  )
}
