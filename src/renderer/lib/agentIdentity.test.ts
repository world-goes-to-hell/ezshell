import { describe, expect, it } from 'vitest'
import type { TerminalInfo } from '../stores/terminalStore'
import type { AgentMessageSession } from '../types'
import { agentDisplayName, agentIdentityColor, agentShortName, localAgentName, agentIdentityTooltip, agentMessageMatches, agentPaneLocation, agentSearchTerm, messagesUnreachable } from './agentIdentity'
import { MAIN_PANE, singlePane, splitPane, swapPanes } from './splitTree'
import { AGENT_PROVIDER_ICONS, AGENT_PROVIDER_NAMES } from '../components/ui/agentProviderIcons'

describe('agent identity', () => {
  it('names an agent by its role alone, or its id without one', () => {
    expect(agentShortName({ id: 'claude-6', role: 'PL' })).toBe('PL')
    expect(agentShortName({ id: 'codex-11', role: null })).toBe('codex-11')
    expect(agentShortName({ id: 'codex-11', role: '  ' })).toBe('codex-11')
  })

  it('shares named icons for Claude Code, Codex, Antigravity, and Aside', () => {
    expect(AGENT_PROVIDER_NAMES).toEqual({ claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', aside: 'Aside' })
    for (const provider of ['claude', 'codex', 'antigravity', 'aside'] as const) expect(AGENT_PROVIDER_ICONS[provider]).toBeTypeOf('function')
  })

  it('shows an unbound Aside agent with its ID color and no pane location', () => {
    const aside: AgentMessageSession = {
      id: 'aside-1', kind: 'aside', shellId: '', cwd: 'C:\\work', active: true,
      status: 'unknown', waitingForReply: false, mcpConnected: true
    }
    expect(agentShortName(aside)).toBe('aside-1')
    expect(agentIdentityColor(aside.id)).toBe('var(--agent-identity-tone-1)')
    expect(agentIdentityTooltip(aside).title).toBe('aside-1\nAside · 상태 확인 중\nC:\\work')
  })

  it('assigns adjacent session IDs distinct palette colors and keeps the same ID stable', () => {
    const providers = ['codex', 'claude', 'antigravity']
    const ids = Array.from({ length: 40 }, (_, i) => `${providers[i % providers.length]}-${i + 1}`)
    const colors = ids.map(agentIdentityColor)
    expect(new Set(colors).size).toBe(ids.length)
    expect(agentIdentityColor(ids[2])).toBe(colors[2])
  })

  it('finds the numbered pane in reading order and prefers roles over automatic names', () => {
    const tab: TerminalInfo = { id: 'tab', title: '테스트 탭', host: '', username: '', connected: true,
      local: { shell: 'pwsh', cwd: 'C:\\work' }, splitTree: splitPane(singlePane(), MAIN_PANE, 'row', 'split-1') }
    const shellAt = (pane: string) => pane === MAIN_PANE ? 'local:1' : 'local:2'
    const location = agentPaneLocation(tab, 'local:2', shellAt)
    expect(location).toEqual({ tabId: 'tab', pane: 'split-1', tabLabel: '테스트 탭', number: 2, label: '테스트 탭 · 칸 2' })
    const rotated = swapPanes(tab.splitTree!, MAIN_PANE, 'split-1')
    expect(agentPaneLocation({ ...tab, splitTree: rotated }, 'local:2', shellAt)?.label).toBe('테스트 탭 · 칸 1')
    expect(agentPaneLocation(tab, 'local:3', shellAt)).toBeUndefined()
    const agent = { id: 'codex-1', cwd: 'C:\\work' }
    expect(agentDisplayName({ ...agent, role: 'PL' }, location)).toBe('PL')
    expect(agentDisplayName(agent, location)).toBe(location?.label)
    expect(agentDisplayName(agent)).toBe('work')
  })

  // 2026-11-24 user request: the work overview showed "Codex 9" even after a role was given
  it('names a local agent by its role first, keeping the provider and number', () => {
    expect(localAgentName({ id: 'codex-9', kind: 'codex', role: '리뷰어' })).toBe('리뷰어 · Codex 9')
    expect(localAgentName({ id: 'claude-10', kind: 'claude', role: null })).toBe('Claude Code 10')
    expect(localAgentName({ id: 'claude-10', kind: 'claude', role: '  ' })).toBe('Claude Code 10')
  })

  it('matches message bodies, both IDs, and both roles with Unicode normalization', () => {
    const message = { id: 'm1', from: 'codex-1', to: 'claude-2', text: 'Café 작업', sentAt: 1, read: false }
    const roles = new Map([['codex-1', '플랜'], ['claude-2', 'Reviewer']])
    for (const query of ['CAFE\u0301', ' CLAUDE-2 ', 'reviewer', '플랜']) {
      expect(agentMessageMatches(message, agentSearchTerm(query), roles)).toBe(true)
    }
    expect(agentMessageMatches(message, agentSearchTerm('다른 에이전트'), roles)).toBe(false)
  })

  it('puts identity, provider and state, and location on separate tooltip lines', () => {
    const agent: AgentMessageSession = {
      id: 'claude-1', shellId: 'local:1', kind: 'claude', cwd: 'C:\\work',
      active: true, status: 'idle', waitingForReply: false, mcpConnected: true
    }
    const location = { tabId: 'tab', pane: MAIN_PANE, tabLabel: 'ezshell · main', number: 1, label: 'ezshell · main · 칸 1' }
    // A running agent's place is its folder's name: no branch, no pane number (2026-11-25)
    expect(agentIdentityTooltip(agent, location)).toEqual({
      title: 'claude-1\nClaude Code · 쉼\nwork', 'data-tooltip-detail': undefined
    })
    expect(agentIdentityTooltip({ ...agent, role: '리뷰어' }, location)).toEqual({
      title: '리뷰어 · claude-1\nClaude Code · 쉼\nwork', 'data-tooltip-detail': 'claude-1'
    })
    expect(agentIdentityTooltip({ ...agent, cwd: '' }, location).title).toBe('claude-1\nClaude Code · 쉼\nezshell')
    expect(agentIdentityTooltip({ ...agent, role: agent.id, status: 'error', exitCode: 7 }).title)
      .toBe('claude-1\nClaude Code · 오류 (종료 코드 7)\nC:\\work')
    expect(agentIdentityTooltip(agent, undefined, true).title).toBe('claude-1\nClaude Code · 연결 끊김\nC:\\work')
  })

  // 2026-11-28 user report: an agent running in its terminal without a message MCP could not be reached
  it('says when a running agent of a terminal has no message connection', () => {
    const agent: AgentMessageSession = {
      id: 'claude-17', shellId: 'local:4', kind: 'claude', cwd: 'C:\\work', active: true, status: 'idle', waitingForReply: false, mcpConnected: false
    }
    expect(agentIdentityTooltip(agent).title).toBe('claude-17\nClaude Code · 쉼 · 메시지 연결 없음\nC:\\work')
    expect(messagesUnreachable(agent)).toBe(true)
    // Not while it starts or sleeps, not for an agent without a shell, not once connected
    // Nor Antigravity, which ezShell gives no message MCP
    for (const other of [{ kind: 'antigravity' }, { status: 'starting' }, { status: 'unknown' }, { status: 'sleeping' }, { shellId: '' }, { mcpConnected: true }] as Partial<AgentMessageSession>[]) {
      expect(messagesUnreachable({ ...agent, ...other }), JSON.stringify(other)).toBe(false)
    }
    expect(messagesUnreachable(agent, true)).toBe(false)
  })

  // Where the state came from (hook or screen) is not shown: the user found it noise (2026-11-25)
  it('does not tell where the state came from', () => {
    const agent = {
      id: 'codex-2', shellId: 'local:1', kind: 'codex', cwd: 'C:\\work', active: true, status: 'working',
      waitingForReply: false, mcpConnected: true
    } as AgentMessageSession
    expect(agentIdentityTooltip({ ...agent, statusSource: 'hook' }).title).toBe('codex-2\nCodex · 작업 중\nC:\\work')
    expect(agentIdentityTooltip({ ...agent, statusSource: 'screen' }).title).toBe('codex-2\nCodex · 작업 중\nC:\\work')
  })
})
