// Commands and skills listed by the chat composer (components/AgentChat/SlashCommandMenu.tsx).
// Built-in commands are listed here. Installed commands and skills come from main
// (src/agentChat/slashCommands.js). A CLI version can add or drop commands: a
// command missing here can still be typed and sent as it is.

export interface SlashCommand {
  /** With the prefix: "/compact" or "$impeccable" */
  name: string
  description: string
  /** Opens a screen of the CLI's own: the pane shows the terminal while it is open */
  screen?: boolean
  /** Takes a value after it ("/model sonnet") */
  args?: string
  source: 'builtin' | 'user' | 'project' | 'plugin' | 'synced'
  /** One of the CLI's own switches (/clear): only runs as a message of its own */
  control?: boolean
}

type Entry = [name: string, description: string, extra?: { screen?: boolean; args?: string }]

const CLAUDE: Entry[] = [
  ['/add-dir', '작업 폴더 추가', { args: '<폴더>' }],
  ['/agents', '하위 에이전트 관리', { screen: true }],
  ['/clear', '대화 지우고 새로 시작'],
  ['/compact', '지금까지의 대화를 요약해 줄이기', { args: '[요약 지시]' }],
  ['/config', '설정', { screen: true }],
  ['/context', '컨텍스트 사용량 보기'],
  ['/cost', '이 세션의 비용·시간'],
  ['/doctor', '설치 상태 점검', { screen: true }],
  ['/effort', '노력 수준 바꾸기', { args: '[low|medium|high|max]' }],
  ['/exit', 'Claude Code 끝내기'],
  ['/export', '대화를 파일·클립보드로 내보내기', { screen: true }],
  ['/help', '도움말', { screen: true }],
  ['/hooks', '훅 설정', { screen: true }],
  ['/init', '이 프로젝트의 CLAUDE.md 만들기'],
  ['/login', '로그인', { screen: true }],
  ['/logout', '로그아웃'],
  ['/mcp', 'MCP 서버 관리', { screen: true }],
  ['/memory', '메모리 파일 편집', { screen: true }],
  ['/model', '모델 바꾸기', { args: '[모델]' }],
  ['/permissions', '도구 권한 규칙', { screen: true }],
  ['/plugin', '플러그인 관리', { screen: true }],
  ['/pr-comments', 'PR 댓글 가져오기'],
  ['/release-notes', '릴리스 노트 보기'],
  ['/resume', '지난 대화 이어서 열기', { screen: true }],
  ['/review', '코드 리뷰'],
  ['/rewind', '대화·코드를 이전 시점으로 되돌리기', { screen: true }],
  ['/security-review', '보안 검토'],
  ['/status', '버전·모델·계정 상태', { screen: true }],
  ['/statusline', '상태 줄 설정'],
  ['/terminal-setup', 'Shift+Enter 줄바꿈 설정'],
  ['/todos', '할 일 목록 보기'],
  ['/usage', '요금제 사용량 보기', { screen: true }],
  ['/vim', 'Vim 입력 모드 켜고 끄기']
]

const CODEX: Entry[] = [
  ['/approvals', '승인 방식 바꾸기', { screen: true }],
  ['/compact', '지금까지의 대화를 요약해 줄이기'],
  ['/diff', 'Git 변경 내용 보기'],
  ['/exit', 'Codex 끝내기'],
  ['/init', '이 프로젝트의 AGENTS.md 만들기'],
  ['/logout', '로그아웃'],
  ['/mcp', 'MCP 도구 목록'],
  ['/mention', '파일 언급하기', { args: '<파일>' }],
  ['/model', '모델·노력 수준 바꾸기', { screen: true }],
  ['/new', '새 대화 시작'],
  ['/quit', 'Codex 끝내기'],
  ['/resume', '지난 대화 이어서 열기', { screen: true }],
  ['/review', '변경 내용 리뷰', { screen: true }],
  ['/status', '세션 설정·토큰 사용량'],
  ['/undo', '마지막 변경 되돌리기']
]

const ANTIGRAVITY: Entry[] = [
  ['/model', '모델과 추론 수준 선택', { screen: true }],
  ['/effort', '추론 수준 변경', { screen: true }],
  ['/usage', '모델별 사용량 확인', { screen: true }],
  ['/agents', '하위 에이전트 확인', { screen: true }],
  ['/skills', '사용 가능한 스킬 보기', { screen: true }],
  ['/config', 'Antigravity 설정', { screen: true }],
  ['/mcp', 'MCP 서버 관리', { screen: true }],
  ['/compact', '대화 내용 압축'],
  ['/plan', '계획 모드'],
  ['/resume', '이전 대화 이어서 열기', { screen: true }],
  ['/help', '도움말과 단축키', { screen: true }]
]

const BUILTIN: Record<'claude' | 'codex' | 'antigravity', SlashCommand[]> = {
  antigravity: ANTIGRAVITY.map(([name, description, extra]) => ({ name, description, ...extra, source: 'builtin' })),
  claude: CLAUDE.map(([name, description, extra]) => ({ name, description, ...extra, source: 'builtin' })),
  codex: CODEX.map(([name, description, extra]) => ({ name, description, ...extra, source: 'builtin' }))
}

