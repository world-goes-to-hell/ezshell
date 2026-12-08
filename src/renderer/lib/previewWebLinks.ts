import { webLinksIn } from './markdownRender'

export function previewWebUrl(value: string): string | null {
  if (value.length > 4096 || !/^https?:\/\/[^/]/i.test(value) || /[\s\\<>"\x00-\x1f\x7f]/.test(value)) return null
  try {
    const url = new URL(value)
    return !url.username && !url.password && url.href.length <= 4096 ? url.href : null
  } catch {
    return null
  }
}

export function previewWebUrls(text: string): string[] {
  if (!/https?:\/\//i.test(text)) return []
  const whole = previewWebUrl(text.trim())
  if (whole) return [whole]
  return [...new Set(webLinksIn(text).flatMap(link => previewWebUrl(link.raw) ?? []))]
}
