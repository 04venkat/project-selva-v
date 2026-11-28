/**
 * Editorial content that the backend does not provide.
 *
 * Everything in this file that says PROVISIONAL or PLACEHOLDER must be confirmed
 * with the shrine committee before launch. The UI labels these values; it never
 * presents them as verified.
 */

export interface AaratiTiming {
  name: string
  time: string // HH:MM, 24-hour
  note: string
}

/** PROVISIONAL: not from the backend and not confirmed by the committee. */
export const AARATI_TIMINGS: AaratiTiming[] = [
  { name: 'Morning aarti', time: '07:00', note: 'Provisional' },
  { name: 'Evening aarti', time: '19:00', note: 'Provisional' },
]

export const SANCTUM_HOURS_NOTE = 'Provisional hours, to be confirmed with the shrine committee.'

export interface EtiquetteSection {
  title: string
  body: string[]
}

/** Copied from backend/data/docs/shrine-visiting-etiquette.md. Keep the two in step. */
export const ETIQUETTE: EtiquetteSection[] = [
  {
    title: 'Booking a darshan window',
    body: [
      'Darshan is offered in timed windows of fifteen minutes. Book your window in advance and keep your booking code. You can look up or cancel your booking with that code and the contact details you gave when booking.',
      'Cancel a booking you will not use, so that the time can be offered to someone else.',
    ],
  },
  {
    title: 'Arriving and leaving',
    body: [
      'Arrive a few minutes before your window starts. Please keep to the window\u2019s end time so the next visitors can come in, and keep the entrance and the approach clear for others.',
    ],
  },
  {
    title: 'Footwear and dress',
    body: [
      'Remove footwear before entering the shrine. Dress modestly, covering shoulders and knees, as you would for any place of worship.',
    ],
  },
  {
    title: 'Offerings',
    body: [
      'Simple offerings are welcome, such as flowers, durva grass and sweets. Please do not leave food that will spoil or attract pests in the shrine. Offerings made at the shrine are collected and cared for by volunteers.',
    ],
  },
  {
    title: 'Photography',
    body: [
      'Photography is permitted outside the sanctum. Please do not use flash near the deity, and do not block other visitors for a photograph.',
    ],
  },
  {
    title: 'Walk-in observances',
    body: [
      'On the full-moon and new-moon days, and on some festival days, the shrine welcomes visitors without a booking. The sacred calendar marks which days need a booking and which are walk-in days.',
    ],
  },
  {
    title: 'Respect for other traditions',
    body: [
      'Visitors come from many traditions within Hinduism and from other faiths. Please be courteous to everyone, and ask the volunteers if you are unsure of a custom.',
    ],
  },
]

/** PLACEHOLDER: the founder's words must come from the founder. */
export const FOUNDER_PLACEHOLDER_NOTE =
  'Placeholder text. The founder’s own words will appear here once they are supplied.'
