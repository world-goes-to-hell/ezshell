export function* rocketChatMentionRanges(text: string, confirmed: ReadonlyMap<string, string>) {
  if (!confirmed.size) return
  for (const match of text.matchAll(/(?<![\p{L}\p{N}\p{M}_.@-])@([\p{L}\p{N}\p{M}_.-]+)/gu)) {
    const raw = match[1]
    const username = confirmed.has(raw.toLowerCase()) ? raw : raw.replace(/\.+$/, '')
    const name = confirmed.get(username.toLowerCase())
    if (name !== undefined) yield { start: match.index, end: match.index + username.length + 1, label: `@${name || username}` }
  }
}
