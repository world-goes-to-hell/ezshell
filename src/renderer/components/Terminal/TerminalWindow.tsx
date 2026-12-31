import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { Terminal } from 'xterm'
import { FitAddon } from 'xterm-addon-fit'
import { applySshWidths } from '../../lib/terminalWidth'
import { SerializeAddon } from 'xterm-addon-serialize'
import { useThemeStore } from '../../stores/themeStore'
import { readTerminalScrollback } from '../../lib/terminalScrollback'
import { RiTerminalBoxFill, RiMergeCellsHorizontal } from 'react-icons/ri'
import { enableCopyOnSelect, handleSshClipboardKey } from '../../lib/terminalClipboard'
import { createRightClickFilter } from '../../lib/rightClickReports'
import { SNAPSHOT_SCROLLBACK_ROWS } from '../../lib/terminalSnapshots'
import { PopoutTitleBar } from '../TitleBar/PopoutTitleBar'
import { usePopoutTheme } from '../../hooks/usePopoutTheme'
import { usePopoutHostLabel } from '../../hooks/usePopoutHostLabel'
import { linkConnected, linkDisconnected, linkReconnecting, reconnectFailureText } from '../../lib/connectionLost'
import type { ConnectionLink } from '../../lib/connectionLost'
import { ConnectionLostOverlay } from './ConnectionLostOverlay'
import { attachLogHighlight } from './terminalLogHighlight'
import { attachTerminalWebLinks } from './terminalWebLinks'
import { TerminalContextMenu } from './TerminalContextMenu'
import { terminalClipboardItems } from './terminalMenuCommon'
import 'xterm/css/xterm.css'

interface TerminalWindowProps {
  sessionId: string
  title: string
}

// Same defaults as the main window's terminal store
const DEFAULT_FONT_SIZE = 14
const DEFAULT_FONT_FAMILY = 'JetBrains Mono'

/** Terminal font the user picked in settings (the popout has no terminal store of its own) */
async function loadTerminalFont(): Promise<{ fontSize: number; fontFamily: string }> {
  try {
    const settings = await window.electronAPI.loadSettings()
    return {
      fontSize: settings?.terminalFontSize || DEFAULT_FONT_SIZE,
      fontFamily: settings?.terminalFontFamily || DEFAULT_FONT_FAMILY
    }
  } catch {
    return { fontSize: DEFAULT_FONT_SIZE, fontFamily: DEFAULT_FONT_FAMILY }
  }
}

