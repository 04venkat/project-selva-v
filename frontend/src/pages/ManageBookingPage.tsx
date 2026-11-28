import { useState, type FormEvent } from 'react'
import { api, ApiError } from '../api/client'
import type { BookingOut, SlotOut } from '../api/types'
import { formatClock, formatLongDate } from '../lib/time'

/** One message for "no such code" and "wrong contact", matching the server's 404. */
const NOT_FOUND_MESSAGE = 'We could not find a booking with these details. Check the reference and the phone number or email you booked with.'

type View =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'found'; booking: BookingOut }
  | { phase: 'cancelled'; booking: BookingOut; slot: SlotOut | null }
  | { phase: 'error'; message: string }

export function ManageBookingPage() {
  const [code, setCode] = useState('')
  const [contact, setContact] = useState('')
  // The verified contact is kept so cancel can send it. The server checks it again.
  const [verifiedContact, setVerifiedContact] = useState<string | null>(null)
  const [view, setView] = useState<View>({ phase: 'idle' })
  const [confirming, setConfirming] = useState(false)

  async function lookup(e: FormEvent) {
    e.preventDefault()
    if (code.trim().length < 4 || contact.trim().length < 3) return
    setView({ phase: 'loading' })
    setConfirming(false)
    try {
      const booking = await api.getBooking(code.trim(), contact.trim())
      setVerifiedContact(contact.trim())
      setView({ phase: 'found', booking })
    } catch (err) {
      setVerifiedContact(null)
      setView({ phase: 'error', message: err instanceof ApiError && err.kind === 'not_found' ? NOT_FOUND_MESSAGE : messageOf(err) })
    }
  }

  async function cancel(booking: BookingOut) {
    if (verifiedContact === null) return
    setView({ phase: 'loading' })
    try {
      const cancelled = await api.cancelBooking(booking.booking_code, verifiedContact)
      // Read the window back so the page can show the places returned to the pool.
      const slots = await api
        .listSlots({ date_from: cancelled.slot_date, date_to: cancelled.slot_date, available_only: false })
        .catch(() => [] as SlotOut[])
      setView({ phase: 'cancelled', booking: cancelled, slot: slots.find((s) => s.id === cancelled.slot_id) ?? null })
    } catch (err) {
      setView({ phase: 'error', message: err instanceof ApiError && err.kind === 'not_found' ? NOT_FOUND_MESSAGE : messageOf(err) })
    }
  }

  return (
    <div className="grid gap-16 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <section className="space-y-6">
        <p className="text-xs uppercase tracking-[0.16em] text-ink-2">Manage booking</p>
        <h1 className="font-display text-5xl leading-tight">Find your darshan</h1>
        <p className="text-ink-2">Enter the reference code from your confirmation, and the phone number or email you booked with.</p>

        <form onSubmit={lookup} className="space-y-5">
          <div>
            <label htmlFor="manage-code" className="block text-sm font-medium">
              Booking reference
            </label>
            <input
              id="manage-code"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              autoCapitalize="characters"
              spellCheck={false}
              className="mt-1 min-h-11 w-full rounded-md border border-brass bg-canvas px-3 font-mono tracking-[0.12em] focus:border-kumkum focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="manage-contact" className="block text-sm font-medium">
              Phone or email
            </label>
            <input
              id="manage-contact"
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              autoComplete="email"
              className="mt-1 min-h-11 w-full rounded-md border border-brass bg-canvas px-3 focus:border-kumkum focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={view.phase === 'loading'}
            className="min-h-11 w-full rounded-md bg-kumkum px-5 text-sm font-semibold text-canvas disabled:opacity-60"
          >
            Find booking
          </button>
        </form>
      </section>

      <section aria-live="polite" className="min-h-64">
        {view.phase === 'idle' ? <p className="text-ink-2">Your booking details will appear here.</p> : null}
        {view.phase === 'loading' ? <p className="text-ink-2">Checking&hellip;</p> : null}

        {view.phase === 'error' ? (
          <p role="alert" className="rounded-md border border-kumkum/40 p-4 text-sm text-kumkum">
            {view.message}
          </p>
        ) : null}

        {view.phase === 'found' ? (
          <BookingCard
            booking={view.booking}
            confirming={confirming}
            onAskCancel={() => setConfirming(true)}
            onCancel={() => cancel(view.booking)}
            onKeep={() => setConfirming(false)}
          />
        ) : null}

        {view.phase === 'cancelled' ? (
          <div className="space-y-4 rounded-md border border-brass bg-parchment p-6">
            <p className="font-display text-3xl">Booking cancelled</p>
            <p className="text-ink-2">
              Reference <span className="font-mono">{view.booking.booking_code}</span> is cancelled.{' '}
              {view.booking.party_size === 1 ? 'Your place is' : `Your ${view.booking.party_size} places are`} back in the pool.
            </p>
            {view.slot ? (
              <p className="text-sm tabular-nums">
                {formatClock(view.slot.start_time)} &ndash; {formatClock(view.slot.end_time)}: {view.slot.available} {view.slot.available === 1 ? 'place' : 'places'} now free.
              </p>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  )
}

function BookingCard({
  booking,
  confirming,
  onAskCancel,
  onCancel,
  onKeep,
}: {
  booking: BookingOut
  confirming: boolean
  onAskCancel: () => void
  onCancel: () => void
  onKeep: () => void
}) {
  const cancelled = booking.status === 'cancelled'
  return (
    <div className="space-y-6 rounded-md border border-brass p-6">
      <div className="flex items-center justify-between">
        <p className="font-mono tracking-[0.12em]">{booking.booking_code}</p>
        <span className={`text-xs uppercase tracking-[0.14em] ${cancelled ? 'text-ink-2' : 'text-kumkum'}`}>{booking.status}</span>
      </div>
      <dl className="grid grid-cols-2 gap-4 text-sm">
        <div>
          <dt className="text-ink-2">Date</dt>
          <dd>{formatLongDate(booking.slot_date)}</dd>
        </div>
        <div>
          <dt className="text-ink-2">Window</dt>
          <dd className="tabular-nums">
            {formatClock(booking.start_time)} &ndash; {formatClock(booking.end_time)}
          </dd>
        </div>
        <div>
          <dt className="text-ink-2">Name</dt>
          <dd>{booking.devotee_name}</dd>
        </div>
        <div>
          <dt className="text-ink-2">Party</dt>
          <dd>{booking.party_size}</dd>
        </div>
      </dl>

      {!cancelled ? (
        confirming ? (
          <div className="space-y-3 rounded-md bg-parchment p-4">
            <p className="text-sm">Cancel this booking? Your places will be released for others straight away.</p>
            <div className="flex gap-3">
              <button type="button" onClick={onCancel} className="min-h-11 flex-1 rounded-md bg-kumkum px-4 text-sm font-semibold text-canvas">
                Yes, cancel
              </button>
              <button type="button" onClick={onKeep} className="min-h-11 flex-1 rounded-md border border-brass px-4 text-sm">
                Keep booking
              </button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={onAskCancel} className="min-h-11 rounded-md border border-kumkum px-4 text-sm text-kumkum">
            Cancel booking
          </button>
        )
      ) : null}
    </div>
  )
}

function messageOf(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Something went wrong. Please try again.'
}
