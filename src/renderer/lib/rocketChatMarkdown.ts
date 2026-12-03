import { createMarkdown } from '../../agentChat/chatMarkdown.mjs'
import { rocketChatMentionRanges } from './rocketChatMentionText'

// Keep single and double tildes from pairing with one another in markdown-it.
const SINGLE_TILDE = -0x7e

function createRocketChatMarkdown() {
  const md = createMarkdown()
  md.set({ breaks: true })

  // Rocket.Chat uses * for bold and _ for italic. Standard double asterisks still work.
  md.renderer.rules.em_open = (tokens, index) => tokens[index].markup === '*' ? '<strong>' : '<em>'
  md.renderer.rules.em_close = (tokens, index) => tokens[index].markup === '*' ? '</strong>' : '</em>'

  md.inline.ruler.before('strikethrough', 'rocket_single_tilde', (state, silent) => {
    if (silent || state.src[state.pos] !== '~') return false
    const run = state.scanDelims(state.pos, false)
    if (run.length !== 1) return false
    state.push('text', '', 0).content = '~'
    state.delimiters.push({ marker: SINGLE_TILDE, length: 0, token: state.tokens.length - 1, end: -1,
      open: run.can_open, close: run.can_close })
    state.pos++
    return true
  })
  md.inline.ruler2.after('strikethrough', 'rocket_single_tilde', state => {
    // Delimiters inside a link are balanced in their own list.
    const lists = [state.delimiters, ...state.tokens_meta.flatMap(meta => meta?.delimiters ? [meta.delimiters] : [])]
    for (const delimiters of lists) {
      for (const start of delimiters) {
        if (start.marker !== SINGLE_TILDE || start.end === -1) continue
        Object.assign(state.tokens[start.token], { type: 's_open', tag: 's', nesting: 1, markup: '~', content: '' })
        Object.assign(state.tokens[delimiters[start.end].token], { type: 's_close', tag: 's', nesting: -1, markup: '~', content: '' })
      }
    }
    return true
  })

  md.core.ruler.after('inline', 'rocket_task_list', state => {
    for (const [index, item] of state.tokens.entries()) {
      if (item.type !== 'list_item_open' || state.tokens[index + 1]?.type !== 'paragraph_open') continue
      const inline = state.tokens[index + 2]
      if (inline?.type !== 'inline' || !inline.children) continue
      const marker = inline.content.match(/^\[([ xX])\][ \t]+/)
      const first = inline.children[0]
      if (!marker || first?.type !== 'text' || !first.content.startsWith(marker[0])) continue
      first.content = first.content.slice(marker[0].length)
      const checkbox = new state.Token('rocket_task_checkbox', '', 0)
      checkbox.markup = marker[1]
      inline.children.unshift(checkbox)
      item.attrJoin('class', 'rocketchat-task-item')
    }
  })
  md.renderer.rules.rocket_task_checkbox = (tokens, index) => tokens[index].markup === ' '
    ? '<span class="rocketchat-task-state" role="img" aria-label="미완료">☐</span>'
    : '<span class="rocketchat-task-state" role="img" aria-label="완료">☑</span>'

  const escape = md.utils.escapeHtml
  // Render links as explicit copy actions, as in the file preview. Never navigate the app window.
  md.renderer.rules.link_open = (tokens, index, _options, env) => {
    if (!env.links) return '<span>'
    const href = escape(tokens[index].attrGet('href') ?? '')
    return `<button type="button" class="rocketchat-markdown-link" data-href="${href}" title="링크 주소 복사 · ${href}">`
  }
  md.renderer.rules.link_close = (_tokens, _index, _options, env) => env.links ? '</button>' : '</span>'
  md.renderer.rules.text = (tokens, index, _options, env) => {
    const text = tokens[index].content
    let cursor = 0
    let html = ''
    for (const { start, end } of rocketChatMentionRanges(text, env.mentions)) {
      html += escape(text.slice(cursor, start)) + `<span class="rocketchat-message-mention">${escape(text.slice(start, end))}</span>`
      cursor = end
    }
    return html + escape(text.slice(cursor))
  }
  return md
}

let instance: ReturnType<typeof createRocketChatMarkdown> | undefined

/** Null keeps plain messages in their original text layout, including blank lines and spacing. */
export function renderRocketChatMarkdown(text: string, links: boolean, usernames: readonly string[] = []): string | null {
  const md = instance ??= createRocketChatMarkdown()
  const env = { links, mentions: new Set(usernames.map(username => username.toLowerCase())) }
  const tokens = md.parse(text, env)
  const plain = tokens.every(token => token.type === 'paragraph_open' || token.type === 'paragraph_close' ||
    (token.type === 'inline' && token.children?.every(child => child.type === 'text' || child.type === 'softbreak')))
  return plain ? null : md.renderer.render(tokens, md.options, env)
}
