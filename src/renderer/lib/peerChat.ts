// An agent chat of a linked PC, as this window keeps it (main: src/pcLink/chatChannel.js). Frames are
// the ones the PC's own chat view gets; the shell and the transcript are on the other PC.
import type { AgentChatApproval, AgentChatItem, AgentChatProvider, AgentChatState, AgentChatSubagent } from '../types'
import { reconcileChatEchoes, type ChatEcho } from './agentChatItems'

export interface PeerChatFrame {
  reset?: boolean
  older?: boolean
  gone?: boolean
  items?: AgentChatItem[]
  kind?: AgentChatProvider
  state?: AgentChatState
  status?: string | null
  title?: string | null
  hasOlder?: boolean
  subagents?: AgentChatSubagent[]
  /** A choice can also say it is the other PC's to make (a standing grant) */
  approval?: (Omit<AgentChatApproval, 'options'> & { options: { key: string; label: string; phoneBlocked?: boolean }[] }) | null
}

export interface PeerChatView {
  items: AgentChatItem[]
  echoes: ChatEcho[]
  state: AgentChatState | null
  status: string | null
  title: string | null
  approval: PeerChatFrame['approval']
  hasOlder: boolean
  subagents: AgentChatSubagent[]
}

export const emptyPeerChat = (): PeerChatView => ({ items: [], echoes: [], state: null, status: null, title: null, approval: null, hasOlder: false, subagents: [] })

// The other PC's frames are input: what this window keeps of a conversation is bounded
const MAX_VIEW_CHARS = 16_000_000

function sizeOf({ text, tool }: AgentChatItem): number {
  return (text?.length ?? 0) + (tool
    ? tool.summary.length + tool.input.length + (tool.result?.length ?? 0) + (tool.diff?.reduce((sum, line) => sum + line.length, 0) ?? 0)
      + (tool.question ? JSON.stringify(tool.question).length : 0)
    : 0)
}

function newestWithin(items: AgentChatItem[]): AgentChatItem[] {
  let length = 0
  let start = items.length
  while (start > 0 && length + sizeOf(items[start - 1]) <= MAX_VIEW_CHARS) length += sizeOf(items[--start])
  return start === 0 ? items : items.slice(start)
}

export function applyPeerFrame(view: PeerChatView, frame: PeerChatFrame): PeerChatView {
  const mode = frame.reset ? 'reset' : frame.older ? 'older' : 'append'
  const { items, echoes } = frame.reset || frame.items
    ? reconcileChatEchoes(view.items, frame.items ?? [], mode, view.echoes)
    : view
  return {
    items: newestWithin(items),
    echoes,
    state: frame.state ?? view.state,
    status: frame.status === undefined ? view.status : frame.status,
    title: frame.title === undefined ? view.title : frame.title,
    approval: frame.approval === undefined ? view.approval : frame.approval,
    hasOlder: frame.hasOlder ?? view.hasOlder,
    subagents: frame.subagents ?? (frame.reset ? [] : view.subagents)
  }
}

/**
 * A line the other PC took, shown before its transcript records it. Its time is the last one of the
 * conversation, not this PC's clock: the two clocks can differ, and the record must still match it.
 */
export function addPeerEcho(view: PeerChatView, text: string, hasImage = false): PeerChatView {
  const time = view.items.reduce((latest, item) => Math.max(latest, item.time ?? 0), 0)
  const id = `peer-echo-${crypto.randomUUID()}`
  return {
    ...view,
    items: [...view.items, { id, kind: 'user', time, text: text || undefined, ...(hasImage && { hasImage }) }],
    echoes: [...view.echoes, { id, text, time, hasImage }]
  }
}
