// The command and skill list of a chat composer: "/" at the start or in the middle of a message (Claude),
// "$" for a skill (Codex). Names come from main; picking one in the middle only changes the word at the caret.
import { useEffect, useMemo, useState, type KeyboardEvent, type RefObject } from 'react'
import { allSlashCommands, commandAt, completeCommand, type SlashCommand } from '../../lib/slashCommands'
import { SlashCommandMenu } from './SlashCommandMenu'

export function useCommandCompletion({ shellId, kind, draft, boxRef, disabled, leading = 'command', place, run }: {
  shellId: string
  kind: 'claude' | 'codex' | 'antigravity' | null
  draft: string
  boxRef: RefObject<HTMLTextAreaElement | null>
  disabled: boolean
  /** What "/" at the very start of the box is: a command, ordinary text (pictures go before it), or nothing to offer */
  leading?: 'command' | 'text' | 'none'
  place: (box: HTMLTextAreaElement, text: string, caret: number) => void
  /** Sends a command that is the whole message. Without it, picking only fills the name in. */
  run?: (command: SlashCommand) => void
}) {
  const [loaded, setLoaded] = useState<{ shellId: string; list: SlashCommand[] } | null>(null)
  const [caret, setCaret] = useState(0)
  const [closed, setClosed] = useState<{ draft: string; caret: number } | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const custom = loaded?.shellId === shellId ? loaded.list : null

  const at = useMemo(() => (kind && !disabled ? commandAt(draft, caret, kind, leading) : null), [kind, disabled, draft, caret, leading])
  // Read again each time the list opens, so a skill installed in another terminal appears here
  const wanted = Boolean(at) && kind !== 'antigravity'
  useEffect(() => {
    const read = window.electronAPI.agentChatSlashCommands
    if (!wanted || !read) return
    let live = true
    let complete = false
    const keep = (list: SlashCommand[]) => setLoaded({ shellId, list })
    // The files at once, then the CLI's own answer, which also has the plugins' and built-in skills
    read(shellId).then(list => {
      if (live && !complete && list) setLoaded(old => (kind === 'claude' && old?.shellId === shellId && old.list.length ? old : { shellId, list }))
    }).catch(() => {})
    if (kind === 'claude') read(shellId, true).then(list => { if (live && list) { complete = true; keep(list) } }).catch(() => {})
    return () => { live = false }
  }, [shellId, kind, wanted])

  const matches = useMemo(() => {
    if (!at || !kind || (closed?.draft === draft && closed.caret === caret)) return null
    const found = at.match(allSlashCommands(kind, custom ?? []), custom ?? [])
    return found.length ? found : null
  }, [at, kind, closed, draft, caret, custom])
  useEffect(() => { setChosen(null) }, [draft, caret])
  // By name: the list can grow while it is open
  const active = matches ? Math.max(0, matches.findIndex(command => command.name === chosen)) : 0

  const pick = (command: SlashCommand, fillOnly = false) => {
    const box = boxRef.current
    if (!at || !box) return
    if (at.whole && run && !fillOnly && !command.args) run(command)
    else {
      const completed = completeCommand(draft, at, command)
      place(box, completed.text, completed.caret)
      setCaret(completed.caret)
      setClosed({ draft: completed.text, caret: completed.caret })
    }
    box.focus()
  }

  /** True when the list took the key */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!matches || !at || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1
      setChosen(matches[(active + step + matches.length) % matches.length].name)
    } else if (event.key === 'Escape') {
      event.stopPropagation()
      setClosed({ draft, caret })
    } else if ((event.key === 'Tab' || event.key === 'Enter') && !event.shiftKey) {
      // A name typed to its end in the middle of a message: Enter sends the message
      if (event.key === 'Enter' && kind === 'claude' && !at.whole && matches[active].name === at.typed) return false
      if (!event.repeat) pick(matches[active], event.key === 'Tab')
    } else return false
    event.preventDefault()
    return true
  }

  const id = `agent-chat-slash-${shellId}`
  return {
    onKeyDown,
    /** The caret moved */
    moved: setCaret,
    /** The user typed: a list closed with Esc may open again */
    typed: (next: number) => { setCaret(next); setClosed(null) },
    menu: matches && at && (
      <SlashCommandMenu id={id} commands={matches} active={active} onPick={command => pick(command)}
        onHover={index => setChosen(matches[index].name)} label={kind === 'codex' && !at.whole ? 'Codex 스킬' : at.whole ? '슬래시 명령' : '스킬'} skills={!at.whole} />
    ),
    aria: {
      'aria-autocomplete': kind ? 'list' as const : undefined,
      'aria-controls': matches ? id : undefined,
      'aria-activedescendant': matches ? `${id}-${active}` : undefined
    }
  }
}
