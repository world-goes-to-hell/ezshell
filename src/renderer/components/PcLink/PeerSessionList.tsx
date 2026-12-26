// A linked PC's open SSH tabs and saved sessions, drawn as this PC's session tree. They are that PC's:
// nothing here edits or moves them, a double click connects through it.
import { useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { RiArrowDownSFill, RiArrowRightSFill, RiTerminalBoxLine } from 'react-icons/ri'
import { useSSH } from '../../hooks/useSSH'
import { linkedTabConfig, type PcLinkPeer, type PcLinkRemoteList } from '../../lib/pcLink'
import { sessionSearchTerms, searchSessions, stepMatch } from '../../lib/sessionSearch'
import { matchName } from '../../lib/containerSearch'
import type { SessionTabGroup } from '../../lib/sessionTabs'
import type { Folder, Session } from '../../stores/sessionStore'
import { useTerminalStore } from '../../stores/terminalStore'
import { LocalSectionHeader } from '../Sidebar/LocalSectionHeader'
import { SessionSearchBox } from '../Sidebar/SessionSearchBox'
import { SessionTabBadge } from '../Sidebar/SessionTabBadge'

type PeerSession = PcLinkRemoteList['sessions'][number]
type PeerFolder = PcLinkRemoteList['folders'][number]
type PeerTab = PcLinkRemoteList['tabs'][number]

/** This PC's tabs that go through the peer, by `kind:id` of what they were opened from */
function useLinkedTabs(peerId: string): ReadonlyMap<string, SessionTabGroup> {
  const terminals = useTerminalStore(state => state.terminals)
  return useMemo(() => {
    const groups = new Map<string, SessionTabGroup>()
    ;[...terminals.values()].forEach((terminal, index) => {
      const link = terminal.connectConfig?.pcLink
      if (link?.peerId !== peerId) return
      const key = `${link.kind}:${link.id}`
      const group = groups.get(key) ?? { connected: [], disconnected: [] }
      const status = terminal.connected ? 'connected' : 'disconnected'
      const tab = { id: terminal.id, label: terminal.title || terminal.host, index: index + 1 }
      groups.set(key, { ...group, [status]: [...group[status], tab] })
    })
    return groups
  }, [terminals, peerId])
}

/** Enter connects or opens, the arrows move between the rows */
function handleTreeKeys(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]'))
  const index = rows.indexOf(event.target as HTMLElement)
  if (index < 0) return
  event.preventDefault()
  rows[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus()
}

/** `children`: the work list under the session list, as LocalTerminalList is under this PC's */
export function PeerSessionList({ peer, list, children }: { peer: PcLinkPeer; list: PcLinkRemoteList; children: ReactNode }) {
  const { connect } = useSSH()
  const linked = useLinkedTabs(peer.id)
  const [query, setQuery] = useState('')
  const [matchIndex, setMatchIndex] = useState(0)
  /** Folders the user opened or closed here; the rest are as that PC has them */
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({})
  const [isTabsOpen, setTabsOpen] = useState(true)

  const terms = useMemo(() => sessionSearchTerms(query), [query])
  const result = useMemo(() => searchSessions(
    list.sessions.map(session => ({ id: session.id, name: session.name, host: '', username: '', folderId: session.folderId ?? undefined }) as Session),
    list.folders.map(folder => ({ id: folder.id, name: folder.name, parentId: folder.parentId ?? undefined }) as Folder),
    terms
  ), [list, terms])
  const current = Math.min(matchIndex, Math.max(0, result.matchIds.length - 1))
  const currentId = result.matchIds[current]

  const connectSession = (session: PeerSession) => void connect(linkedTabConfig(peer, 'session', session))
  const connectTab = (tab: PeerTab) => { if (tab.connected) void connect(linkedTabConfig(peer, 'tab', tab)) }

  const row = (key: string, name: string, color: string | null, tabs: SessionTabGroup | undefined, open: () => void, extra: { id: string; isLost?: boolean; title: string; label: string }) => {
    const isActive = (tabs?.connected.length ?? 0) > 0
    const isLost = !isActive && (extra.isLost || (tabs?.disconnected.length ?? 0) > 0)
    const isMatch = result.matchIds.includes(extra.id)
    const parts = isMatch ? matchName(name, terms) : null
    return (
      <div key={key} role="treeitem" tabIndex={0} aria-selected={isActive} aria-label={extra.label} title={extra.title}
        data-peer-session={extra.id}
        className={['session-item', isActive && 'active', isLost && 'has-lost', color && 'has-own-color', isMatch && 'is-search-match', extra.id === currentId && 'is-search-current'].filter(Boolean).join(' ')}
        style={color ? { '--session-color': color } as CSSProperties : undefined}
        onDoubleClick={open}
        onKeyDown={event => { if (event.key === 'Enter' && !event.repeat && event.target === event.currentTarget) open() }}>
        <div className="session-item-icon"><span className="session-dot" aria-hidden="true" /></div>
        <span className="session-name">
          {parts ? parts.map((part, i) => (part.isMatch ? <mark key={i} className="sidebar-search-mark">{part.text}</mark> : <span key={i}>{part.text}</span>)) : name}
        </span>
        {tabs && (
          <div className="session-tab-badges" onFocus={event => event.stopPropagation()}>
            <SessionTabBadge status="connected" tabs={tabs.connected} />
            <SessionTabBadge status="disconnected" tabs={tabs.disconnected} />
          </div>
        )}
      </div>
    )
  }

  const sessionRow = (session: PeerSession) => row(session.id, session.name, session.color, linked.get(`session:${session.id}`),
    () => connectSession(session), { id: session.id, title: `${session.name} · 두 번 눌러 ${peer.name} 를 거쳐 접속`, label: `SSH 세션: ${session.name}` })

  const known = new Set(list.folders.map(folder => folder.id))
  const childFolders = (parentId: string | null) => list.folders.filter(folder => (folder.parentId && known.has(folder.parentId) ? folder.parentId : null) === parentId)
  const sessionsIn = (folderId: string | null) => list.sessions.filter(session => (session.folderId && known.has(session.folderId) ? session.folderId : null) === folderId)
  const countDeep = (folderId: string, seen = new Set<string>()): number => {
    if (seen.has(folderId)) return 0
    seen.add(folderId)
    return sessionsIn(folderId).length + childFolders(folderId).reduce((sum, child) => sum + countDeep(child.id, seen), 0)
  }

  // `seen` stops a list whose folders name each other as parents
  const renderFolder = (folder: PeerFolder, depth: number, inherited: string | null, seen: ReadonlySet<string>) => {
    if (seen.has(folder.id)) return null
    const color = folder.color ?? inherited
    const isOpen = toggled[folder.id] ?? (folder.expanded || result.openFolderIds.has(folder.id))
    const toggle = () => setToggled(open => ({ ...open, [folder.id]: !isOpen }))
    const count = isOpen ? 0 : countDeep(folder.id)
    return (
      <div key={folder.id} className={`session-folder ${depth === 0 ? 'is-top' : 'is-nested'} ${folder.color ? 'has-own-color' : ''}`}
        style={color ? { '--folder-color': color } as CSSProperties : undefined}>
        <div className="folder-header" role="treeitem" tabIndex={0} aria-expanded={isOpen} aria-label={`폴더: ${folder.name}`}
          onClick={toggle} onKeyDown={event => { if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) { event.preventDefault(); toggle() } }}>
          {isOpen ? <RiArrowDownSFill size={14} className="folder-chevron" /> : <RiArrowRightSFill size={14} className="folder-chevron" />}
          <span className="folder-name">{folder.name}</span>
          {count > 0 && <span className="folder-count" title={`세션 ${count}개`}>{count}</span>}
        </div>
        {isOpen && (
          <div className="folder-contents" role="group">
            {childFolders(folder.id).map(child => renderFolder(child, depth + 1, color, new Set([...seen, folder.id])))}
            {sessionsIn(folder.id).map(sessionRow)}
            {childFolders(folder.id).length === 0 && sessionsIn(folder.id).length === 0 && <div className="folder-empty-drop-zone">폴더가 비어 있습니다</div>}
          </div>
        )}
      </div>
    )
  }

  const step = (delta: number) => setMatchIndex(stepMatch(current, delta, result.matchIds.length))
  return (<>
    {list.sessions.length > 0 && (
      <SessionSearchBox
        query={query}
        onQueryChange={value => { setQuery(value); setMatchIndex(0) }}
        matchCount={terms.length > 0 ? result.matchIds.length : null}
        current={current}
        onStep={step}
        onConnectCurrent={() => { const session = list.sessions.find(item => item.id === currentId); if (session) connectSession(session) }}
      />
    )}
    <div className="sidebar-lists">
      <div className="session-list" role="tree" aria-label={`${peer.name} 의 SSH 세션 목록`} onKeyDown={handleTreeKeys}>
        {list.tabs.length > 0 && (
          <div className="peer-open-tabs">
            <LocalSectionHeader label={`켜 둔 탭 ${list.tabs.length}`} icon={RiTerminalBoxLine} expanded={isTabsOpen} onToggle={() => setTabsOpen(open => !open)} />
            {isTabsOpen && list.tabs.map(tab => row(tab.id, tab.name, tab.color, linked.get(`tab:${tab.id}`), () => connectTab(tab), {
              id: tab.id, isLost: !tab.connected, label: `켜 둔 탭: ${tab.name}`,
              title: tab.connected ? `${tab.name} · 두 번 눌러 이어 쓰기` : `${tab.name} · 연결이 끊긴 탭`
            }))}
          </div>
        )}
        {childFolders(null).map(folder => renderFolder(folder, 0, null, new Set()))}
        <div className="root-sessions">{sessionsIn(null).map(sessionRow)}</div>
        {list.sessions.length === 0 && <p className="peer-note">그 PC 에 저장된 연결이 없습니다.</p>}
      </div>
      {children}
    </div>
  </>)
}
