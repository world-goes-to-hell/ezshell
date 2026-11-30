import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './styles/globals.css'
import { installThemedTooltips } from './lib/themedTooltip'
import { installCaptionDoubleClick } from './lib/captionDoubleClick'
import { installSftpWindowReturn } from './lib/sftpDetach'
import { installPointerAppearance } from './lib/pointerAppearance'
import { installAgentWorkStyle } from './lib/agentWorkStyle'
import { installCursorBlink } from './lib/terminalCursorBlink'

// Suppress ResizeObserver loop warning (harmless)
const resizeObserverErr = window.onerror
window.onerror = (message, ...args) => {
  if (typeof message === 'string' && message.includes('ResizeObserver loop')) {
    return true
  }
  return resizeObserverErr ? resizeObserverErr(message, ...args) : false
}

// Bundled fonts load lazily on first use. Warm up the terminal fonts so the first
// Hangul output is not drawn with a fallback font and then swapped.
if (document.fonts?.load) {
  Promise.all([
    document.fonts.load('14px "JetBrains Mono"'),
    document.fonts.load('14px "D2Coding"', '가')
  ]).catch(() => { /* fall back to system fonts */ })
}

// Every window (main, popped-out terminal / SFTP / DB / file windows) goes through this entry
installThemedTooltips()
// The look of a working agent's pane (설정 > 테마 > 창 효과), before the first paint
installAgentWorkStyle()
installCaptionDoubleClick()
installSftpWindowReturn()
installPointerAppearance()
// The terminal cursor blinks by one timer, not by a CSS animation redrawn every frame
installCursorBlink()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
