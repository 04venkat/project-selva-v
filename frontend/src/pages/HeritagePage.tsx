import { useEffect, useState } from 'react'
import { api, ApiError } from '../api/client'
import type { HeritageOut } from '../api/types'
import { PlaceholderBadge, Prose } from '../components/Prose'
import { ETIQUETTE, FOUNDER_PLACEHOLDER_NOTE } from '../content/shrine'

export function HeritagePage() {
  const [entries, setEntries] = useState<HeritageOut[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .heritage()
      .then(setEntries)
      .catch((err: unknown) => setError(err instanceof ApiError ? err.message : 'Heritage could not be loaded.'))
  }, [])

  const founder = entries?.find((e) => e.section_key === 'founder-word')
  const timeline = (entries ?? []).filter((e) => e.section_key !== 'founder-word')

  return (
    <div className="space-y-24">
      <header className="animate-mask-wipe max-w-2xl space-y-4">
        <p className="text-xs uppercase tracking-[0.16em] text-ink-2">Heritage</p>
        <h1 className="font-display text-5xl leading-tight">The shrine, its founder, and its devotees</h1>
      </header>

      {error ? (
        <p role="alert" className="rounded-md border border-kumkum/40 p-4 text-sm text-kumkum">
          {error}
        </p>
      ) : null}
      {entries === null && !error ? <p className="text-ink-2">Loading&hellip;</p> : null}

      {founder ? (
        <section aria-labelledby="founder-word" className="animate-mask-wipe mx-auto max-w-2xl space-y-6 border-t border-brass pt-12">
          <div>
            <h2 id="founder-word" className="text-xs uppercase tracking-[0.16em] text-ink-2">
              {founder.title}
            </h2>
            {founder.subtitle ? <p className="mt-2 font-display text-3xl">{founder.subtitle}</p> : null}
          </div>
          <Prose markdown={founder.body_markdown} className="[&_blockquote]:text-3xl" />
          {founder.body_markdown.includes('PLACEHOLDER') ? (
            <p className="flex items-center gap-3 text-sm text-ink-2">
              <PlaceholderBadge /> {FOUNDER_PLACEHOLDER_NOTE}
            </p>
          ) : null}
        </section>
      ) : null}

      {timeline.length > 0 ? (
        <section aria-labelledby="origin-timeline" className="animate-mask-wipe mx-auto max-w-2xl">
          <h2 id="origin-timeline" className="font-display text-4xl">
            Origin and purpose
          </h2>
          <ol className="mt-10 space-y-12 border-l border-brass pl-8">
            {timeline.map((entry) => (
              <li key={entry.section_key} className="relative">
                <span aria-hidden="true" className="absolute -left-[37px] top-2 size-2.5 rounded-full bg-kumkum" />
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="font-display text-2xl">{entry.title}</h3>
                  {entry.body_markdown.includes('PLACEHOLDER') ? <PlaceholderBadge /> : null}
                </div>
                {entry.subtitle ? <p className="mt-1 text-sm text-ink-2">{entry.subtitle}</p> : null}
                <Prose markdown={entry.body_markdown.replace(/^> PLACEHOLDER[^\n]*\n?/, '')} className="mt-4 text-ink" />
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <section aria-labelledby="etiquette" className="animate-mask-wipe mx-auto max-w-2xl">
        <h2 id="etiquette" className="font-display text-4xl">
          Visiting etiquette
        </h2>
        <p className="mt-3 text-ink-2">
          These courtesies keep the shrine calm and welcoming for every visitor.
        </p>
        <dl className="mt-10 divide-y divide-brass border-y border-brass">
          {ETIQUETTE.map((section) => (
            <div key={section.title} className="grid gap-2 py-6 md:grid-cols-[12rem_1fr] md:gap-8">
              <dt className="font-medium">{section.title}</dt>
              <dd className="space-y-3 leading-relaxed text-ink-2">
                {section.body.map((p) => (
                  <p key={p}>{p}</p>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  )
}
