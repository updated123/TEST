'use client'

import { motion } from 'motion/react'
import { m } from '@/paraglide/messages.js'
import { menuCardHeaderVariants } from '@/lib/shared/animations'

export type LoginHeaderProps = {
  isSignUp: boolean
}

/**
 * Header block for the sign-in/sign-up page.
 * Shows welcome message for sign-in and create-account message for sign-up.
 */
export function LoginHeader({ isSignUp }: LoginHeaderProps) {
  return (
    <motion.div
      className="mb-4 flex flex-col items-center text-center"
      variants={menuCardHeaderVariants}
    >
      <div className="mb-3 flex h-8 items-center justify-center">
        <img
          src="/logo-dark.svg"
          alt="Receipt"
          className="h-7 w-auto dark:hidden"
        />
        <img
          src="/logo-light.svg"
          alt="Receipt"
          className="hidden h-7 w-auto dark:block"
        />
      </div>
      <h1 className="mb-1.5 text-xl font-semibold text-foreground-strong">
        {isSignUp ? m.auth_login_header_sign_up() : m.auth_login_header_sign_in()}
      </h1>
      <p className="max-w-xs text-xs leading-5 text-foreground-tertiary">
        {isSignUp
          ? m.auth_login_header_sign_up_subtitle()
          : m.auth_login_header_sign_in_subtitle()}
      </p>
    </motion.div>
  )
}
