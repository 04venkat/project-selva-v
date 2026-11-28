import { useRef, useState, type FormEvent } from 'react'
import { api, ApiError } from '../api/client'
import type { BookingOut, SlotOut } from '../api/types'
import { nextAttempt, type AttemptState } from '../lib/idempotency'
import { formatClock, formatLongDate } from '../lib/time'
import { Drawer } from './Drawer'
import { useDrawerClose } from './drawerContext'

const MAX_PARTY = 6

interface BookingDrawerProps {
  slot: SlotOut | null
  onClose: () => void
  /** Called after a success or any capacity change, so the picker can refetch. */
  onChanged: () => void
}

type Status =
  | { phase: 'editing' }
  | { phase: 'submitting' }
  | { phase: 'booked'; booking: BookingOut }
  | { phase: 'error'; error: ApiError }

/** Fingerprint of the form body, so an edit always starts a new attempt. */
function fingerprintOf(slotId: number, name: string, contact: string, party: number): string {
  return JSON.stringify({ slot_id: slotId, name: name.trim(), contact: contact.trim(), party })
}

export function BookingDrawer({ slot, onClose, onChanged }: BookingDrawerProps) {
  const [name, setName] = useState('')
  const [contact, setContact] = useState('')
  const [party, setParty] = useState(1)
  const [status, setStatus] = useState<Status>({ phase: 'editing' })
  const [copied, setCopied] = useState(false)
  // One Idempotency-Key per submission attempt. It lives in a ref, not state or an
  // effect, so StrictMode's double-invoke cannot generate a second key.
  const attempt = useRef<AttemptState | null>(null)
  const requestClose = useDrawerClose()

  const available = slot ? Math.max(0, slot.max_capacity - slot.booked_count) : 0
  const maxParty = Math.min(MAX_PARTY, available)
  const partyOptions = Array.from({ length: maxParty }, (_, i) => i + 1)

  if (!slot) return null
  const current = slot

  const nameError = name.trim().length === 0 ? 'Please enter your name.' : name.trim().length > 120 ? 'Name is too long.' : null
  const contactError = contact.trim().length < 3 ? 'Please enter a phone number or email.' : contact.trim().length > 255 ? 'That is too long.' : null
  const formInvalid = Boolean(nameError || contactError) || party < 1 || party > maxParty

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (formInvalid || status.phase === 'submitting') return

    const fingerprint = fingerprintOf(current.id, name, contact, party)
    attempt.current = nextAttempt(attempt.current, fingerprint)
    const { key } = attempt.current
    setStatus({ phase: 'submitting' })

    try {
      const booking = await api.createBooking(
        { slot_id: current.id, devotee_name: name.trim(), contact_info: contact.trim(), party_size: party },
        key,
      )
      attempt.current = null // terminal: the next booking starts with a new key
      setStatus({ phase: 'booked', booking })
      onChanged()
    } catch (err) {
      const error = err instanceof ApiError ? err : new ApiError('other', 'Something went wrong. Please try again.')
      // Resending the same body with the same key is safe in these cases; the server
      // either replays the stored result or tells us to try again.
      const retryable = error.kind === 'network' || error.kind === 'in_progress' || error.kind === 'unavailable' || error.kind === 'other'
      attempt.current = retryable ? { ...attempt.current!, retryable: true } : null
      setStatus({ phase: 'error', error })
      if (error.kind === 'slot_full') onChanged()
    }
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }

  const heading = status.phase === 'booked' ? 'Your darshan is booked' : 'Book a darshan window'

  return (
    <Drawer open onClose={onClose} title={heading}>
      <div className="space-y-6 p-6">
        <div className="rounded-md border border-brass bg-parchment p-4 text-sm">
          <p className="font-medium">{formatLongDate(current.slot_date)}</p>
          <p className="text-ink-2 tabular-nums">
            {formatClock(current.start_time)} to {formatClock(current.end_time)} &middot; {available} {available === 1 ? 'place' : 'places'} free
          </p>
        </div>

        {status.phase === 'booked' ? (
          <section className="animate-blur-in space-y-4" aria-live="polite">
            <div className="animate-success-pulse rounded-md border border-kumkum bg-canvas p-5 text-center">
              <p className="text-xs uppercase tracking-[0.16em] text-ink-2">Booking reference</p>
              <p className="mt-2 font-mono text-3xl tracking-[0.18em] tabular-nums" data-testid="booking-code">
                {status.booking.booking_code}
              </p>
            </div>
            <p className="text-sm text-ink-2">
              Keep this code. You can look up or cancel your booking with it and your contact details.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => void copyCode(status.booking.booking_code)}
                className="min-h-11 flex-1 rounded-md border border-kumkum px-4 text-sm text-kumkum"
              >
                {copied ? 'Copied' : 'Copy code'}
              </button>
              <button type="button" onClick={requestClose} className="min-h-11 flex-1 rounded-md bg-kumkum px-4 text-sm font-semibold text-canvas">
                Done
              </button>
            </div>
          </section>
        ) : (
          <form onSubmit={submit} noValidate className="space-y-5">
            <div>
              <label htmlFor="booking-name" className="block text-sm font-medium">
                Name
              </label>
              <input
                id="booking-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                maxLength={120}
                aria-invalid={name.length > 0 && nameError ? true : undefined}
                className="mt-1 min-h-11 w-full rounded-md border border-brass bg-canvas px-3 focus:border-kumkum focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="booking-contact" className="block text-sm font-medium">
                Phone or email
              </label>
              <input
                id="booking-contact"
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                autoComplete="email"
                maxLength={255}
                className="mt-1 min-h-11 w-full rounded-md border border-brass bg-canvas px-3 focus:border-kumkum focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="booking-party" className="block text-sm font-medium">
                Party size
              </label>
              <select
                id="booking-party"
                value={party}
                onChange={(e) => setParty(Number(e.target.value))}
                disabled={maxParty === 0}
                className="mt-1 min-h-11 w-full rounded-md border border-brass bg-canvas px-3 focus:border-kumkum focus:outline-none disabled:opacity-60"
              >
                {partyOptions.map((n) => (
                  <option key={n} value={n}>
                    {n} {n === 1 ? 'person' : 'people'}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-ink-2">How many are visiting?</p>
            </div>

            {status.phase === 'error' ? (
              <p role="alert" className="rounded-md border border-kumkum/40 p-3 text-sm text-kumkum">
                {bookingErrorMessage(status.error)}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={formInvalid || status.phase === 'submitting' || maxParty === 0}
              className="min-h-11 w-full rounded-md bg-kumkum px-5 text-sm font-semibold text-canvas disabled:opacity-60"
            >
              {status.phase === 'submitting' ? 'Booking…' : 'Confirm booking'}
            </button>
            {nameError && name.length > 0 ? <p className="text-xs text-kumkum">{nameError}</p> : null}
            {contactError && contact.length > 0 ? <p className="text-xs text-kumkum">{contactError}</p> : null}
          </form>
        )}
      </div>
    </Drawer>
  )
}

function bookingErrorMessage(error: ApiError): string {
  switch (error.kind) {
    case 'slot_full':
      return error.available && error.available > 0
        ? `This window now has ${error.available} place${error.available === 1 ? '' : 's'} left. Choose a smaller party or another window.`
        : 'This window is now full. Please choose another window.'
    case 'in_progress':
      return 'Your previous request is still being processed. Press Confirm again to check its result.'
    case 'network':
      return 'Connection problem. Your booking is not confirmed yet. Press Confirm again to retry safely.'
    case 'idempotency_mismatch':
      return 'Something changed in the form. Please press Confirm again.'
    case 'conflict':
      return error.message
    case 'validation':
      return error.message
    default:
      return 'Something went wrong. Press Confirm again to retry.'
  }
}
