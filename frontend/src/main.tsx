import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'

/**
 * A one-shot ring on every enabled button when it is clicked. One delegated listener
 * covers the whole app, including buttons inside the drawers. The class is removed
 * once the animation ends, and restarted on a repeat click.
 */
document.addEventListener(
  'click',
  (event) => {
    if (!(event.target instanceof Element)) return
    const button = event.target.closest('button')
    if (!button || button.disabled) return
    button.classList.remove('is-pulsing')
    void button.offsetWidth // force a reflow so the animation restarts
    button.classList.add('is-pulsing')
    button.addEventListener('animationend', () => button.classList.remove('is-pulsing'), { once: true })
  },
  true,
)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
