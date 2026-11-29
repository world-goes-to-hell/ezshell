import type MarkdownIt from 'markdown-it'

export const LOCAL_PATH_LINK: RegExp
export function createMarkdown(localLinks?: boolean): MarkdownIt
export function renderChatMarkdown(text: string): string
export function chatLinkHrefs(text: string): string[]
