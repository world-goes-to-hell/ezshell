// Preset hues share a lightness and chroma. Colours entered as RGB or HEX keep their exact sRGB value.
//
// Automatic colours come from a chosen palette, not from slicing the colour wheel: a wheel cut into N parts
// mixes in muddy olive and yellow-green and looks like a rainbow (user, 2026-11-27: neighbours must differ,
// and the set must not look odd). A colour the user picked for a project always wins.

export type ProjectColorScheme = 'harmony' | 'analogous' | 'uniform'
export type HexColor = `#${string}`
export type ProjectColorValue = number | HexColor
export interface ProjectColor { hue: number; css: string }

export interface ProjectColorSettings {
  scheme: ProjectColorScheme
  /** The centre of `analogous` and the one colour of `uniform` */
  baseHue: number
  baseColor?: HexColor
  /** Colours picked per project, by the project's key (projectKeyOf) */
  manual: Record<string, ProjectColorValue>
}

export const PROJECT_COLORS_KEY = 'ezshell.localProjectColors'
export const PROJECT_COLORS_EVENT = 'ezshell:local-project-colors-changed'
export const DEFAULT_PROJECT_COLORS: ProjectColorSettings = { scheme: 'harmony', baseHue: 250, manual: {} }

/**
 * In this order any first few spread over the wheel (the first three are at least 80° apart) and each
 * next one is at least 60° from the one before, so neighbouring cards differ. No hue in 95–125°.
 */
export const HARMONY_PALETTE: ReadonlyArray<{ hue: number; name: string }> = [
  { hue: 250, name: '파랑' }, { hue: 165, name: '청록' }, { hue: 35, name: '산호' }, { hue: 300, name: '보라' },
  { hue: 215, name: '하늘' }, { hue: 75, name: '호박' }, { hue: 350, name: '장미' }, { hue: 140, name: '초록' },
  { hue: 275, name: '남색' }, { hue: 185, name: '옥색' }
]

const SCHEMES: readonly ProjectColorScheme[] = ['harmony', 'analogous', 'uniform']
const ANALOGOUS_SPREAD = 45
// A palette hue this close to a picked one is left to the picked project
const NEAR_PICKED = 25
const MAX_MANUAL = 200

const wrap = (hue: number) => Math.round(((hue % 360) + 360) % 360) % 360
export const hueDistance = (a: number, b: number) => { const gap = Math.abs(wrap(a) - wrap(b)); return Math.min(gap, 360 - gap) }
const validHue = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 359

