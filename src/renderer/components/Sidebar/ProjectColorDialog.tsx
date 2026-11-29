import * as Dialog from '@radix-ui/react-dialog'
import { RiPaletteLine } from 'react-icons/ri'
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { useProjectColors } from '../../hooks/useProjectColors'
import {
  HARMONY_PALETTE, parseHexColor, parseRgbColor, projectColor, rgbChannels, validRgbChannel, writeProjectColors,
  type HexColor, type ProjectColor, type ProjectColorScheme, type ProjectColorSettings, type ProjectColorValue
} from '../../lib/localProjectColors'

// A local work card's colour (docs/plan/2026-11-27-local-project-colors.md): this project's own colour, and
// how the others are coloured. Every choice is saved and shown at once.

const SCHEMES: ReadonlyArray<{ value: ProjectColorScheme; label: string; detail: string }> = [
  { value: 'harmony', label: '조화로운 여러 색', detail: '어울리게 고른 10색을 작업 순서대로' },
  { value: 'analogous', label: '비슷한 계열', detail: '기준 색 둘레의 가까운 색들로' },
  { value: 'uniform', label: '모두 같은 색', detail: '모든 작업에 기준 색 하나' }
]

function swatchHex(css: string): HexColor {
  const exact = parseHexColor(css)
  if (exact) return exact
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const context = canvas.getContext('2d')!
  context.fillStyle = css
  context.fillRect(0, 0, 1, 1)
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data
  return `#${[red, green, blue].map(channel => channel.toString(16).padStart(2, '0')).join('').toUpperCase()}`
}

type ColorDraft = { forColor: string } & ({ input: 'hex'; value: string } | { input: 'rgb'; channels: string[] })
const CHANNELS = ['R', 'G', 'B'] as const

function ColorCodes({ color, label, onPick }: { color: ProjectColor; label: string; onPick: (value: HexColor) => void }) {
  const hex = useMemo(() => swatchHex(color.css), [color.css])
  const [draft, setDraft] = useState<ColorDraft | null>(null)
  const active = draft?.forColor === color.css ? draft : null
  const channels = active?.input === 'rgb' ? active.channels : rgbChannels(hex).map(String)
  const hexText = active?.input === 'hex' ? active.value : hex
  const rgbInvalid = active?.input === 'rgb' && !parseRgbColor(channels)
  const hexInvalid = active?.input === 'hex' && !parseHexColor(hexText)

  const changeChannel = (index: number, value: string) => {
    const next = channels.map((channel, position) => position === index ? value : channel)
    const parsed = parseRgbColor(next)
    setDraft({ input: 'rgb', channels: next, forColor: parsed ?? color.css })
    if (parsed) onPick(parsed)
  }
  const changeHex = (value: string) => {
    const parsed = value.trim().replace(/^#/, '').length === 6 ? parseHexColor(value) : undefined
    setDraft({ input: 'hex', value, forColor: parsed ?? color.css })
    if (parsed) onPick(parsed)
  }
  const finishHex = () => {
    if (active?.input !== 'hex') return
    const parsed = parseHexColor(hexText)
    if (!parsed) return
    setDraft(null)
    if (parsed !== color.css) onPick(parsed)
  }

  return <div className="project-color-codes">
    <div className="project-color-fields">
      {CHANNELS.map((channel, index) => <label key={channel}>
        <span>{channel}</span>
        <input type="text" inputMode="numeric" maxLength={3} aria-label={`${label} ${channel}`}
          aria-invalid={!validRgbChannel(channels[index]) || undefined}
          value={channels[index]} onChange={event => changeChannel(index, event.target.value)}
          onBlur={() => { if (!rgbInvalid && active?.input === 'rgb') setDraft(null) }} />
      </label>)}
      <label>
        <span>HEX</span>
        <input type="text" aria-label={`${label} HEX`} aria-invalid={hexInvalid || undefined} spellCheck={false}
          value={hexText} onChange={event => changeHex(event.target.value)} onBlur={finishHex}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }} />
      </label>
    </div>
    {(rgbInvalid || hexInvalid) && <span className="project-color-input-error" role="status">
      {rgbInvalid ? 'RGB는 0~255의 정수로 입력하세요.' : 'HEX는 #RGB 또는 #RRGGBB 형식으로 입력하세요.'}
    </span>}
  </div>
}

function ColorPicker({ color, label, onPick }: { color: ProjectColor; label: string; onPick: (value: ProjectColorValue) => void }) {
  return (
    <div className="project-color-picker">
      <div className="project-color-swatches" role="group" aria-label={label}>
        {HARMONY_PALETTE.map(entry => {
          const swatch = projectColor(entry.hue).css
          return <button key={entry.hue} type="button" className="project-color-swatch" title={entry.name} aria-label={entry.name}
            aria-pressed={swatch === color.css} style={{ '--swatch': swatch } as CSSProperties} onClick={() => onPick(entry.hue)} />
        })}
      </div>
      <input type="range" className="project-color-slider" min={0} max={359} step={1} value={color.hue} aria-label={`${label} 색상`}
        onChange={event => onPick(Number(event.target.value))} />
      <ColorCodes color={color} label={label} onPick={onPick} />
    </div>
  )
}

