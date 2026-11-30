import MarkdownIt from 'markdown-it'

const SAFE_LINK = /^(https?:|mailto:|#)/i
// Reject network shares, including their encoded spelling after markdown-it normalizes a link.
export const LOCAL_PATH_LINK = /^(?:[a-z]:[\\/]|\/(?![\\/])|file:\/\/\/|(?![a-z][a-z0-9+.-]*:|#|[\\/]|%5c|%2f)[^\s<>"|?*{}$]+$)/i

// Relative code paths need a folder and a file extension or trailing slash. A branch name or slash
// command stays text. Absolute paths may contain spaces.
const CODE_PATH = /^(?:[a-z]:[\\/][^<>"|?*\u0000-\u001f]*|\/[^\s<>"|?*{}$\\/]+\/[^\s<>"|?*{}$\\]*|(?:[^\s<>"|?*{}$\\/:]+[\\/])+(?:[^\s<>"|?*{}$\\/:]+\.[a-z0-9]{1,10}(?::\d{1,7}(?::\d{1,7})?|#L\d{1,7}(?:-L?\d{1,7})?)?)?)$/i

/** Whether an inline token sits between a link's open and close. */
function insideLink(tokens, index) {
  for (let at = index - 1; at >= 0; at--) {
    if (tokens[at].type === 'link_close') return false
    if (tokens[at].type === 'link_open') return true
  }
  return false
}

function codePathLink(tokens, index) {
  const path = tokens[index].content.trim()
  return CODE_PATH.test(path) && !insideLink(tokens, index) ? path : null
}

/** Keep HTML inert and render image alt text without contacting the image server. */
export function createMarkdown(localLinks = false) {
  const md = new MarkdownIt({ html: false, linkify: true, typographer: false })
  const defaultValidate = md.validateLink.bind(md)
  md.validateLink = url => (localLinks && LOCAL_PATH_LINK.test(url.trim())) || (defaultValidate(url) && SAFE_LINK.test(url.trim()))
  if (localLinks) {
    // Keep Windows paths as written, including their backslashes.
    const defaultNormalize = md.normalizeLink.bind(md)
    md.normalizeLink = url => LOCAL_PATH_LINK.test(url.trim()) ? url.trim() : defaultNormalize(url)
    const defaultCode = md.renderer.rules.code_inline
    md.renderer.rules.code_inline = (tokens, index, options, env, self) => {
      const html = defaultCode(tokens, index, options, env, self)
      const path = codePathLink(tokens, index)
      return path ? `<a href="${md.utils.escapeHtml(path)}" class="md-code-link">${html}</a>` : html
    }
  }
  md.renderer.rules.image = (tokens, index) => {
    const alt = md.utils.escapeHtml(tokens[index].content || '이미지')
    return `<span class="md-image" title="이미지는 표시하지 않습니다">[${alt}]</span>`
  }
  return md
}

function createChatMarkdown() {
  const md = createMarkdown(true)
  for (const rule of ['fence', 'code_block']) {
    const render = md.renderer.rules[rule]
    md.renderer.rules[rule] = (tokens, index, options, env, self) => {
      const html = render(tokens, index, options, env, self)
      if (!tokens[index].content || tokens[index].content === '\n') return html
      return `<div class="agent-chat-code-block">${html}<button type="button" class="agent-chat-code-copy" aria-label="코드 블록 복사"><span aria-live="polite">복사</span></button></div>\n`
    }
  }
  return md
}

let chatMarkdown
const chat = () => chatMarkdown ??= createChatMarkdown()

export function renderChatMarkdown(text) {
  return chat().render(text)
}

/** Link destinations drawn in a chat answer, from the same parser and code-path rule. */
export function chatLinkHrefs(text) {
  const hrefs = []
  for (const { children } of chat().parse(text, {})) {
    if (!children) continue
    for (const [index, token] of children.entries()) {
      const href = token.type === 'link_open' ? token.attrGet('href')
        : token.type === 'code_inline' ? codePathLink(children, index) : null
      if (href) hrefs.push(href)
    }
  }
  return hrefs
}
