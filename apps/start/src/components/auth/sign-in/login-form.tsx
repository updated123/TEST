'use client'

import { useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'motion/react'
import { m } from '@/paraglide/messages.js'
import { Button } from '@receipt/ui/button'
import { Input } from '@receipt/ui/input'
import { Label } from '@receipt/ui/label'
import { cardVariants, staggerChildVariants } from '@/lib/shared/animations'
import { GitHubIcon, GoogleIcon } from '@/components/icons/provider-icons'
import {
  AUTH_PASSWORD_MIN_LENGTH,
  isValidEmailAddress,
  normalizeEmailAddress,
} from '@/components/auth/auth-shared'
import { authClient } from '@/lib/frontend/auth/auth-client'
import { isSelfHosted } from '@/utils/app-feature-flags'

export type LoginFormProps = {
  /** When true, shows sign-up fields (confirm password) and sign-up copy. */
  isSignUp?: boolean
  /** Pre-filled email to use for invitation-driven auth flows. */
  initialEmail?: string
  /** Prevent changing the invited email when the invitation already resolved. */
  isInvitationEmailLocked?: boolean
  /** Blocks submission until the invitation lookup finishes. */
  isInvitationLookupLoading?: boolean
  /**
   * Optional callback URL for social providers.
   */
  socialAuthCallbackURL?: string
  onToggleMode: () => void
  onSubmit: (email: string, password: string) => Promise<void>
  isLoading: boolean
  error: string
  onForgotPassword?: () => void
}

export function LoginForm({
  isSignUp = false,
  initialEmail,
  isInvitationEmailLocked = false,
  isInvitationLookupLoading = false,
  socialAuthCallbackURL,
  onToggleMode,
  onSubmit,
  isLoading: parentIsLoading,
  error: parentError,
  onForgotPassword,
}: LoginFormProps) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [emailError, setEmailError] = useState('')
  const [passwordError, setPasswordError] = useState('')
  const [confirmPasswordError, setConfirmPasswordError] = useState('')
  const [isGoogleLoading, setIsGoogleLoading] = useState(false)
  const [isGithubLoading, setIsGithubLoading] = useState(false)
  const isInteractionDisabled = parentIsLoading || isInvitationLookupLoading

  const handleGoogleSignIn = async () => {
    setIsGoogleLoading(true)
    try {
      const request = socialAuthCallbackURL
        ? { provider: 'google' as const, callbackURL: socialAuthCallbackURL }
        : { provider: 'google' as const }
      await authClient.signIn.social(request, {
        onError: (ctx) => {
          setEmailError(ctx.error?.message ?? m.auth_error_google())
          setIsGoogleLoading(false)
        },
      })
    } catch {
      setIsGoogleLoading(false)
    }
  }

  const handleGithubSignIn = async () => {
    setIsGithubLoading(true)
    try {
      const request = socialAuthCallbackURL
        ? { provider: 'github' as const, callbackURL: socialAuthCallbackURL }
        : { provider: 'github' as const }
      await authClient.signIn.social(request, {
        onError: (ctx) => {
          setEmailError(ctx.error?.message ?? m.auth_error_github())
          setIsGithubLoading(false)
        },
      })
    } catch {
      setIsGithubLoading(false)
    }
  }

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault()
    const normalizedEmail = normalizeEmailAddress(email)

    setEmailError('')
    setPasswordError('')
    setConfirmPasswordError('')

    if (!isValidEmailAddress(normalizedEmail)) {
      setEmailError(m.auth_error_invalid_email())
      return
    }

    if (isSignUp) {
      if (password.length < AUTH_PASSWORD_MIN_LENGTH) {
        setPasswordError(
          m.auth_error_password_min_length({
            count: String(AUTH_PASSWORD_MIN_LENGTH),
          }),
        )
        return
      }
      if (password !== confirmPassword) {
        setConfirmPasswordError(m.auth_error_password_mismatch())
        return
      }
    }

    try {
      await onSubmit(normalizedEmail, password)
    } catch {
      const msg = isSignUp
        ? m.auth_error_sign_up_failed()
        : m.auth_error_invalid_credentials()
      setEmailError(msg)
      setPasswordError(msg)
      if (isSignUp) setConfirmPasswordError(msg)
    }
  }

  useEffect(() => {
    if (!parentError) return
    setEmailError((currentError) => currentError || parentError)
    setPasswordError((currentError) => currentError || parentError)
    if (isSignUp) {
      setConfirmPasswordError((currentError) => currentError || parentError)
    }
  }, [isSignUp, parentError])

  useEffect(() => {
    if (!initialEmail) return

    /**
     * Invitation lookups resolve asynchronously after the page loads. Sync the
     * local form state when the invited address arrives so browser autofill or
     * optimistic typing cannot drift away from the invitation recipient.
     */
    setEmail((currentEmail) => {
      const normalizedCurrentEmail = normalizeEmailAddress(currentEmail)
      const normalizedInitialEmail = normalizeEmailAddress(initialEmail)

      if (normalizedCurrentEmail === normalizedInitialEmail) {
        return currentEmail
      }

      return initialEmail
    })
    setEmailError('')
  }, [initialEmail])

  return (
    <motion.div
      className="min-w-0 overflow-hidden rounded-lg border border-border-base bg-surface-raised shadow-[0_16px_48px_rgba(15,23,42,0.10)] transition-colors duration-200 dark:shadow-[0_16px_48px_rgba(0,0,0,0.35)]"
      variants={cardVariants}
    >
      <div className="bg-surface-raised">
        <div className="p-4 transition-colors duration-200 sm:p-5">
          <form
            onSubmit={handleSubmit}
            method="post"
            className="space-y-3"
            autoComplete="on"
          >
            <motion.div
              variants={staggerChildVariants}
              className="space-y-2"
            >
              <Label htmlFor="email" variant="muted">
                {m.auth_form_email_label()}
              </Label>
              <Input
                id="email"
                name="username"
                type="email"
                variant="alt"
                inputSize="large"
                className="h-10 rounded-lg border-border-base bg-surface-base text-foreground-strong placeholder:text-foreground-secondary hover:bg-surface-base focus-visible:border-border-strong"
                placeholder={m.auth_form_email_placeholder()}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  if (emailError) setEmailError('')
                }}
                disabled={isInteractionDisabled}
                readOnly={isInvitationEmailLocked}
                autoComplete={
                  isSignUp
                    ? 'section-sign-up email'
                    : 'section-sign-in username'
                }
                aria-invalid={!!emailError}
                required
              />
              {isInvitationEmailLocked && (
                <p className="text-xs text-foreground-secondary">
                  {m.auth_invitation_tied_to_email()}
                </p>
              )}
              <AnimatePresence>
                {emailError && (
                  <motion.p
                    className="text-xs leading-4 text-foreground-error"
                    initial={{ opacity: 0, y: -5 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -5 }}
                    transition={{ duration: 0.2, ease: 'easeOut' }}
                  >
                    {emailError}
                  </motion.p>
                )}
              </AnimatePresence>
            </motion.div>

            <motion.div
              variants={staggerChildVariants}
              className="space-y-2"
            >
              <Label htmlFor="password" variant="muted">
                {m.auth_form_password_label()}
              </Label>
              <Input
                id="password"
                name="password"
                type="password"
                variant="alt"
                inputSize="large"
                className="h-10 rounded-lg border-border-base bg-surface-base text-foreground-strong placeholder:text-foreground-secondary hover:bg-surface-base focus-visible:border-border-strong"
                placeholder={
                  isSignUp
                    ? m.auth_form_create_password()
                    : m.auth_form_password_placeholder()
                }
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value)
                  if (passwordError) setPasswordError('')
                }}
                disabled={isInteractionDisabled}
                autoComplete={
                  isSignUp
                    ? 'section-sign-up new-password'
                    : 'section-sign-in current-password'
                }
                aria-invalid={!!passwordError}
                showPasswordToggle
                required
              />
              <AnimatePresence>
                {passwordError && (
                  <motion.p
                    className="text-xs leading-4 text-foreground-error"
                    initial={{ opacity: 0, y: -5 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -5 }}
                    transition={{ duration: 0.2, ease: 'easeOut' }}
                  >
                    {passwordError}
                  </motion.p>
                )}
              </AnimatePresence>
            </motion.div>

            <AnimatePresence>
              {isSignUp && (
                <motion.div
                  key="confirm-password"
                  variants={staggerChildVariants}
                  className="overflow-hidden"
                  initial={{ opacity: 0, height: 0, marginTop: 0 }}
                  animate={{ opacity: 1, height: 'auto', marginTop: 12 }}
                  exit={{ opacity: 0, height: 0, marginTop: -12 }}
                  transition={{ duration: 0.2, ease: [0.25, 0.46, 0.45, 0.94] }}
                >
                  <div className="space-y-2">
                    <Label htmlFor="confirmPassword" variant="muted">
                      {m.auth_form_confirm_password()}
                    </Label>
                    <Input
                      id="confirmPassword"
                      name="confirm-password"
                      type="password"
                      variant="alt"
                      inputSize="large"
                      className="h-10 rounded-lg border-border-base bg-surface-base text-foreground-strong placeholder:text-foreground-secondary hover:bg-surface-base focus-visible:border-border-strong"
                      placeholder={m.common_enter_new_password()}
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value)
                        if (confirmPasswordError) setConfirmPasswordError('')
                      }}
                      disabled={isInteractionDisabled}
                      autoComplete="section-sign-up new-password"
                      aria-invalid={!!confirmPasswordError}
                      showPasswordToggle
                      required={isSignUp}
                    />
                    <AnimatePresence>
                      {confirmPasswordError && (
                        <motion.p
                          className="text-xs leading-4 text-foreground-error"
                          initial={{ opacity: 0, y: -5 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -5 }}
                          transition={{ duration: 0.2, ease: 'easeOut' }}
                        >
                          {confirmPasswordError}
                        </motion.p>
                      )}
                    </AnimatePresence>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <motion.div
              variants={staggerChildVariants}
              className="flex min-h-4 items-center justify-end text-sm"
            >
              <AnimatePresence>
                {!isSignUp && onForgotPassword && (
                  <motion.div
                    initial={{ opacity: 0, height: 0, marginTop: 0 }}
                    animate={{ opacity: 1, height: 'auto', marginTop: 0 }}
                    exit={{ opacity: 0, height: 0, marginTop: 0 }}
                    transition={{
                      duration: 0.2,
                      ease: [0.25, 0.46, 0.45, 0.94],
                    }}
                    className="min-w-0 overflow-hidden"
                  >
                    <Button
                      type="button"
                      variant="link"
                      className="h-auto max-w-full whitespace-normal p-0 text-right text-xs leading-4"
                      onClick={onForgotPassword}
                    >
                      {m.auth_login_forgot_password()}
                    </Button>
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>

            <motion.div variants={staggerChildVariants}>
              <Button
                type="submit"
                variant="primaryAlt"
                size="big"
                className="h-10 rounded-lg shadow-none hover:shadow-none"
                disabled={isInteractionDisabled}
              >
                {parentIsLoading
                  ? m.auth_login_submitting()
                  : isSignUp
                    ? m.auth_login_create_account()
                    : m.auth_login_sign_in()}
              </Button>
            </motion.div>
          </form>

          {!isSelfHosted ? (
            <>
              <motion.div
                variants={staggerChildVariants}
                className="my-3 flex items-center gap-3"
              >
                <div className="h-px flex-1 bg-border-base" />
                <span className="text-[11px] font-medium text-foreground-secondary">
                  {m.auth_login_divider()}
                </span>
                <div className="h-px flex-1 bg-border-base" />
              </motion.div>

              <motion.div variants={staggerChildVariants} className="space-y-3">
                <Button
                  type="button"
                  variant="outline"
                  size="big"
                  className="h-10 rounded-lg bg-surface-base text-sm shadow-none hover:bg-surface-overlay"
                  onClick={handleGoogleSignIn}
                  disabled={
                    isGoogleLoading || isGithubLoading || isInteractionDisabled
                  }
                >
                  <GoogleIcon className="mr-2.5 size-5" />
                  {isGoogleLoading
                    ? isSignUp
                      ? m.auth_login_submitting_google_sign_up()
                      : m.auth_login_submitting_google()
                    : isSignUp
                      ? m.auth_login_sign_up_google()
                      : m.auth_login_sign_in_google()}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="big"
                  className="h-10 rounded-lg bg-surface-base text-sm shadow-none hover:bg-surface-overlay"
                  onClick={handleGithubSignIn}
                  disabled={
                    isGithubLoading || isGoogleLoading || isInteractionDisabled
                  }
                >
                  <GitHubIcon className="mr-2.5 size-5" />
                  {isGithubLoading
                    ? isSignUp
                      ? m.auth_login_submitting_github_sign_up()
                      : m.auth_login_submitting_github()
                    : isSignUp
                      ? m.auth_login_sign_up_github()
                      : m.auth_login_sign_in_github()}
                </Button>
              </motion.div>
            </>
          ) : null}
        </div>
      </div>

      <motion.div
        variants={staggerChildVariants}
        className="flex items-center justify-center border-t border-border-base bg-surface-base/60 px-5 py-3 transition-colors duration-200"
      >
        <p className="text-center text-xs text-foreground-tertiary">
          {isSignUp ? (
            <>
              {m.auth_form_already_have_account()}{' '}
              <Button
                type="button"
                onClick={onToggleMode}
                variant="link"
                className="h-auto whitespace-normal p-0 text-xs leading-4"
              >
                {m.auth_login_sign_in()}
              </Button>
            </>
          ) : !isSelfHosted ? (
            <>
              {m.auth_form_no_account()}{' '}
              <Button
                type="button"
                onClick={onToggleMode}
                variant="link"
                className="h-auto whitespace-normal p-0 text-xs leading-4"
              >
                {m.auth_login_create_account()}
              </Button>
            </>
          ) : null}
        </p>
      </motion.div>
    </motion.div>
  )
}