export function TerminalWindow({ sessionId, title }: TerminalWindowProps) {
  usePopoutTheme()
  const hostLabel = usePopoutHostLabel(sessionId)
  const terminalRef = useRef<HTMLDivElement>(null)
  const terminalInstance = useRef<Terminal | null>(null)
  const fitAddon = useRef<FitAddon | null>(null)
  const serializeAddon = useRef<SerializeAddon | null>(null)
  const isInitialized = useRef(false)
  // This window has no terminal store; it follows the connection events for its own session
  const [link, setLink] = useState<ConnectionLink>(linkConnected)
  const [clipboardMenu, setClipboardMenu] = useState<{ terminal: Terminal; x: number; y: number } | null>(null)

  useEffect(() => {
    const api = window.electronAPI
    const isMine = (id: string) => id === sessionId
    const removers = [
      api.onSshClosed?.((data: { sessionId: string }) => {
        if (isMine(data.sessionId)) setLink(previous => linkDisconnected(previous))
      }),
      api.onSshReconnecting?.((data) => {
        if (isMine(data.sessionId)) setLink(linkReconnecting(data.attempt, data.maxAttempts))
      }),
      api.onSshReconnected?.((data) => {
        if (isMine(data.sessionId)) setLink(linkConnected())
      }),
      api.onSshReconnectFailed?.((data) => {
        if (isMine(data.sessionId)) setLink(previous => linkDisconnected(previous, reconnectFailureText(data.message)))
      })
    ]
    return () => removers.forEach(remove => { if (typeof remove === 'function') remove() })
  }, [sessionId])

  // Connected again: the new shell opened at 80x24, so tell it the real size
  const wasConnected = useRef(true)
  useEffect(() => {
    if (!link.connected) setClipboardMenu(null)
    else if (!wasConnected.current && fitAddon.current) {
      try {
        fitAddon.current.fit()
        const dims = fitAddon.current.proposeDimensions()
        if (dims) window.electronAPI.sshResize(sessionId, dims.cols, dims.rows)
      } catch {
        // The next resize sends it
      }
    }
    wasConnected.current = link.connected
  }, [link.connected, sessionId])

  // 종료 on a dropped connection: end what is left of it and close this window
  const closeSession = () => {
    window.electronAPI.sshDisconnect(sessionId)
    window.electronAPI.closeWindow()
  }

  useEffect(() => {
    if (!terminalRef.current || terminalInstance.current) return

    let term: Terminal | null = null
    let disableCopyOnSelect: (() => void) | null = null
    let logHighlight: { dispose: () => void } | null = null
    let resizeObserver: ResizeObserver | null = null
    let disposed = false
    const pendingData: string[] = []

    const handleSshData = (data: string) => {
      if (term && isInitialized.current) {
        term.write(data)
      } else {
        pendingData.push(data)
      }
    }

    // Set up IPC listener for SSH data directly in this window
    const unsubscribe = window.electronAPI.onSshData((eventData: { sessionId: string; data: string }) => {
      if (eventData.sessionId === sessionId) {
        handleSshData(eventData.data)
      }
    })

    const handleThemeChange = () => {
      if (term && !disposed) term.options = useThemeStore.getState().getTerminalOptions()
    }

    const initTerminal = async () => {
      // Screen of the tab this window came from, and the user's terminal font
      const [snapshot, font] = await Promise.all([
        window.electronAPI.takeTerminalSnapshot?.(sessionId).catch(() => null) ?? Promise.resolve(null),
        loadTerminalFont()
      ])
      if (disposed || !terminalRef.current) return

      term = new Terminal({
        ...useThemeStore.getState().getTerminalOptions(),
        fontSize: font.fontSize,
        fontFamily: `"${font.fontFamily}", Consolas, "D2Coding", monospace`,
        cursorBlink: true,
        cursorStyle: 'bar',
        // xterm's default 'outline' draws a box around the cursor cell in unfocused panes,
        // which looks like a double bar ('||') next to the prompt in split layouts
        cursorInactiveStyle: 'bar',
        scrollback: readTerminalScrollback(),
        allowProposedApi: true
      })

      applySshWidths(term)
      fitAddon.current = new FitAddon()
      term.loadAddon(fitAddon.current)
      serializeAddon.current = new SerializeAddon()
      term.loadAddon(serializeAddon.current)

      term.open(terminalRef.current)
      const opened = term
      opened.attachCustomKeyEventHandler(event => !handleSshClipboardKey(opened, event))
      attachTerminalWebLinks(term)
      disableCopyOnSelect = enableCopyOnSelect(term)
      logHighlight = attachLogHighlight(term)
      terminalInstance.current = term
      isInitialized.current = true

      // Earlier screen first, then output that arrived while the window was opening.
      // Size the terminal first so full-screen programs (vim, top) are not restored into 80x24.
      if (snapshot) {
        try {
          fitAddon.current.fit()
        } catch {
          // Restore at the default size
        }
        term.write(snapshot)
      }
      if (pendingData.length > 0) {
        pendingData.forEach(data => term!.write(data))
        pendingData.length = 0
      }

      setTimeout(() => {
        if (fitAddon.current && !disposed) {
          try {
            fitAddon.current.fit()
          } catch (e) {
            // Ignore
          }
        }
      }, 50)

      const withoutRightClick = createRightClickFilter()
      term.onData((raw) => {
        const data = withoutRightClick(raw)
        if (data) window.electronAPI.sshSend(sessionId, data)
      })

      resizeObserver = new ResizeObserver(() => {
        if (fitAddon.current && isInitialized.current && !disposed) {
          try {
            fitAddon.current.fit()
            const dims = fitAddon.current.proposeDimensions()
            if (dims) {
              window.electronAPI.sshResize(sessionId, dims.cols, dims.rows)
            }
          } catch (e) {
            // Ignore resize errors
          }
        }
      })

      resizeObserver.observe(terminalRef.current)
      term.focus()
      window.addEventListener('theme-changed', handleThemeChange)
    }

    const initTimeout = setTimeout(() => { void initTerminal() }, 50)

    return () => {
      disposed = true
      clearTimeout(initTimeout)
      isInitialized.current = false
      unsubscribe()
      resizeObserver?.disconnect()
      window.removeEventListener('theme-changed', handleThemeChange)
      disableCopyOnSelect?.()
      logHighlight?.dispose()
      term?.dispose()
      terminalInstance.current = null
      serializeAddon.current = null
    }
  }, [sessionId])

  const openClipboardMenu = (event: MouseEvent<HTMLDivElement>) => {
    const terminal = terminalInstance.current
    if (!terminal || !link.connected) return
    event.preventDefault()
    const keyboard = event.clientX === 0 && event.clientY === 0
    const bounds = keyboard ? event.currentTarget.getBoundingClientRect() : null
    setClipboardMenu({ terminal, x: bounds?.left ?? event.clientX, y: bounds?.top ?? event.clientY })
  }

  const closeClipboardMenu = () => {
    setClipboardMenu(null)
    window.setTimeout(() => {
      if (wasConnected.current) terminalInstance.current?.focus()
    }, 0)
  }

  // Output in the few ms between this serialize and the main process routing data back to the main
  // window is not carried over; this window closes right after.
  const handleMerge = async () => {
    let snapshot: string | undefined
    try {
      snapshot = serializeAddon.current?.serialize({ scrollback: SNAPSHOT_SCROLLBACK_ROWS }) || undefined
    } catch {
      // Merge without the screen
    }
    const info = await window.electronAPI.sshGetSessionInfo(sessionId).catch(() => null)
    window.electronAPI.mergeTerminalToMain(sessionId, title, info?.host ?? '', info?.username ?? '', snapshot)
  }

  return (
    <div className="terminal-window-container">
      <PopoutTitleBar
        icon={<RiTerminalBoxFill size={16} />}
        title={title}
        subtitle={hostLabel && hostLabel !== title ? hostLabel : undefined}
        actions={
          <button className="title-bar-btn popout-title-action" onClick={handleMerge} title="메인 창으로 병합" aria-label="메인 창으로 병합">
            <RiMergeCellsHorizontal size={16} />
          </button>
        }
      />
      <div className={`terminal-window-body${link.connected ? '' : ' is-disconnected'}`}>
        <div ref={terminalRef} className="terminal-window-content" onContextMenu={openClipboardMenu} />
        <ConnectionLostOverlay
          connected={link.connected}
          sessionId={sessionId}
          reconnect={link.reconnect}
          note={link.disconnectNote}
          onClose={closeSession}
          onReconnected={() => setLink(linkConnected())}
          onReconnectFailed={(note) => setLink(previous => linkDisconnected(previous, note))}
        />
      </div>
      {clipboardMenu && link.connected && <TerminalContextMenu key={`${clipboardMenu.x}:${clipboardMenu.y}`} position={clipboardMenu}
        top={terminalClipboardItems(clipboardMenu.terminal)} onClose={closeClipboardMenu} />}
    </div>
  )
}
