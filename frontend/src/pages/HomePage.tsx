import { useEffect, useMemo, useState } from 'react'
import { api, ApiError } from '../api/client'
import type { ShrineEventOut, SlotOut } from '../api/types'
import { AARATI_TIMINGS, SANCTUM_HOURS_NOTE, type AaratiTiming } from '../content/shrine'
import { BookingDrawer } from '../components/BookingDrawer'
import { addDays, formatClock, formatDayLabel, formatLongDate, isWindowPast, monthOf, shiftMonth, shrineNow, type ShrineNow } from '../lib/time'

const PICKER_DAYS = 14
const CAPACITY = 6

/** Re-read the IST clock once a minute, so the status, past windows and counts stay current. */
function useShrineClock(): ShrineNow {
  const [now, setNow] = useState(() => shrineNow())
  useEffect(() => {
    const id = setInterval(() => setNow(shrineNow()), 60_000)
    return () => clearInterval(id)
  }, [])
  return now
}

/** The next aarti today, or the first one tomorrow once today's have passed. */
function nextAarati(now: ShrineNow): AaratiTiming & { tomorrow: boolean } {
  const later = AARATI_TIMINGS.find((a) => a.time > now.time)
  return later ? { ...later, tomorrow: false } : { ...AARATI_TIMINGS[0], tomorrow: true }
}

function SanctumStatus({ slots, now }: { slots: SlotOut[]; now: ShrineNow }) {
  const live = slots.find(
    (s) => s.slot_date === now.date && s.start_time.slice(0, 5) <= now.time && !isWindowPast(s.slot_date, s.end_time, now) && s.status === 'open',
  )
  const next = nextAarati(now)

  return (
    <section aria-labelledby="sanctum-status" className="animate-mask-wipe grid gap-8 md:grid-cols-[1.2fr_1fr]">
      <div>
        <p className="text-xs uppercase tracking-[0.16em] text-ink-2">Sanctum status</p>
        <h2 id="sanctum-status" className="mt-2 font-display text-4xl leading-tight">
          {live ? 'A darshan window is in progress.' : 'The shrine is quiet right now.'}
        </h2>
        <p className="mt-3 text-ink-2">
          {live
            ? `Window ${formatClock(live.start_time)} to ${formatClock(live.end_time)}, ${live.available} of ${CAPACITY} places free.`
            : `Next aarti: ${next.name.toLowerCase()} at ${formatClock(`${next.time}:00`)}${next.tomorrow ? ' tomorrow' : ''} (${next.note.toLowerCase()}).`}
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 self-start border-l border-brass pl-6">
        {AARATI_TIMINGS.map((a) => (
          <div key={a.name}>
            <dt className="text-xs uppercase tracking-[0.14em] text-ink-2">{a.name}</dt>
            <dd className="mt-1 font-display text-2xl tabular-nums">{formatClock(`${a.time}:00`)}</dd>
            <dd className="text-xs text-ink-2">{a.note}</dd>
          </div>
        ))}
        <div className="col-span-2 text-xs text-ink-2">{SANCTUM_HOURS_NOTE}</div>
      </dl>
    </section>
  )
}

function LunarHighlight({ now }: { now: ShrineNow }) {
  const [loaded, setLoaded] = useState<{ key: string; event: ShrineEventOut | null } | null>(null)
  const key = now.date

  useEffect(() => {
    let cancelled = false
    const month = monthOf(now.date)
    // Two months, because a month can end within days of the visit.
    Promise.all([api.monthEvents(month), api.monthEvents(shiftMonth(month, 1))])
      .then(([a, b]) => {
        if (cancelled) return
        const upcoming = [...a, ...b].filter((e) => e.event_date >= now.date).sort((x, y) => x.event_date.localeCompare(y.event_date))
        setLoaded({ key, event: upcoming[0] ?? null })
      })
      .catch(() => {
        if (!cancelled) setLoaded({ key, event: null })
      })
    return () => {
      cancelled = true
    }
  }, [now.date, key])

  const current = loaded?.key === key ? loaded : null
  const event = current?.event ?? null
  const isToday = event !== null && event.event_date === now.date

  return (
    <section aria-labelledby="lunar-highlight" className="animate-mask-wipe border-t border-brass pt-10">
      <p className="text-xs uppercase tracking-[0.16em] text-ink-2">{isToday ? 'Today’s lunar highlight' : 'Next observance'}</p>
      {current === null ? (
        <p className="mt-3 text-ink-2">Loading the sacred calendar&hellip;</p>
      ) : event === null ? (
        <p className="mt-3 text-ink-2">No observance is listed in the coming weeks.</p>
      ) : (
        <div className="mt-3">
          <h2 id="lunar-highlight" className="font-display text-3xl">{event.title}</h2>
          <p className="mt-1 text-sm text-ink-2">
            {formatLongDate(event.event_date)}
            {event.lunar_tithi ? ` · ${event.lunar_tithi}` : ''}
          </p>
          {event.requires_slot_booking ? <p className="mt-1 text-xs text-kumkum">Slot booking required</p> : null}
          {event.description ? <p className="mt-3 max-w-xl leading-relaxed">{event.description}</p> : null}
          <p className="mt-2 text-xs text-ink-2">Lunar dates are approximate. Confirm them against the local panchang.</p>
        </div>
      )}
    </section>
  )
}