/** The CLI's own commands and the user's, one per name (the CLI's own first) */
export function allSlashCommands(kind: keyof typeof BUILTIN, custom: readonly SlashCommand[] = []): SlashCommand[] {
  const builtin = BUILTIN[kind]
  const names = new Set(builtin.map(command => command.name))
  return [...builtin, ...custom.filter(command => !names.has(command.name))]
}

/**
 * What the list shows for a draft: the word being typed when the draft is "/" and one word so far (no
 * space or line yet), else null. Names starting with it first, then names containing it, then descriptions.
 */
export function matchSlashCommands(draft: string, commands: readonly SlashCommand[], max = 200): SlashCommand[] | null {
  const typed = /^\/([^\s/]*)$/.exec(draft)
  if (!typed) return null
  return matchCommandNames(typed[1], commands.filter(command => command.name.startsWith('/')), max)
}

export function matchSkillCommands(query: string, commands: readonly SlashCommand[], max = 50): SlashCommand[] {
  return matchCommandNames(query, commands.filter(command => command.name.startsWith('$')), max)
}

/** Skills and the user's commands for "/" in the middle of a message. Names only: a path or a slash in a sentence must not open a list. */
export function matchInlineCommands(query: string, custom: readonly SlashCommand[], max = 200): SlashCommand[] {
  return matchCommandNames(query, custom.filter(command => command.name.startsWith('/') && !command.control), max, false)
}

function matchCommandNames(query: string, commands: readonly SlashCommand[], max: number, descriptions = true): SlashCommand[] {
  const word = query.toLowerCase()
  if (!word) return commands.slice(0, max)
  const starts: SlashCommand[] = []
  const contains: SlashCommand[] = []
  const described: SlashCommand[] = []
  for (const command of commands) {
    const name = command.name.slice(1).toLowerCase()
    // "brain" finds /superpowers:brainstorming as fast as its full name
    if (name.startsWith(word) || name.slice(name.indexOf(':') + 1).startsWith(word)) starts.push(command)
    else if (name.includes(word)) contains.push(command)
    else if (descriptions && command.description.toLowerCase().includes(word)) described.push(command)
  }
  return [...starts, ...contains, ...described].slice(0, max)
}

/** The `$` token at the caret, including any part of the name after the caret. */
export function skillTokenAt(draft: string, caret: number) {
  const typed = /(?:^|\s)\$([\w.-]{0,64})$/.exec(draft.slice(0, caret))
  if (!typed) return null
  const query = typed[1]
  const suffixLength = /^[\w.-]*/.exec(draft.slice(caret))?.[0].length ?? 0
  return { query, from: caret - query.length - 1, to: caret + suffixLength }
}

/** The `/` word at the caret, as `skillTokenAt`; not one with another slash (a path) */
export function slashTokenAt(draft: string, caret: number) {
  const typed = /(?:^|\s)\/([^\s/]{0,120})$/.exec(draft.slice(0, caret))
  if (!typed) return null
  const query = typed[1]
  const suffix = /^[^\s/]*/.exec(draft.slice(caret))?.[0] ?? ''
  if (draft[caret + suffix.length] === '/') return null
  return { query, from: caret - query.length - 1, to: caret + suffix.length }
}

export interface CommandSpot {
  /** The part of the draft a pick replaces */
  from: number
  to: number
  /** That part, up to its end */
  typed: string
  /** The command is the whole message so far */
  whole: boolean
  /** commands: the CLI's own and the installed ones, custom: as main listed them */
  match: (commands: readonly SlashCommand[], custom: readonly SlashCommand[]) => SlashCommand[]
}

/** What the composer offers at the caret, or null (`leading`: see useCommandCompletion) */
export function commandAt(draft: string, caret: number, kind: keyof typeof BUILTIN, leading: 'command' | 'text' | 'none' = 'command'): CommandSpot | null {
  if (leading === 'command' && /^\/[^\s/]*$/.test(draft)) {
    return { from: 0, to: draft.length, typed: draft, whole: true, match: commands => matchSlashCommands(draft, commands) ?? [] }
  }
  if (kind === 'antigravity') return null
  if (kind === 'codex') {
    const token = leading === 'command' && draft.startsWith('/') ? null : skillTokenAt(draft, caret)
    return token && { from: token.from, to: token.to, typed: draft.slice(token.from, token.to), whole: false, match: (_, custom) => matchSkillCommands(token.query, custom) }
  }
  const token = slashTokenAt(draft, caret)
  if (!token || (token.from === 0 && leading === 'none')) return null
  // "/" put in front of a message already written: any command can start it
  const first = token.from === 0 && leading === 'command'
  return { from: token.from, to: token.to, typed: draft.slice(token.from, token.to), whole: false,
    match: (commands, custom) => first ? matchSlashCommands('/' + token.query, commands) ?? [] : matchInlineCommands(token.query, custom) }
}

export function completeCommand(draft: string, token: { from: number; to: number }, command: SlashCommand) {
  const after = draft.slice(token.to)
  const prefix = draft.slice(0, token.from) + command.name + (after ? '' : ' ')
  return { text: prefix + after, caret: prefix.length }
}

/** A slash command, as the chat sends it ("/model sonnet"): not a path like "/tmp/x" */
export const isSlashCommand = (text: string): boolean => /^\/[^\s/]+(?:\s|$)/.test(text.trim())