export function parseHexColor(text: string): HexColor | undefined {
  const digits = text.trim().replace(/^#/, '').toUpperCase()
  if (/^[0-9A-F]{6}$/.test(digits)) return `#${digits}`
  if (/^[0-9A-F]{3}$/.test(digits)) return `#${[...digits].map(digit => digit.repeat(2)).join('')}`
}

export const validRgbChannel = (channel: string) => /^\d{1,3}$/.test(channel) && Number(channel) <= 255

export function parseRgbColor(channels: readonly string[]): HexColor | undefined {
  if (channels.length !== 3 || !channels.every(validRgbChannel)) return
  return `#${channels.map(channel => Number(channel).toString(16).padStart(2, '0')).join('').toUpperCase()}`
}

export function rgbChannels(hex: HexColor): [number, number, number] {
  return [1, 3, 5].map(offset => Number.parseInt(hex.slice(offset, offset + 2), 16)) as [number, number, number]
}

// Convert sRGB to OKLab for the hue slider and the spacing of the automatic palette.
function hexColorHue(hex: HexColor): number {
  const [r, g, b] = rgbChannels(hex).map(channel => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  if (r === g && g === b) return 0
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s
  const labB = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
  return wrap(Math.atan2(labB, a) * 180 / Math.PI)
}

export function projectColor(value: ProjectColorValue): ProjectColor {
  return typeof value === 'number' ? { hue: value, css: `oklch(66% 0.14 ${value})` } : { hue: hexColorHue(value), css: value }
}

function storedColor(value: unknown): ProjectColorValue | undefined {
  return validHue(value) ? value : typeof value === 'string' ? parseHexColor(value) : undefined
}

function harmonyHues(count: number, picked: number[]): number[] {
  const free = HARMONY_PALETTE.map(entry => entry.hue).filter(hue => picked.every(other => hueDistance(hue, other) >= NEAR_PICKED))
  const palette = free.length >= count ? free : HARMONY_PALETTE.map(entry => entry.hue)
  return Array.from({ length: count }, (_, index) => palette[index % palette.length])
}

// Evenly within ±45° of the base, handed out from both ends inwards so neighbours are as far apart as the band allows
function analogousHues(count: number, base: number): number[] {
  if (count <= 1) return count ? [wrap(base)] : []
  const step = (ANALOGOUS_SPREAD * 2) / (count - 1)
  const positions = Array.from({ length: count }, (_, index) => base - ANALOGOUS_SPREAD + index * step)
  const order: number[] = []
  for (let low = 0, high = count - 1; low <= high; low++, high--) {
    order.push(low)
    if (high !== low) order.push(high)
  }
  return order.map(index => wrap(positions[index]))
}

/** The colour of each project, in the order the sidebar shows them */
export function assignProjectColors(keys: readonly string[], settings: ProjectColorSettings): Record<string, ProjectColor> {
  const manual = new Map(Object.entries(settings.manual).map(([key, value]) => [key, projectColor(value)]))
  const automatic = keys.filter(key => !manual.has(key))
  const base = projectColor(settings.baseColor ?? settings.baseHue)
  const hues = settings.scheme === 'uniform' ? automatic.map(() => base.hue)
    : settings.scheme === 'analogous' ? analogousHues(automatic.length, base.hue)
      : harmonyHues(automatic.length, keys.flatMap(key => {
        const color = manual.get(key)
        return color ? [color.hue] : []
      }))
  let index = 0
  return Object.fromEntries(keys.map(key => {
    const picked = manual.get(key)
    if (picked) return [key, picked]
    const hue = hues[index++]
    if (settings.scheme === 'harmony' || !settings.baseColor) return [key, projectColor(hue)]
    return [key, hue === base.hue ? base : { hue, css: `oklch(from ${base.css} l c ${hue})` }]
  }))
}

export function readProjectColors(): ProjectColorSettings {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(PROJECT_COLORS_KEY) ?? 'null')
    if (!data || typeof data !== 'object') return DEFAULT_PROJECT_COLORS
    const { scheme, baseHue, baseColor, manual } = data as Partial<ProjectColorSettings>
    const exactBase = typeof baseColor === 'string' ? parseHexColor(baseColor) : undefined
    const entries = manual && typeof manual === 'object' ? Object.entries(manual) : []
    return {
      scheme: SCHEMES.includes(scheme as ProjectColorScheme) ? scheme as ProjectColorScheme : DEFAULT_PROJECT_COLORS.scheme,
      baseHue: exactBase ? hexColorHue(exactBase) : validHue(baseHue) ? baseHue : DEFAULT_PROJECT_COLORS.baseHue,
      ...(exactBase && { baseColor: exactBase }),
      manual: Object.fromEntries(entries.flatMap(([key, value]) => {
        const color = storedColor(value)
        return key.length > 0 && key.length <= 4096 && color !== undefined ? [[key, color]] : []
      }).slice(0, MAX_MANUAL))
    }
  } catch {
    return DEFAULT_PROJECT_COLORS
  }
}

/** Saves and tells the other readers; false when it could not be stored */
export function writeProjectColors(settings: ProjectColorSettings): boolean {
  try {
    localStorage.setItem(PROJECT_COLORS_KEY, JSON.stringify(settings))
  } catch {
    return false
  }
  window.dispatchEvent(new Event(PROJECT_COLORS_EVENT))
  return true
}
