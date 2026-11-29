import type { ShrineEventOut } from '../api/types'
import { formatLongDate } from '../lib/time'
import { monthCells, observanceLabel } from '../lib/calendarGrid'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

interface DateGridProps {
  month: string // YYYY-MM
  today: string // YYYY-MM-DD in IST
  daysWithWindows: Set<string>
  eventsByDate: Map<string, ShrineEventOut>
  selected: string | null
  onSelect: (iso: string) => void
}

/**
 * Monthly grid for the booking picker. Days before today, and days with no windows,
 * are disabled. Observance days carry a kumkum dot and a short label, and their full
 * title as a tooltip.
 */
export function DateGrid({ month, today, daysWithWindows, eventsByDate, selected, onSelect }: DateGridProps) {
  const cells = monthCells(month)

  return (
    <div role="group" aria-label="Choose a date" className="space-y-2">
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] uppercase tracking-[0.12em] text-ink-2">
        {WEEKDAYS.map((w) => (
          <span key={w} aria-hidden="true">
            {w}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {cells.map((iso, i) => {
          if (!iso) return <span key={`pad-${i}`} aria-hidden="true" />
          const day = Number(iso.slice(8, 10))
          const event = eventsByDate.get(iso)
          const hasWindows = daysWithWindows.has(iso)
          const past = iso < today
          const disabled = past || !hasWindows
          const isSelected = iso === selected
          const label = [formatLongDate(iso), event ? event.title : null, !hasWindows ? 'no windows' : null]
            .filter(Boolean)
            .join(', ')

          return (
            <button
              key={iso}
              type="button"
              disabled={disabled}
              aria-pressed={isSelected}
              aria-label={label}
              title={event ? event.title : undefined}
              onClick={() => onSelect(iso)}
              className={`relative flex min-h-14 flex-col items-center justify-start gap-0.5 rounded-md border px-1 py-1.5 text-sm tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                isSelected
                  ? 'border-kumkum bg-kumkum text-canvas'
                  : event
                    ? 'border-kumkum/40 bg-parchment hover:border-kumkum'
                    : 'border-brass bg-canvas hover:border-kumkum'
              }`}
            >
              <span className="font-medium">{day}</span>
              {event ? (
                <>
                  <span
                    aria-hidden="true"
                    className={`size-1.5 rounded-full ${isSelected ? 'bg-canvas' : 'bg-kumkum'}`}
                  />
                  <span
                    aria-hidden="true"
                    className={`w-full truncate text-center text-[10px] leading-tight ${isSelected ? 'text-canvas' : 'text-kumkum'}`}
                  >
                    {observanceLabel(event.title)}
                  </span>
                </>
              ) : null}
            </button>
          )
        })}
      </div>
    </div>
  )
}
