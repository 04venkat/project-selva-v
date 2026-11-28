/**
 * Renders the small Markdown subset the backend stores: paragraphs and `>` quotes.
 * Anything else is shown as plain paragraph text. No HTML is ever injected.
 */
export function Prose({ markdown, className = '' }: { markdown: string; className?: string }) {
  const blocks = markdown
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean)

  return (
    <div className={`space-y-4 leading-relaxed ${className}`}>
      {blocks.map((block, i) => {
        if (block.split('\n').every((line) => line.startsWith('>'))) {
          const text = block.split('\n').map((l) => l.replace(/^>\s?/, '')).join(' ')
          return (
            <blockquote key={i} className="font-display text-2xl italic leading-snug">
              {text}
            </blockquote>
          )
        }
        return <p key={i}>{block}</p>
      })}
    </div>
  )
}

/** Marks text the committee has not yet written. Visible on purpose. */
export function PlaceholderBadge() {
  return (
    <span className="inline-flex items-center rounded-full border border-kumkum/50 px-2 py-0.5 text-[11px] uppercase tracking-[0.12em] text-kumkum">
      Placeholder
    </span>
  )
}
