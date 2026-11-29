import { useState } from 'react'
import { NavLink, Outlet } from 'react-router'
import { AssistantDrawer } from './AssistantDrawer'

const NAV = [
  { to: '/', label: 'Home' },
  { to: '/heritage', label: 'Heritage' },
  { to: '/calendar', label: 'Sacred calendar' },
  { to: '/darshan', label: 'Manage booking' },
]

/** Four top-level links (Hick's law). The assistant is a button, not a fifth link. */
export function Layout() {
  const [assistantOpen, setAssistantOpen] = useState(false)

  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-canvas focus:px-3 focus:py-2">
        Skip to content
      </a>
      <header className="border-b border-brass">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-8 gap-y-3 px-6 py-5">
          <NavLink to="/" className="font-display text-2xl tracking-tight">
            Selva Vinayagar Shrine
          </NavLink>
          <nav aria-label="Primary" className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            {NAV.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  `inline-flex min-h-11 items-center border-b-2 transition-colors ${
                    isActive ? 'border-kumkum text-ink' : 'border-transparent text-ink-2 hover:text-ink'
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
          <button
            type="button"
            onClick={() => setAssistantOpen(true)}
            className="min-h-11 rounded-md border border-kumkum px-4 text-sm text-kumkum hover:bg-kumkum hover:text-canvas"
          >
            Ask the shrine
          </button>
        </div>
      </header>

      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-6 py-16">
        <Outlet />
      </main>

      <footer className="border-t border-brass">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-6 py-8 text-sm text-ink-2 md:flex-row md:justify-between">
          <div>
            <p className="font-display text-lg text-ink">Selva Vinayagar Shrine</p>
            <p>Established 8 February 1992</p>
          </div>
          <address className="not-italic leading-relaxed">
            Vada Agaram Street, 146 Nelson Manickam Road
            <br />
            Chennai 600027
          </address>
        </div>
      </footer>

      <AssistantDrawer open={assistantOpen} onClose={() => setAssistantOpen(false)} />
    </div>
  )
}
