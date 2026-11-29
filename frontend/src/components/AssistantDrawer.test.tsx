import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../api/client'
import { chatBody } from '../test/fixtures'
import { AssistantDrawer } from './AssistantDrawer'

async function ask(question: string) {
  const user = userEvent.setup()
  render(<AssistantDrawer open onClose={() => {}} />)
  await user.type(screen.getByLabelText('Your question'), question)
  await user.click(screen.getByRole('button', { name: 'Ask' }))
}

const REFUSAL_TEXT =
  "I'm only able to help with questions about Selva Vinayagar Shrine, Lord Ganesha, darshan timings, and festival observances. For anything else, feel free to check with the shrine volunteers when you visit."

afterEach(() => vi.restoreAllMocks())

describe('AssistantDrawer response states', () => {
  it('grounded: shows the answer with no source pills and no reference numbers', async () => {
    vi.spyOn(api, 'chat').mockResolvedValue(
      chatBody({
        answer: 'Visitors can see the shrine in fifteen-minute windows [1].',
        mode: 'generated',
        model_used: 'gemini-3.5-flash-lite',
        citations: [
          { source_doc: 'Visiting Etiquette at Selva Vinayagar Shrine', section_title: 'Darshan Windows' },
          { source_doc: 'Founder', section_title: null },
        ],
      }),
    )
    await ask('How many people fit in one darshan window?')
    const answer = await screen.findByText(/fifteen-minute windows/)
    expect(answer).toHaveTextContent(/^Visitors can see the shrine in fifteen-minute windows\.$/)
    expect(screen.queryByLabelText('Sources')).not.toBeInTheDocument()
    expect(screen.queryByText('Visiting Etiquette at Selva Vinayagar Shrine')).not.toBeInTheDocument()
  })

  it('refused: shows the boundary message and no source pills', async () => {
    vi.spyOn(api, 'chat').mockResolvedValue(
      chatBody({ answer: REFUSAL_TEXT, mode: 'refused' }),
    )
    await ask('What is the stock price of Apple today?')
    expect(await screen.findByText(REFUSAL_TEXT)).toBeInTheDocument()
    expect(screen.queryByText(/outside the shrine/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Sources')).not.toBeInTheDocument()
  })

  it('degraded: shows raw passages with their sources and no distance', async () => {
    vi.spyOn(api, 'chat').mockResolvedValue(
      chatBody({
        answer: 'The answer service is busy right now.',
        mode: 'degraded',
        citations: [{ source_doc: 'Visiting Etiquette at Selva Vinayagar Shrine', section_title: 'Footwear and Dress' }],
        passages: [
          {
            source_doc: 'Visiting Etiquette at Selva Vinayagar Shrine',
            section_title: 'Footwear and Dress',
            content: 'Remove footwear before stepping onto the platform.',
            distance: 0.2319,
          },
        ],
      }),
    )
    await ask('What should I remove before entering?')
    expect(await screen.findByText('Remove footwear before stepping onto the platform.')).toBeInTheDocument()
    expect(screen.getByText('The answer service is busy right now.')).toBeInTheDocument()
    expect(screen.queryByText(/0\.23/)).not.toBeInTheDocument()
  })

  it('rate limited: tells the visitor how long to wait', async () => {
    vi.spyOn(api, 'chat').mockRejectedValue(new ApiError('rate_limited', 'Too many', 429, { retryAfter: 42 }))
    await ask('When is Sankatahara Chaturthi observed?')
    expect(await screen.findByRole('alert')).toHaveTextContent('try again in 42 seconds')
  })

  it('offline: says no passages are available', async () => {
    vi.spyOn(api, 'chat').mockRejectedValue(new ApiError('network', 'unreachable'))
    await ask('What does the elephant head symbolise?')
    expect(await screen.findByRole('alert')).toHaveTextContent('no passages are available')
  })

  it('rejects questions shorter than three characters without calling the API', async () => {
    const spy = vi.spyOn(api, 'chat')
    await ask('hi')
    expect(await screen.findByText(/at least 3 characters/)).toBeInTheDocument()
    expect(spy).not.toHaveBeenCalled()
  })

  it('offers starter questions before the first turn', () => {
    render(<AssistantDrawer open onClose={() => {}} />)
    expect(screen.getByRole('button', { name: 'Who are Ganesha\u2019s parents?' })).toBeInTheDocument()
  })
})

describe('AssistantDrawer conversation memory', () => {
  async function send(user: ReturnType<typeof userEvent.setup>, text: string) {
    await user.type(screen.getByLabelText('Your question'), text)
    await user.click(screen.getByRole('button', { name: 'Ask' }))
  }

  it('sends only grounded earlier exchanges as history', async () => {
    const user = userEvent.setup()
    const spy = vi
      .spyOn(api, 'chat')
      .mockResolvedValueOnce(chatBody({ answer: 'Shiva and Parvati are his parents.', mode: 'generated' }))
      .mockResolvedValueOnce(chatBody({ answer: REFUSAL_TEXT, mode: 'refused' }))
      .mockResolvedValueOnce(chatBody({ answer: 'They are Shiva and Parvati, in more detail.', mode: 'generated' }))
    render(<AssistantDrawer open onClose={() => {}} />)

    await send(user, "Who are Ganesha's parents?")
    await screen.findByText('Shiva and Parvati are his parents.')
    await send(user, 'What is the stock price of Apple?')
    await screen.findByText(REFUSAL_TEXT)
    await send(user, 'elaborate on that')
    await screen.findByText('They are Shiva and Parvati, in more detail.')

    expect(spy.mock.calls[0][1]).toEqual([])
    expect(spy.mock.calls[2][0]).toBe('elaborate on that')
    expect(spy.mock.calls[2][1]).toEqual([
      { role: 'user', content: "Who are Ganesha's parents?" },
      { role: 'assistant', content: 'Shiva and Parvati are his parents.' },
    ])
  })

  it('Clear resets the conversation, so the next question carries no history', async () => {
    const user = userEvent.setup()
    const spy = vi
      .spyOn(api, 'chat')
      .mockResolvedValueOnce(chatBody({ answer: 'First answer.', mode: 'generated' }))
      .mockResolvedValueOnce(chatBody({ answer: 'Fresh answer.', mode: 'generated' }))
    render(<AssistantDrawer open onClose={() => {}} />)

    await send(user, 'Who are Ganesha’s parents?')
    await screen.findByText('First answer.')
    await user.click(screen.getByRole('button', { name: 'Clear conversation' }))
    expect(screen.queryByText('First answer.')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Who are Ganesha’s parents?' })).toBeInTheDocument()

    await send(user, 'What is Sankatahara?')
    await screen.findByText('Fresh answer.')
    expect(spy.mock.calls[1][1]).toEqual([])
  })

  it('discards a response that arrives after Clear', async () => {
    const user = userEvent.setup()
    let resolve!: (value: ReturnType<typeof chatBody>) => void
    vi.spyOn(api, 'chat').mockImplementationOnce(
      () => new Promise((r) => (resolve = r)),
    )
    render(<AssistantDrawer open onClose={() => {}} />)

    await send(user, 'Who are Ganesha’s parents?')
    await user.click(screen.getByRole('button', { name: 'Clear conversation' }))
    resolve(chatBody({ answer: 'Stale answer from the old conversation.', mode: 'generated' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Who are Ganesha’s parents?' })).toBeInTheDocument())
    expect(screen.queryByText('Stale answer from the old conversation.')).not.toBeInTheDocument()
  })
})
