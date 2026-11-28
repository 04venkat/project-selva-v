/**
 * Idempotency-Key lifecycle for booking submissions.
 *
 * A key is reused only to resend the SAME body after a network error or a
 * "still being processed" response. Any change to the body, or any terminal
 * response, starts a new attempt with a new key. This keeps a retry from creating
 * a second booking, and stops one attempt's key from being sent for a different one.
 */
export interface AttemptState {
  key: string
  fingerprint: string
  /** True once the attempt ended in a way where resending the same body is safe. */
  retryable: boolean
}

export function nextAttempt(
  previous: AttemptState | null,
  fingerprint: string,
  newKey: () => string = () => crypto.randomUUID(),
): AttemptState {
  if (previous && previous.retryable && previous.fingerprint === fingerprint) return previous
  return { key: newKey(), fingerprint, retryable: false }
}
