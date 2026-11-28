import { useEffect, useMemo, useState } from 'react'
import { api, ApiError } from '../api/client'
import type { ShrineEventOut } from '../api/types'
import { formatClock, formatDayLabel, shiftMonth, shrineNow } from '../lib/time'

/** Badge text is derived from requires_slot_booking, the backend's flag, not from the title. */
export function SlotBadge({ required }: { required: boolean }) {
  return required ? (
    <span className="inline-flex items-center rounded-full bg-kumkum px-3 py-1 text-xs font-medium text-canvas">
      Slot-enforced &middot; 15-minute windows
    </span>
  ) : (
    <span className="inline-flex items-center rounded-full border border-brass px-3 py-1 text-xs text-ink-2">
      Walk-in
    </span>
  )
}

function windowsOf(event: ShrineEventOut): string | null {
  const schedule = event.ritual_schedule_json
  if (!schedule || Array.isArray(schedule) || !Array.isArray(schedule.windows)) return null
  const windows = schedule.windows as { start?: unknown; end?: unknown }[]
  const parts = windows
    .filter((w) => typeof w.start === 'string' && typeof w.end === 'string')
    .map((w) => `${formatClock(`${w.start}:00`)} to ${formatClock(`${w.end}:00`)}`)
  return parts.length ? parts.join(' and ') : null
}

export function CalendarPage() {
  const [month, setMonth] = useState(() => shrineNow().date.slice(0, 7))
  // Results are tagged with their month, so a stale response from the previous month
  // is never shown, and no state needs resetting inside the effect.
  const [loaded, setLoaded] = useState<{ month: string; events: ShrineEventOut[] } | null>(null)
  const [failed, setFailed] = useState<{ month: string; message: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .monthEvents(month)
      .then((e) => {
        if (!cancelled) setLoaded({ month, events: e })
      })
      .catch((err: unknown) => {
        if (!cancelled) setFailed({ month, message: err instanceof ApiError ? err.message : 'The calendar could not be loaded.' })
      })
    return () => {
      cancelled = true
    }
  }, [month])

  const events = loaded?.month === month ? loaded.events : null
  const error = failed?.month === month ? failed.message : null

  const label = useMemo(() => {
    const [y, m] = month.split('-').map(Number)
    return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  }, [month])

  return (
    <div className="space-y-12">
      <header className="animate-mask-wipe flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.16em] text-ink-2">Sacred calendar</p>
          <h1 className="mt-2 font-display text-5xl">{label}</h1>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setMonth((m) => shiftMonth(m, -1))}
            className="min-h-11 rounded-md border border-brass px-4 text-sm hover:bg-parchment"
          >
            Previous month
          </button>
          <button
            type="button"
            onClick={() => setMonth((m) => shiftMonth(m, 1))}
            className="min-h-11 rounded-md border border-brass px-4 text-sm hover:bg-parchment"
          >
            Next month
          </button>
        </div>
      </header>

      <div className="flex flex-wrap gap-6 text-sm text-ink-2">
        <span className="flex items-center gap-2">
          <SlotBadge required />
          Book a place before you come.
        </span>
        <span className="flex items-center gap-2">
          <SlotBadge required={false} />
          Come without booking.
        </span>
      </div>

      {error ? (
        <p role="alert" className="rounded-md border border-kumkum/40 p-4 text-sm text-kumkum">
          {error}
        </p>
      ) : null}
      {events === null && !error ? <p className="text-ink-2">Loading the month&hellip;</p> : null}
      {events !== null && events.length === 0 ? <p className="text-ink-2">No observances are listed for this month.</p> : null}

      {events && events.length > 0 ? (
        <ol className="divide-y divide-brass border-y border-brass">
          {events.map((e) => {
            const windows = windowsOf(e)
            return (
              <li key={e.id} className="grid gap-3 py-6 md:grid-cols-[10rem_1fr_auto] md:gap-8">
                <p className="font-medium tabular-nums">{formatDayLabel(e.event_date)}</p>
                <div className="space-y-1">
                  <h2 className="font-display text-2xl">{e.title}</h2>
                  {e.lunar_tithi ? <p className="text-sm text-ink-2">{e.lunar_tithi}</p> : null}
                  {e.description ? <p className="max-w-xl text-ink-2">{e.description}</p> : null}
                  {windows && e.requires_slot_booking ? <p className="text-sm tabular-nums text-ink-2">Windows: {windows}</p> : null}
                </div>
                <div className="md:justify-self-end">
                  <SlotBadge required={e.requires_slot_booking} />
                </div>
              </li>
            )
          })}
        </ol>
      ) : null}

      <p className="text-xs text-ink-2">
        Lunar dates are approximate. Confirm them against the local panchang.
      </p>
    </div>
  )
}