function isBookable(s: SlotOut, now: ShrineNow): boolean {
  return s.status === 'open' && s.available > 0 && !isWindowPast(s.slot_date, s.end_time, now)
}

function SlotPicker({
  slots,
  error,
  now,
  onPick,
  onRetry,
}: {
  slots: SlotOut[] | null
  error: string | null
  now: ShrineNow
  onPick: (slot: SlotOut) => void
  onRetry: () => void
}) {
  const [day, setDay] = useState<string | null>(null)

  const days = useMemo(() => {
    const byDate = new Map<string, SlotOut[]>()
    for (const s of slots ?? []) byDate.set(s.slot_date, [...(byDate.get(s.slot_date) ?? []), s])
    return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [slots])

  // Default to the first day that still has a bookable window, not just the first day listed.
  const firstBookable = days.find(([, list]) => list.some((s) => isBookable(s, now)))?.[0]
  const activeDay = day && days.some(([d]) => d === day) ? day : firstBookable ?? days[0]?.[0] ?? null
  const activeSlots = days.find(([d]) => d === activeDay)?.[1] ?? []

  return (
    <section aria-labelledby="picker-heading" className="animate-mask-wipe space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="picker-heading" className="font-display text-4xl">
            Reserve your place
          </h2>
          <p className="mt-2 max-w-xl text-ink-2">
            Each window lasts fifteen minutes. Choose a time that suits you.
          </p>
        </div>
        <p className="text-xs text-ink-2">Times are in Indian Standard Time.</p>
      </div>

      {error ? (
        <p role="alert" className="rounded-md border border-kumkum/40 p-4 text-sm text-kumkum">
          {error}{' '}
          <button type="button" className="underline" onClick={onRetry}>
            Try again
          </button>
        </p>
      ) : null}

      {slots === null && !error ? <p className="text-ink-2">Loading windows&hellip;</p> : null}
      {slots !== null && days.length === 0 ? <p className="text-ink-2">No darshan windows are open in the next two weeks.</p> : null}

      {days.length > 0 ? (
        <>
          <div role="tablist" aria-label="Days with windows" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
            {days.map(([d]) => (
              <button
                key={d}
                role="tab"
                aria-selected={d === activeDay}
                onClick={() => setDay(d)}
                className={`min-h-11 shrink-0 rounded-md border px-4 text-sm tabular-nums transition-colors ${
                  d === activeDay ? 'border-kumkum bg-kumkum text-canvas' : 'border-brass hover:bg-parchment'
                }`}
              >
                {formatDayLabel(d)}
              </button>
            ))}
          </div>

          <ul role="list" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {activeSlots.map((s) => {
              const past = isWindowPast(s.slot_date, s.end_time, now)
              const full = s.available <= 0 || s.status !== 'open'
              const disabled = past || full
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onPick(s)}
                    className="flex min-h-11 w-full items-center justify-between gap-3 rounded-md border border-brass bg-parchment px-4 py-3 text-left transition-colors hover:border-kumkum disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className="tabular-nums">
                      <span className="block font-medium">
                        {formatClock(s.start_time)} &ndash; {formatClock(s.end_time)}
                      </span>
                      <span className="block text-xs text-ink-2">
                        {past ? 'Ended' : full ? 'Full' : `${s.available} ${s.available === 1 ? 'place' : 'places'} free`}
                      </span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </>
      ) : null}
    </section>
  )
}

export function HomePage() {
  const now = useShrineClock()
  const [slots, setSlots] = useState<SlotOut[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [openCount, setOpenCount] = useState(0)

  // One fetch serves the status card and the picker. It reruns on each minute tick,
  // after a booking, and on retry. Previous data stays on screen while it loads.
  useEffect(() => {
    let cancelled = false
    api
      .listSlots({ date_from: now.date, date_to: addDays(now.date, PICKER_DAYS), available_only: false })
      .then((s) => {
        if (!cancelled) {
          setSlots(s)
          setError(null)
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Windows could not be loaded.')
      })
    return () => {
      cancelled = true
    }
  }, [now.date, now.time, version])

  // Look the slot up by id each render, so the drawer shows the refreshed count after a slot_full.
  const selected = useMemo(() => (slots ?? []).find((s) => s.id === selectedId) ?? null, [slots, selectedId])

  return (
    <div className="space-y-20">
      <SanctumStatus slots={slots ?? []} now={now} />
      <LunarHighlight now={now} />
      <SlotPicker
        slots={slots}
        error={error}
        now={now}
        onPick={(s) => {
          setSelectedId(s.id)
          setOpenCount((n) => n + 1)
        }}
        onRetry={() => setVersion((v) => v + 1)}
      />
      {selected ? (
        <BookingDrawer
          key={`${selected.id}-${openCount}`}
          slot={selected}
          onClose={() => setSelectedId(null)}
          onChanged={() => setVersion((v) => v + 1)}
        />
      ) : null}
    </div>
  )
}
