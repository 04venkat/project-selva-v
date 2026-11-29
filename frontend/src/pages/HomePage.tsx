import { useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError } from '../api/client'
import type { ShrineEventOut, SlotOut } from '../api/types'
import { AARATI_TIMINGS, SANCTUM_HOURS_NOTE, type AaratiTiming } from '../content/shrine'
import { BookingDrawer } from '../components/BookingDrawer'
import { DateGrid } from '../components/DateGrid'
import { firstBookableDay, monthCells } from '../lib/calendarGrid'
import { formatClock, formatLongDate, isWindowPast, monthOf, shiftMonth, shrineNow, type ShrineNow } from '../lib/time'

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
            ? `Window ${formatClock(live.start_time)} to ${formatClock(live.end_time)}, ${live.available} ${live.available === 1 ? 'place' : 'places'} free.`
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
        </div>
      )}
    </section>
  )
}

function shiftMonthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

/** The booking calendar: a month grid on the left, the chosen day's windows on the right. */
const NO_SLOTS: SlotOut[] = []

function BookingCalendar({
  month,
  monthData,
  error,
  now,
  selectedDate,
  onMonth,
  onSelectDate,
  onPick,
  onRetry,
}: {
  month: string
  monthData: { month: string; slots: SlotOut[]; events: ShrineEventOut[] } | null
  error: string | null
  now: ShrineNow
  selectedDate: string | null
  onMonth: (month: string) => void
  onSelectDate: (iso: string) => void
  onPick: (slot: SlotOut) => void
  onRetry: () => void
}) {
  const current = monthData?.month === month ? monthData : null
  // While a new month loads, the last layout stays on screen (dimmed), so the page does not shrink and jump.
  const loading = current === null
  const slots = current?.slots ?? NO_SLOTS
  const hasLoadedOnce = monthData !== null
  const listRef = useRef<HTMLDivElement>(null)

  const daysWithWindows = useMemo(() => new Set((slots ?? []).map((s) => s.slot_date)), [slots])
  const eventsByDate = useMemo(
    () => new Map((current?.events ?? []).map((e) => [e.event_date, e])),
    [current],
  )
  // The day shown: the one the visitor picked, or the first bookable day in the month.
  const defaultDay = useMemo(
    () => firstBookableDay(monthCells(month), now.date, daysWithWindows),
    [month, now.date, daysWithWindows],
  )
  const activeDay = selectedDate && daysWithWindows.has(selectedDate) ? selectedDate : defaultDay
  const dayEvent = activeDay ? eventsByDate.get(activeDay) ?? null : null
  const dayWindows = (slots ?? []).filter((s) => s.slot_date === activeDay).sort((a, b) => a.start_time.localeCompare(b.start_time))
  // The earliest window that has not ended and still has room.
  const nextAvailable = dayWindows.find((s) => !isWindowPast(s.slot_date, s.end_time, now) && s.status === 'open' && s.available > 0)

  // Place the earliest open window at the top of the list, once per load or date change.
  // Ended windows stay above it, so the visitor can scroll back to them. Only the list
  // scrolls: scrollIntoView and window scrolling are not used, so the page never moves.
  // offsetTop is measured from the list, which is the offset parent (position: relative).
  const nextId = nextAvailable?.id ?? null
  const positionedFor = useRef<string | null>(null)
  useEffect(() => {
    const list = listRef.current
    if (!list || loading || !activeDay) return
    const key = `${month}|${activeDay}`
    if (positionedFor.current === key) return
    positionedFor.current = key
    if (nextId === null) return
    const target = list.querySelector<HTMLElement>(`[data-slot-id="${nextId}"]`)
    if (target) list.scrollTop = target.offsetTop
  }, [loading, month, activeDay, nextId])

  return (
    <section aria-labelledby="picker-heading" className="animate-mask-wipe space-y-8" style={{ overflowAnchor: 'none' }}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="picker-heading" className="font-display text-4xl">
            Reserve your place
          </h2>
          <p className="mt-2 max-w-xl text-ink-2">Pick a day, then a fifteen-minute window. Times are in Indian Standard Time.</p>
        </div>
      </div>

      {error ? (
        <p role="alert" className="rounded-md border border-kumkum/40 p-4 text-sm text-kumkum">
          {error}{' '}
          <button type="button" className="underline" onClick={onRetry}>
            Try again
          </button>
        </p>
      ) : null}

      {!hasLoadedOnce && !error ? <p className="text-ink-2">Loading the month&hellip;</p> : null}

      {hasLoadedOnce || loading ? (
        <div aria-busy={loading} className={`transition-opacity ${loading ? 'opacity-60' : ''}`}>
        {/* items-start: the right column is padded by the nav row's height, so the weekday row and the selected-date heading share one top line. */}
        <div className="grid items-start gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-14">
          <div className="min-w-0 min-h-[26rem]">
            <div className="mb-3 flex h-9 items-center justify-center gap-4">
              <button
                type="button"
                disabled={isCurrentMonthOf(month, now)}
                onClick={() => onMonth(shiftMonth(month, -1))}
                className="h-9 rounded-md border border-brass px-3 text-sm hover:bg-parchment disabled:opacity-40"
              >
                Previous
              </button>
              <p className="min-w-40 text-center font-medium">{shiftMonthLabel(month)}</p>
              <button
                type="button"
                onClick={() => onMonth(shiftMonth(month, 1))}
                className="h-9 rounded-md border border-brass px-3 text-sm hover:bg-parchment"
              >
                Next
              </button>
            </div>
            <DateGrid
              month={month}
              today={now.date}
              daysWithWindows={daysWithWindows}
              eventsByDate={eventsByDate}
              selected={activeDay}
              onSelect={onSelectDate}
            />
          </div>

          <div className="min-w-0">
            {/* Fixed-height slot panel: it stays the same size while a month or day loads. */}
            <div className="mb-3 flex h-9 items-center justify-between gap-4 border-b border-brass/60">
              <p className="whitespace-nowrap font-display text-2xl leading-none">
                {activeDay ? formatLongDate(activeDay) : '\u00a0'}
              </p>
              <p
                title={dayEvent?.title}
                className={`min-w-0 truncate text-[11px] uppercase tracking-[0.14em] ${dayEvent ? 'text-kumkum' : 'text-ink-2'}`}
              >
                {dayEvent
                  ? `${dayEvent.title}${dayEvent.requires_slot_booking ? '' : ' · walk-in'}`
                  : 'Select a 15-minute window'}
              </p>
            </div>
            <div
              ref={listRef}
              className="relative h-[430px] overflow-y-auto rounded-md border border-brass bg-canvas p-2 pr-3 [scrollbar-color:var(--color-brass)_transparent] [scrollbar-width:thin]"
            >
              {activeDay ? (
              <ul role="list" className="grid gap-3">
                {dayWindows.map((s) => {
                  const past = isWindowPast(s.slot_date, s.end_time, now)
                  const full = s.available <= 0 || s.status !== 'open'
                  const disabled = past || full
                  const isNext = nextAvailable?.id === s.id
                  return (
                    <li key={s.id} data-slot-id={s.id}>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => onPick(s)}
                        className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-md border bg-parchment px-4 py-3 text-left transition-colors hover:border-kumkum disabled:cursor-not-allowed disabled:opacity-50 ${
                          isNext ? 'border-kumkum' : 'border-brass'
                        }`}
                      >
                        <span className="tabular-nums">
                          <span className="block font-medium">
                            {formatClock(s.start_time)} &ndash; {formatClock(s.end_time)}
                          </span>
                          <span className="block text-xs text-ink-2">
                            {past ? 'Ended' : full ? 'Full' : `${s.available} ${s.available === 1 ? 'place' : 'places'} free`}
                            {isNext ? ' · Next available' : ''}
                          </span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
              ) : (
                <p className="p-3 text-ink-2">{loading ? '' : 'No darshan windows are open for the rest of this month.'}</p>
              )}
            </div>
          </div>
        </div>
        </div>
      ) : null}
    </section>
  )
}

function isCurrentMonthOf(month: string, now: ShrineNow): boolean {
  return month === now.date.slice(0, 7)
}

export function HomePage() {
  const now = useShrineClock()
  const [month, setMonth] = useState(() => monthOf(now.date))
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [monthData, setMonthData] = useState<{ month: string; slots: SlotOut[]; events: ShrineEventOut[] } | null>(null)
  const [monthError, setMonthError] = useState<string | null>(null)
  const [todaySlots, setTodaySlots] = useState<SlotOut[]>([])
  const [version, setVersion] = useState(0)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [openCount, setOpenCount] = useState(0)

  // Today's windows feed the status card, whichever month is on screen.
  useEffect(() => {
    let cancelled = false
    api
      .listSlots({ date_from: now.date, date_to: now.date, available_only: false })
      .then((s) => !cancelled && setTodaySlots(s))
      .catch(() => !cancelled && setTodaySlots([]))
    return () => {
      cancelled = true
    }
  }, [now.date, now.time, version])

  // The displayed month's windows and observances. Reloads on month change, booking and retry.
  useEffect(() => {
    let cancelled = false
    const [y, m] = month.split('-').map(Number)
    const first = `${month}-01`
    const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
    Promise.all([
      api.listSlots({ date_from: first, date_to: last, available_only: false }),
      api.monthEvents(month),
    ])
      .then(([slots, events]) => {
        if (cancelled) return
        setMonthData({ month, slots, events })
        setMonthError(null)
      })
      .catch((err: unknown) => {
        if (!cancelled) setMonthError(err instanceof ApiError ? err.message : 'The calendar could not be loaded.')
      })
    return () => {
      cancelled = true
    }
  }, [month, version])

  // Look the slot up by id each render, so the drawer shows the refreshed count after a slot_full.
  const selected = useMemo(
    () => (monthData?.slots ?? []).find((s) => s.id === selectedId) ?? null,
    [monthData, selectedId],
  )

  return (
    <div className="space-y-20">
      <SanctumStatus slots={todaySlots} now={now} />
      <LunarHighlight now={now} />
      <BookingCalendar
        month={month}
        monthData={monthData}
        error={monthError}
        now={now}
        selectedDate={selectedDate}
        onMonth={(next) => {
          setMonth(next)
          setSelectedDate(null)
        }}
        onSelectDate={setSelectedDate}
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
