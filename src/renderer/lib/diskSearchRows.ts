// Rows of the search panel's "이 PC" tab (src/diskIndex): full Windows paths split for showing, and the query
// words to mark in them. splitPath (projectSearch.ts) only knows the project's relative paths with '/'.

/** The name and its folder; a file directly on a drive keeps the drive root ("C:\") as its folder */
export function splitDiskPath(path: string): { name: string; folder: string } {
  const at = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  if (at < 0) return { name: path, folder: '' }
  const folder = path.slice(0, at)
  return { name: path.slice(at + 1), folder: /^[A-Za-z]:$/.test(folder) ? folder + path[at] : folder }
}

/**
 * The words to mark, read as the service reads the query (search.rs): the first word without a slash matches
 * names, the first word with one ('/' taken as '\') matches the path
 */
export function diskQueryWords(query: string): { name: string; path: string } {
  let name = ''
  let path = ''
  for (const word of query.trim().split(/\s+/).filter(Boolean)) {
    const normal = word.replace(/\//g, '\\')
    if (normal.includes('\\')) path ||= normal
    else name ||= normal
  }
  return { name, path }
}

export type DiskSelection = { paths: string[]; anchor: string | null }
export const EMPTY_DISK_SELECTION: DiskSelection = { paths: [], anchor: null }

export function selectDiskPath(rows: readonly string[], selection: DiskSelection, path: string,
  action: 'single' | 'toggle' | 'range', fallbackAnchor?: string): DiskSelection {
  if (action === 'single') return { paths: [path], anchor: path }
  if (action === 'toggle') {
    const paths = selection.paths.includes(path) ? selection.paths.filter(value => value !== path) : [...selection.paths, path]
    return { paths, anchor: path }
  }
  const anchor = selection.anchor ?? fallbackAnchor ?? path
  const start = rows.indexOf(anchor)
  const end = rows.indexOf(path)
  if (start < 0 || end < 0) return { paths: [path], anchor: path }
  return { paths: rows.slice(Math.min(start, end), Math.max(start, end) + 1), anchor }
}

export function keepDiskSelection(selection: DiskSelection, rows: readonly string[]): DiskSelection {
  const available = new Set(rows)
  const paths = selection.paths.filter(path => available.has(path))
  const anchor = selection.anchor && available.has(selection.anchor) ? selection.anchor : null
  return paths.length === selection.paths.length && anchor === selection.anchor ? selection : { paths, anchor }
}

export function fileHandoffText(paths: readonly string[], limit: number): { text: string; omitted: number } {
  if (paths.length === 1) {
    const text = '이 파일을 확인해 주세요: ' + paths[0]
    return text.length > limit ? { text: '', omitted: 1 } : { text, omitted: 0 }
  }
  let text = '이 파일들을 확인해 주세요:'
  let count = 0
  for (const path of paths) {
    const line = '\n- ' + path
    if (text.length + line.length > limit) continue
    text += line
    count++
  }
  return { text: count ? text : '', omitted: paths.length - count }
}

export function relativeFileTime(time: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - time) / 60_000)
  if (minutes < 1) return '방금'
  if (minutes < 60) return minutes + '분 전'
  if (minutes < 1440) return Math.floor(minutes / 60) + '시간 전'
  return Math.floor(minutes / 1440) + '일 전'
}
