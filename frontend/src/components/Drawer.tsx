import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { DRAWER_EXIT_MS, DrawerCloseContext } from './drawerContext'

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

interface DrawerProps {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
  /** Extra classes for the panel, e.g. a width. */
  panelClassName?: string
}

/**
 * Slide-over panel used for both booking and the assistant.
 *
 * While open it dims and blurs the page, makes the page inert (so focus and screen
 * readers cannot reach it), locks page scroll, traps Tab, closes on Escape, and
 * returns focus to whatever opened it.
 *
 * Closing plays the exit animation first. The panel is marked inert while it
 * leaves, so it cannot take focus, and `onClose` runs after the exit, so the parent
 * unmounts a panel that has already gone. Hitting Escape during the exit does nothing.
 */
export function Drawer({ open, onClose, title, children, panelClassName = '' }: DrawerProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const onCloseRef = useRef(onClose)
  const [closing, setClosing] = useState(false)
  const closingRef = useRef(false)

  /** Animate out, then tell the parent. Event-driven, so it does not set state in an effect. */
  function requestClose() {
    if (closingRef.current) return
    closingRef.current = true
    setClosing(true)
    setTimeout(() => {
      onCloseRef.current()
      // Reset here, after the exit, so a reopened drawer starts from the open state.
      closingRef.current = false
      setClosing(false)
    }, DRAWER_EXIT_MS)
  }
  const requestCloseRef = useRef<() => void>(requestClose)

  // Refs are written in an effect, never during render.
  useEffect(() => {
    onCloseRef.current = onClose
    requestCloseRef.current = requestClose
  })

  useEffect(() => {
    if (!open) return

    const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const root = document.getElementById('root')
    const previousOverflow = document.body.style.overflow
    root?.setAttribute('inert', '')
    document.body.style.overflow = 'hidden'

    const first = panelRef.current?.querySelector<HTMLElement>(FOCUSABLE) ?? panelRef.current
    first?.focus()

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        requestCloseRef.current()
        return
      }
      if (e.key !== 'Tab' || !panelRef.current) return
      const items = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
      if (items.length === 0) return
      const firstItem = items[0]
      const lastItem = items[items.length - 1]
      if (e.shiftKey && document.activeElement === firstItem) {
        e.preventDefault()
        lastItem.focus()
      } else if (!e.shiftKey && document.activeElement === lastItem) {
        e.preventDefault()
        firstItem.focus()
      }
    }

    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      root?.removeAttribute('inert')
      document.body.style.overflow = previousOverflow
      returnTo?.focus()
    }
  }, [open])

  if (!open) return null

  return createPortal(
    <DrawerCloseContext.Provider value={requestClose}>
    <div className="fixed inset-0 z-50">
      <div
        className={`absolute inset-0 bg-ink/35 backdrop-blur-sm ${closing ? 'animate-overlay-out' : 'animate-overlay-in'}`}
        onClick={requestClose}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        inert={closing || undefined}
        tabIndex={-1}
        className={`absolute inset-y-0 right-0 flex w-full flex-col bg-canvas shadow-2xl outline-none ${
          closing ? 'animate-drawer-out' : 'animate-drawer-in'
        } ${panelClassName || 'max-w-md'}`}
      >
        <div className="flex items-center justify-between border-b border-brass px-6 py-4">
          <h2 id={titleId} className="font-display text-2xl">
            {title}
          </h2>
          <button
            type="button"
            onClick={requestClose}
            className="min-h-11 min-w-11 rounded-full text-ink-2 hover:text-ink"
            aria-label="Close"
          >
            <span aria-hidden="true" className="text-2xl leading-none">&times;</span>
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
    </DrawerCloseContext.Provider>,
    document.body,
  )
}
