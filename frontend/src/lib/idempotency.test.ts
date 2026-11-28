import { describe, expect, it } from 'vitest'
import { nextAttempt, type AttemptState } from './idempotency'

const keys = () => {
  let n = 0
  return () => `key-${++n}`
}

describe('nextAttempt', () => {
  it('starts a new key for the first attempt', () => {
    const a = nextAttempt(null, 'fp-1', keys())
    expect(a.key).toBe('key-1')
    expect(a.retryable).toBe(false)
  })

  it('reuses the key to resend the same body after a retryable failure', () => {
    const prev: AttemptState = { key: 'k-same', fingerprint: 'fp-1', retryable: true }
    expect(nextAttempt(prev, 'fp-1', keys()).key).toBe('k-same')
  })

  it('does not reuse a key after a terminal response, even for the same body', () => {
    const prev: AttemptState = { key: 'k-old', fingerprint: 'fp-1', retryable: false }
    expect(nextAttempt(prev, 'fp-1', keys()).key).not.toBe('k-old')
  })

  it('starts a new key when the body changed, even if the last failure was retryable', () => {
    const prev: AttemptState = { key: 'k-old', fingerprint: 'fp-1', retryable: true }
    expect(nextAttempt(prev, 'fp-2', keys()).key).not.toBe('k-old')
  })

  it('generates real UUIDs by default', () => {
    const a = nextAttempt(null, 'fp')
    expect(a.key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})
