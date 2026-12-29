import type { AgentMessage, AgentMessageSession, LocalAgentStatus } from '../types'
import type { TerminalInfo } from '../stores/terminalStore'
import { folderLabel } from './localWorkspaceTree'
import { MAIN_PANE, paneIds, type PaneId } from './splitTree'

const COLOR_COUNT = 8

export const AGENT_PROVIDER_NAMES = { codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity', aside: 'Aside' } as const

const statusLabels: Record<LocalAgentStatus | 'reply', string> = {
  unknown: '상태 확인 중', starting: '시작 중', idle: '쉼', working: '작업 중',
  blocked: '응답 필요', error: '오류', ended: '종료', sleeping: '잠듦', reply: '답장 대기'
}

export function agentIdentityStatus(agent: AgentMessageSession, archived = false): { status: LocalAgentStatus | 'reply'; label: string } {
  const waiting = agent.waitingForReply && ['working', 'idle', 'unknown'].includes(agent.status)
  const status = archived ? 'ended' : waiting ? 'reply' : agent.status
  const label = archived && agent.active ? '연결 끊김' : statusLabels[status]
  return { status, label }
}

export function agentIdentityTooltip(agent: AgentMessageSession, location?: AgentPaneLocation, archived = false) {
  const { id, role, kind, cwd, exitCode } = agent
  const { status, label } = agentIdentityStatus(agent, archived)
  const detail = role && role !== id ? id : undefined
  const state = status === 'error' && exitCode ? label + ' (종료 코드 ' + exitCode + ')' : label
  // Running in its terminal but no message MCP: other agents cannot reach it (2026-11-28 user report)
  const unreachable = messagesUnreachable(agent, archived) ? '메시지 연결 없음' : undefined
  const identity = detail ? role + ' · ' + detail : id
  // Three lines (name / kind · state / place, CLAUDE.md). Where the state came from (hook or screen) is not
  // shown: the user found it noise (2026-11-25)
  // The place of a running agent is its folder's name only: no branch, no pane number (user request,
  // 2026-11-25: "ezshell · main · 칸 2" was too much)
  const place = location ? folderLabel(cwd ?? '') || location.tabLabel.split(' · ')[0] : cwd
  const title = [identity, [AGENT_PROVIDER_NAMES[kind], state, unreachable].filter(Boolean).join(' · '), place].filter(Boolean).join('\n')
  return { title, 'data-tooltip-detail': detail }
}

/**
 * A running agent of a local terminal whose message MCP is not connected (list_agents shows it as connected: false,
 * send refuses it). Not while it starts (its MCP connects a moment later) or sleeps (a message wakes it), and not
 * for Antigravity: ezShell gives it no message MCP, so there is nothing for the user to repair.
 */
export function messagesUnreachable(agent: Pick<AgentMessageSession, 'active' | 'shellId' | 'kind' | 'mcpConnected' | 'status'>, archived = false): boolean {
  return !archived && agent.active && agent.kind !== 'antigravity' && !!agent.shellId && agent.mcpConnected === false &&
    !['unknown', 'starting', 'sleeping', 'ended'].includes(agent.status)
}

export function agentIdentityLabel({ id, role }: Pick<AgentMessageSession, 'id' | 'role'>) {
  return role ? `${id} · ${role}` : id
}

/** The role alone when the agent has one, else its id */
export function agentShortName({ id, role }: Pick<AgentMessageSession, 'id' | 'role'>) {
  return role?.trim() || id
}

export function agentIdentityColor(id: string): string {
  const serial = Number(/-(\d+)$/.exec(id)?.[1])
  let slot = 0
  if (Number.isSafeInteger(serial) && serial > 0) slot = serial - 1
  else for (const character of id) slot = (slot * 31 + character.codePointAt(0)!) % COLOR_COUNT
  const index = slot % COLOR_COUNT
  const tone = `var(--agent-identity-tone-${index + 1})`
  const cycle = Math.floor(slot / COLOR_COUNT)
  if (!cycle) return tone
  // Mix the same theme tones in a stable order for larger groups of agents.
  const companion = (index + (cycle - 1) % (COLOR_COUNT - 1) + 1) % COLOR_COUNT
  return `color-mix(in oklch, ${tone} 68%, var(--agent-identity-tone-${companion + 1}))`
}

export interface AgentPaneLocation {
  tabId: string
  pane: PaneId
  tabLabel: string
  number: number
  label: string
}

export function agentPaneLocation(tab: TerminalInfo | undefined, shellId: string, shellAt: (pane: PaneId) => string | undefined): AgentPaneLocation | undefined {
  if (!tab?.local || !shellId) return
  const panes = tab.splitTree ? paneIds(tab.splitTree) : [MAIN_PANE]
  const index = panes.findIndex(pane => shellAt(pane) === shellId)
  if (index === -1) return
  const tabLabel = tab.title || folderLabel(tab.local.cwd ?? '') || '로컬 터미널'
  const number = index + 1
  return { tabId: tab.id, pane: panes[index], tabLabel, number, label: `${tabLabel} · 칸 ${number}` }
}

export function agentDisplayName(agent: Pick<AgentMessageSession, 'role' | 'id' | 'cwd'>, location?: AgentPaneLocation) {
  return agent.role || location?.label || folderLabel(agent.cwd) || agent.id
}

/** A local agent's name in the work overview and sidebar: "Codex 9", or "리뷰어 · Codex 9" once it has a role */
export function localAgentName(agent: Pick<AgentMessageSession, 'id' | 'kind' | 'role'>) {
  const base = `${AGENT_PROVIDER_NAMES[agent.kind]} ${agent.id.slice(agent.kind.length + 1)}`
  const role = agent.role?.trim()
  return role ? `${role} · ${base}` : base
}

export const agentSearchTerm = (value: string) => value.trim().normalize('NFC').toLowerCase()

export function agentMessageMatches(message: AgentMessage, term: string, roles: ReadonlyMap<string, string | null | undefined>) {
  return !term || [message.text, message.from, message.to, roles.get(message.from), roles.get(message.to)]
    .some(value => value && agentSearchTerm(value).includes(term))
}
