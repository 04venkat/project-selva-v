import { describe, expect, it } from 'vitest'
import { ApiError, parseApiError } from './client'

describe('parseApiError', () => {
  it('maps slot_full with the remaining count', () => {
    const e = parseApiError(409, { detail: { error: 'slot_full', message: 'This darshan window is full.', available: 1 } }, null)
    expect(e.kind).toBe('slot_full')
    expect(e.available).toBe(1)
  })

  it('maps "still being processed" to in_progress, not slot_full', () => {
    const e = parseApiError(409, { detail: 'A request with this Idempotency-Key is still being processed.' }, null)
    expect(e.kind).toBe('in_progress')
  })

  it('maps the plain-string 409s to conflict', () => {
    expect(parseApiError(409, { detail: 'This darshan window is full.' }, null).kind).toBe('conflict')
    expect(parseApiError(409, { detail: 'This darshan window is closed.' }, null).kind).toBe('conflict')
  })

  it('separates key reuse with a different body from request validation on 422', () => {
    expect(
      parseApiError(422, { detail: 'Idempotency-Key was already used with a different request body.' }, null).kind,
    ).toBe('idempotency_mismatch')
    expect(parseApiError(422, { detail: [{ msg: 'party_size must be at most 6' }] }, null).kind).toBe('validation')
  })

  it('reads Retry-After on 429', () => {
    const e = parseApiError(429, { detail: 'Too many questions.' }, '42')
    expect(e.kind).toBe('rate_limited')
    expect(e.retryAfter).toBe(42)
  })

  it('treats any 5xx as unavailable', () => {
    expect(parseApiError(503, { detail: 'unavailable' }, null).kind).toBe('unavailable')
  })

  it('is an ApiError', () => {
    expect(parseApiError(404, { detail: 'Booking not found.' }, null)).toBeInstanceOf(ApiError)
  })
})
