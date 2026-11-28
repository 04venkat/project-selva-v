import type {
  BookingCancel,
  ChatRequest,
  ChatTurn,
  BookingCreate,
  BookingOut,
  ChatResponse,
  HeritageOut,
  ShrineEventOut,
  SlotOut,
} from './types'

export const API_BASE: string =
  import.meta.env.VITE_API_BASE ?? 'http://localhost:8000/api'

/**
 * Normalized failure. The backend's `detail` arrives in four shapes, so the UI
 * branches on `kind`, never on raw strings.
 */
export type ApiErrorKind =
  | 'slot_full' // 409 with {error:"slot_full", available}
  | 'in_progress' // 409 "still being processed": retry with the SAME Idempotency-Key
  | 'conflict' // other 409 (slot closed, slot-full IntegrityError path)
  | 'idempotency_mismatch' // 422 key reused with a different body
  | 'validation' // 422 request validation
  | 'not_found' // 404
  | 'rate_limited' // 429, retryAfter in seconds
  | 'unavailable' // 503, or any other 5xx
  | 'network' // fetch rejected: server unreachable or offline
  | 'other'

export class ApiError extends Error {
  readonly kind: ApiErrorKind
  readonly status: number
  readonly available?: number
  readonly retryAfter?: number

  constructor(
    kind: ApiErrorKind,
    message: string,
    status = 0,
    extra: { available?: number; retryAfter?: number } = {},
  ) {
    super(message)
    this.name = 'ApiError'
    this.kind = kind
    this.status = status
    this.available = extra.available
    this.retryAfter = extra.retryAfter
  }
}

type Detail = string | { error?: string; message?: string; available?: number } | { msg: string }[] | undefined

function messageFrom(detail: Detail, fallback: string): string {
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) return detail.map((d) => d.msg).join('; ') || fallback
  if (detail && typeof detail === 'object' && 'message' in detail && detail.message) return detail.message
  return fallback
}

/** Classify an HTTP error response. Exported for tests. */
export function parseApiError(status: number, body: unknown, retryAfterHeader: string | null): ApiError {
  const detail = (body as { detail?: Detail } | null)?.detail
  const message = messageFrom(detail, `Request failed (${status})`)

  if (status === 429) {
    const seconds = Number(retryAfterHeader)
    return new ApiError('rate_limited', message, status, {
      retryAfter: Number.isFinite(seconds) && seconds > 0 ? seconds : 60,
    })
  }
  if (status === 409) {
    if (detail && typeof detail === 'object' && !Array.isArray(detail) && detail.error === 'slot_full') {
      return new ApiError('slot_full', message, status, { available: detail.available ?? 0 })
    }
    if (/still being processed/i.test(message)) return new ApiError('in_progress', message, status)
    return new ApiError('conflict', message, status)
  }
  if (status === 422) {
    if (/already used with a different/i.test(message)) return new ApiError('idempotency_mismatch', message, status)
    return new ApiError('validation', message, status)
  }
  if (status === 404) return new ApiError('not_found', message, status)
  if (status >= 500) return new ApiError('unavailable', message, status)
  return new ApiError('other', message, status)
}

async function request<T>(path: string, init: RequestInit & { idempotencyKey?: string } = {}): Promise<T> {
  const { idempotencyKey, ...rest } = init
  // Only Content-Type and Idempotency-Key are sent. Any other custom header would
  // trigger a CORS preflight that the backend does not allow.
  const headers: Record<string, string> = {}
  if (rest.body !== undefined) headers['Content-Type'] = 'application/json'
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey

  let response: Response
  try {
    response = await fetch(`${API_BASE}${path}`, { ...rest, headers })
  } catch {
    throw new ApiError('network', 'The shrine service cannot be reached right now.')
  }

  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw parseApiError(response.status, body, response.headers.get('Retry-After'))
  }
  return (await response.json()) as T
}

export interface SlotQuery {
  date_from?: string
  date_to?: string
  available_only?: boolean
}

export const api = {
  listSlots(query: SlotQuery = {}): Promise<SlotOut[]> {
    const params = new URLSearchParams()
    if (query.date_from) params.set('date_from', query.date_from)
    if (query.date_to) params.set('date_to', query.date_to)
    // Full windows are shown as 0/6 on the picker, so the default here is to include them.
    params.set('available_only', String(query.available_only ?? false))
    return request<SlotOut[]>(`/slots?${params.toString()}`)
  },

  createBooking(body: BookingCreate, idempotencyKey: string): Promise<BookingOut> {
    return request<BookingOut>('/bookings', {
      method: 'POST',
      body: JSON.stringify(body),
      idempotencyKey,
    })
  },

  /** The contact details are required: the reference code alone does not open a booking. */
  getBooking(code: string, contactInfo: string): Promise<BookingOut> {
    const params = new URLSearchParams({ contact_info: contactInfo })
    return request<BookingOut>(`/bookings/${encodeURIComponent(code)}?${params.toString()}`)
  },

  cancelBooking(code: string, contactInfo: string): Promise<BookingOut> {
    const body: BookingCancel = { contact_info: contactInfo }
    return request<BookingOut>(`/bookings/${encodeURIComponent(code)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  /** month is YYYY-MM. */
  monthEvents(month: string): Promise<ShrineEventOut[]> {
    return request<ShrineEventOut[]>(`/shrine/events?month=${month}`)
  },

  heritage(): Promise<HeritageOut[]> {
    return request<HeritageOut[]>('/shrine/heritage')
  },

  chat(question: string, history: ChatTurn[] = []): Promise<ChatResponse> {
    const body: ChatRequest = { question, history }
    return request<ChatResponse>('/chat', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
}
