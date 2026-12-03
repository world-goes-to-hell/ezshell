export function* rocketChatMentionRanges(text: string, confirmed: ReadonlySet<string>) {
  if (!confirmed.size) return
  for (const match of text.matchAll(/(?<![\p{L}\p{N}\p{M}_.@-])@([\p{L}\p{N}\p{M}_.-]+)/gu)) {
    const raw = match[1]
    const name = confirmed.has(raw.toLowerCase()) ? raw : raw.replace(/\.+$/, '')
    if (confirmed.has(name.toLowerCase())) yield { start: match.index, end: match.index + name.length + 1 }
  }
}
