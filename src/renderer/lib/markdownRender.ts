// Files in the Markdown viewer can come from anywhere. The shared renderer keeps their HTML inert,
// restricts clickable schemes, and shows image alt text without network requests.
import type MarkdownIt from 'markdown-it'
import { createMarkdown } from '../../agentChat/chatMarkdown.mjs'

export { LOCAL_PATH_LINK, renderChatMarkdown } from '../../agentChat/chatMarkdown.mjs'

let instance: MarkdownIt | null = null

export function renderMarkdown(text: string): string {
  instance ??= createMarkdown()
  return instance.render(text)
}

/** Explicit HTTP(S) links in terminal output, including their text offsets. */
export function webLinksIn(text: string) {
  instance ??= createMarkdown()
  return (instance.linkify.match(text) ?? []).filter(link => /^https?:\/\//i.test(link.raw))
}

/** Whether a file name is a Markdown file (the window offers the Markdown view) */
export function isMarkdownFile(name: string): boolean {
  return /\.(md|markdown|mdown|mkd)$/i.test(name)
}
