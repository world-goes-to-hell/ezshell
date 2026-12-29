/** The theme of the main window, for a window that has no settings of its own */
export interface WindowTheme {
  id: string
  scheme: string
  tokens: Record<string, string>
}

export function documentTheme(): WindowTheme {
  const root = document.documentElement
  return {
    id: root.dataset.theme ?? '', scheme: root.dataset.scheme ?? '',
    tokens: Object.fromEntries(Array.from(root.style).filter(key => key.startsWith('--'))
      .map(key => [key, root.style.getPropertyValue(key)]))
  }
}

/** Returns what takes the theme's variables off again */
export function applyDocumentTheme(theme: WindowTheme): () => void {
  const root = document.documentElement
  root.dataset.theme = theme.id
  root.dataset.scheme = theme.scheme
  for (const [name, value] of Object.entries(theme.tokens)) root.style.setProperty(name, value)
  return () => { for (const name of Object.keys(theme.tokens)) root.style.removeProperty(name) }
}
