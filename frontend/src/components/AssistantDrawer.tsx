import { useRef, useState, type FormEvent } from 'react'
import { api, ApiError } from '../api/client'
import type { ChatResponse, Citation, Passage } from '../api/types'
import { buildHistory, type Turn } from '../lib/conversation'
import { Drawer } from './Drawer'

const MIN_QUESTION = 3
const MAX_QUESTION = 500

const STARTERS = [
  'Who are Ganesha\u2019s parents?',
  'When is the next full moon?',
  'What is Sankashti Chaturthi?',
  'Which prayers are chanted to Ganesha?',
]

/** Pills are de-duplicated by source and section. Inline [n] markers do not index this list. */
function uniqueCitations(citations: Citation[]): Citation[] {
  const seen = new Set<string>()
  return citations.filter((c) => {
    const key = `${c.source_doc}\u0000${c.section_title ?? ''}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function SourcePill({ citation }: { citation: Citation }) {
  return (
    <span className="inline-flex max-w-full items-center rounded-full border border-brass bg-parchment px-3 py-1 text-xs text-ink-2">
      <span className="truncate">
        {citation.source_doc}
        {citation.section_title ? <span className="text-ink-2/80"> · {citation.section_title}</span> : null}
      </span>
    </span>
  )
}

function PassageCard({ passage }: { passage: Passage }) {
  return (
    <li className="rounded-md border border-brass bg-parchment p-4">
      <SourcePill citation={passage} />
      <p className="mt-3 whitespace-pre-line text-sm leading-relaxed text-ink">{passage.content}</p>
    </li>
  )
}

function AssistantAnswer({ response }: { response: ChatResponse }) {
  if (response.mode === 'refused') {
    return (
      <div className="rounded-md border border-dashed border-brass p-4">
        <p className="text-xs uppercase tracking-[0.14em] text-ink-2">Outside the shrine&rsquo;s documents</p>
        <p className="mt-2 leading-relaxed">{response.answer}</p>
      </div>
    )
  }

  if (response.mode === 'degraded') {
    return (
      <div className="space-y-3">
        <p className="rounded-md bg-parchment p-3 text-sm text-ink-2">{response.answer}</p>
        {response.passages && response.passages.length > 0 ? (
          <ul className="space-y-3">
            {response.passages.map((p, i) => (
              <PassageCard key={`${p.source_doc}-${i}`} passage={p} />
            ))}
          </ul>
        ) : null}
      </div>
    )
  }

  // generated | cached: a grounded answer with source pills beneath it.
  const sources = uniqueCitations(response.citations)
  return (
    <div className="space-y-3">
      <p className="whitespace-pre-line leading-relaxed">{response.answer}</p>
      {sources.length > 0 ? (
        <div className="flex flex-wrap gap-2" aria-label="Sources">
          {sources.map((c) => (
            <SourcePill key={`${c.source_doc}-${c.section_title ?? ''}`} citation={c} />
          ))}
        </div>
      ) : null}
    </div>
  )
}

function errorMessage(error: ApiError): string {
  switch (error.kind) {
    case 'rate_limited':
      return `Too many questions for now. Please try again in ${error.retryAfter ?? 60} seconds.`
    case 'unavailable':
      return 'The assistant cannot answer right now. Please try again in a moment.'
    case 'network':
      return 'The shrine service cannot be reached, so no passages are available. Check your connection and try again.'
    default:
      return error.message
  }
}

interface AssistantDrawerProps {
  open: boolean
  onClose: () => void
}

/**
 * The conversation lives in this component, which stays mounted between opening and
 * closing the drawer. So history survives a close and reopen, and only "Clear" resets it.
 */
export function AssistantDrawer({ open, onClose }: AssistantDrawerProps) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(false)
  const [nextId, setNextId] = useState(1)
  const [validation, setValidation] = useState<string | null>(null)
  // Bumped by Clear. A response that arrives for an older conversation is discarded.
  const conversation = useRef(0)
  // A ref, not state, so two clicks in the same tick cannot both send a request.
  const inFlight = useRef(false)

  async function ask(raw: string) {
    if (inFlight.current) return
    const question = raw.trim()
    if (question.length < MIN_QUESTION) {
      setValidation(`Please ask a question of at least ${MIN_QUESTION} characters.`)
      return
    }
    if (question.length > MAX_QUESTION) {
      setValidation(`Please keep questions under ${MAX_QUESTION} characters.`)
      return
    }
    setValidation(null)
    setDraft('')
    const history = buildHistory(turns)
    const forConversation = conversation.current
    const userId = nextId
    setNextId(nextId + 2)
    setTurns((t) => [...t, { id: userId, role: 'user', text: question }])
    inFlight.current = true
    setPending(true)
    try {
      const response = await api.chat(question, history)
      if (forConversation !== conversation.current) return
      setTurns((t) => [...t, { id: userId + 1, role: 'assistant', response }])
    } catch (err) {
      if (forConversation !== conversation.current) return
      const error = err instanceof ApiError ? err : new ApiError('other', 'Something went wrong.')
      setTurns((t) => [...t, { id: userId + 1, role: 'error', error }])
    } finally {
      if (forConversation === conversation.current) {
        inFlight.current = false
        setPending(false)
      }
    }
  }

  function clearConversation() {
    conversation.current += 1
    inFlight.current = false
    setTurns([])
    setDraft('')
    setValidation(null)
    setPending(false)
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    void ask(draft)
  }

  return (
    <Drawer open={open} onClose={onClose} title="Ask the shrine" panelClassName="max-w-lg">
      <div className="flex h-full flex-col">
        {turns.length > 0 ? (
          <div className="flex justify-end border-b border-brass px-6 py-2">
            <button
              type="button"
              onClick={clearConversation}
              className="min-h-11 text-sm text-kumkum underline-offset-4 hover:underline"
            >
              Clear conversation
            </button>
          </div>
        ) : null}

        <div className="flex-1 space-y-6 p-6" aria-live="polite">
          {turns.length === 0 ? (
            <div className="space-y-4">
              <p className="text-ink-2">
                Answers come only from the shrine&rsquo;s own documents, which cover Hindu tradition, Ganesha, and the shrine. Each answer shows where it came from.
              </p>
              <ul className="space-y-2">
                {STARTERS.map((q) => (
                  <li key={q}>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => void ask(q)}
                      className="min-h-11 w-full rounded-md border border-brass px-4 py-2 text-left text-sm hover:bg-parchment disabled:opacity-60"
                    >
                      {q}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {turns.map((turn) => {
            if (turn.role === 'user') {
              return (
                <div key={turn.id} className="ml-auto max-w-[85%] rounded-md bg-parchment px-4 py-3 text-sm">
                  {turn.text}
                </div>
              )
            }
            if (turn.role === 'assistant') {
              return (
                <div key={turn.id} className="animate-blur-in">
                  <AssistantAnswer response={turn.response} />
                </div>
              )
            }
            return (
              <p key={turn.id} role="alert" className="rounded-md border border-kumkum/40 p-3 text-sm text-kumkum">
                {errorMessage(turn.error)}
              </p>
            )
          })}

          {pending ? <p className="text-sm text-ink-2">Searching the documents&hellip;</p> : null}
        </div>

        <form onSubmit={onSubmit} className="border-t border-brass p-4">
          <label htmlFor="assistant-question" className="sr-only">
            Your question
          </label>
          <textarea
            id="assistant-question"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={MAX_QUESTION}
            rows={2}
            placeholder="Ask a follow-up, or ask about Ganesha, the festivals or the shrine"
            className="w-full resize-none rounded-md border border-brass bg-canvas p-3 text-sm focus:border-kumkum focus:outline-none"
            aria-invalid={validation ? true : undefined}
            aria-describedby={validation ? 'assistant-validation' : undefined}
          />
          {validation ? (
            <p id="assistant-validation" className="mt-1 text-xs text-kumkum">
              {validation}
            </p>
          ) : null}
          <div className="mt-2 flex items-center justify-between">
            <span className="text-xs text-ink-2">
              {draft.length}/{MAX_QUESTION}
            </span>
            <button
              type="submit"
              disabled={pending}
              className="min-h-11 rounded-md bg-kumkum px-5 text-sm font-semibold text-canvas disabled:opacity-60"
            >
              Ask
            </button>
          </div>
        </form>
      </div>
    </Drawer>
  )
}
