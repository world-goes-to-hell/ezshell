import { useEffect, useState } from 'react'
import { RiExternalLinkLine, RiFileCopyLine, RiGlobalLine } from 'react-icons/ri'
import { copyToClipboard } from '../../lib/terminalClipboard'
import { toast } from '../../stores/toastStore'
import { TerminalContextMenu, MENU_SEPARATOR, type TerminalMenuAction } from './TerminalContextMenu'
import { TERMINAL_WEB_LINK_EVENT, type TerminalWebLink } from './terminalWebLinks'

type Destination = 'internal' | 'external'

export function webLinkItems(href: string, open: (destination: Destination) => void, options?: {
  labels: { internal: string; external: string; copy: string }
  copyOnly?: boolean
}): TerminalMenuAction[] {
  return [
    { label: options?.labels.internal ?? 'ezShell 브라우저에서 열기', icon: RiGlobalLine, disabled: options?.copyOnly, onSelect: () => open('internal') },
    { label: options?.labels.external ?? '브라우저에서 열기', icon: RiExternalLinkLine, disabled: options?.copyOnly, onSelect: () => open('external') },
    MENU_SEPARATOR,
    { label: options?.labels.copy ?? '주소 복사', icon: RiFileCopyLine, onSelect: () => void copyToClipboard(href) }
  ]
}

export async function openBrowserLink(href: string, destination: Destination): Promise<boolean> {
  try {
    const result = await window.electronAPI.browserReviewOpenLink(href, destination)
    if (result.success) return true
    toast.error('열지 못했습니다', result.error)
  } catch {
    toast.error('열지 못했습니다', '브라우저에서 링크를 열 수 없습니다.')
  }
  return false
}

/** Shared by the main window's terminals and the detached SSH window. */
export function TerminalWebLinkMenu() {
  const [link, setLink] = useState<TerminalWebLink | null>(null)
  useEffect(() => {
    const onLink = (event: Event) => setLink((event as CustomEvent<TerminalWebLink>).detail)
    window.addEventListener(TERMINAL_WEB_LINK_EVENT, onLink)
    return () => window.removeEventListener(TERMINAL_WEB_LINK_EVENT, onLink)
  }, [])
  if (!link) return null
  return (
    <TerminalContextMenu
      key={`${link.x}:${link.y}:${link.href}`}
      position={link}
      target={{
        name: link.href,
        hint: '웹 주소',
        items: webLinkItems(link.href, destination => void openBrowserLink(link.href, destination))
      }}
      top={[]}
      groups={[]}
      onClose={() => setLink(null)}
    />
  )
}