function ProjectColorsPreview({ source, folder }: { source: RefObject<HTMLUListElement | null>; folder: string }) {
  const viewport = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const tree = source.current
    const target = viewport.current
    if (!tree || !target) return
    // Mirror the rendered cards so branch, worktree, terminal and run rows match the sidebar.
    // The copy is inert and detached from React handlers, with document IDs belonging to the original.
    const mirror = () => {
      const copy = tree.cloneNode(true) as HTMLUListElement
      copy.inert = true
      for (const element of copy.querySelectorAll('[id]')) element.removeAttribute('id')
      target.replaceChildren(copy)
    }
    mirror()
    const card = Array.from(target.querySelectorAll<HTMLElement>('[data-project-folder]')).find(item => item.dataset.projectFolder === folder)
    if (card && card.getBoundingClientRect().bottom > target.getBoundingClientRect().bottom) {
      target.scrollTop = card.getBoundingClientRect().top - target.getBoundingClientRect().top
    }
    const observer = new MutationObserver(mirror)
    observer.observe(tree, { attributes: true, childList: true, characterData: true, subtree: true })
    return () => observer.disconnect()
  }, [source, folder])

  return <aside className="project-color-panel" aria-label="로컬 작업 미리보기">
    <h3>로컬 작업 미리보기</h3>
    <div className="project-color-panel-scroll" ref={viewport} tabIndex={0} role="region" aria-label="미리보기 목록" />
  </aside>
}

export function ProjectColorDialog({ projectKey, folder, name, color, source, onClose }: {
  projectKey: string
  folder: string
  name: string
  color: ProjectColor
  source: RefObject<HTMLUListElement | null>
  onClose: () => void
}) {
  const settings = useProjectColors()
  const own = settings.manual[projectKey]
  const save = (next: ProjectColorSettings) => writeProjectColors(next)
  const pickOwn = (value: ProjectColorValue) => save({ ...settings, manual: { ...settings.manual, [projectKey]: value } })
  const pickBase = (value: ProjectColorValue) => save({
    ...settings, baseHue: projectColor(value).hue, baseColor: typeof value === 'string' ? value : undefined
  })
  const clearOwn = () => save({ ...settings, manual: Object.fromEntries(Object.entries(settings.manual).filter(([key]) => key !== projectKey)) })
  const pickedCount = Object.keys(settings.manual).length

  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        {/* Focus waits for the user: the first swatch focused at open looked like the chosen colour */}
        <Dialog.Content className="modal-content project-color-dialog" aria-describedby={undefined}
          onOpenAutoFocus={event => event.preventDefault()}>
          <Dialog.Title className="modal-title">
            <RiPaletteLine size={18} aria-hidden="true" /> 색상
            <span className="project-color-project-name" title={name}>{name}</span>
          </Dialog.Title>

          <div className="project-color-layout">
            <div className="project-color-controls">
              <section className="project-color-section" aria-label="이 작업">
                <div className="project-color-heading">
                  <h3>이 작업</h3>
                  <span className="project-color-state">{own === undefined ? '자동' : '직접 고른 색'}</span>
                </div>
                <ColorPicker color={color} label="이 작업" onPick={pickOwn} />
                <button type="button" className="btn-secondary modal-btn project-color-auto" disabled={own === undefined} onClick={clearOwn}>자동으로</button>
              </section>

              <section className="project-color-section" aria-label="모든 작업">
                <h3>모든 작업</h3>
                <div className="project-color-schemes" role="radiogroup" aria-label="자동 색 방식">
                  {SCHEMES.map(scheme => (
                    <label key={scheme.value} className="project-color-scheme" data-scheme={scheme.value}>
                      <input type="radio" name="project-color-scheme" checked={settings.scheme === scheme.value}
                        onChange={() => save({ ...settings, scheme: scheme.value })} />
                      <span><strong>{scheme.label}</strong><small>{scheme.detail}</small></span>
                    </label>
                  ))}
                </div>
                {settings.scheme !== 'harmony' && (
                  <div className="project-color-base">
                    <span>기준 색</span>
                    <ColorPicker color={projectColor(settings.baseColor ?? settings.baseHue)} label="기준" onPick={pickBase} />
                  </div>
                )}
                <button type="button" className="btn-secondary modal-btn" disabled={pickedCount === 0}
                  onClick={() => save({ ...settings, manual: {} })}>직접 고른 색 모두 지우기{pickedCount ? ` (${pickedCount})` : ''}</button>
              </section>
            </div>
            <ProjectColorsPreview source={source} folder={folder} />
          </div>

          <div className="modal-actions">
            <Dialog.Close type="button" className="btn-primary modal-btn">닫기</Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
