import { render, screen } from '@testing-library/react'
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

afterEach(() => vi.restoreAllMocks())

describe('AssistantDrawer response states', () => {
  it('grounded: shows the answer and de-duplicated source pills', async () => {
    vi.spyOn(api, 'chat').mockResolvedValue(
      chatBody({
        answer: 'Visitors can see the shrine in fifteen-minute windows [1].',
        mode: 'generated',
        model_used: 'gemini-3.5-flash-lite',
        citations: [
          { source_doc: 'Visiting Etiquette at Selva Vinayagar Shrine', section_title: 'Darshan Windows' },
          { source_doc: 'Visiting Etiquette at Selva Vinayagar Shrine', section_title: 'Darshan Windows' },
          { source_doc: 'Founder', section_title: null },
        ],
      }),
    )
    await ask('How many people fit in one darshan window?')
    expect(await screen.findByText(/fifteen-minute windows/)).toBeInTheDocument()
    const sources = screen.getByLabelText('Sources')
    expect(sources.children).toHaveLength(2)
    expect(sources).toHaveTextContent('Visiting Etiquette at Selva Vinayagar Shrine · Darshan Windows')
  })

  it('refused: shows the boundary message and no source pills', async () => {
    vi.spyOn(api, 'chat').mockResolvedValue(
      chatBody({ answer: "I can't find that in the shrine's documents, so I won't guess.", mode: 'refused' }),
    )
    await ask('What is the stock price of Apple today?')
    expect(await screen.findByText('Outside the shrine’s documents')).toBeInTheDocument()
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
    await ask('When is Sankashti Chaturthi observed?')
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
