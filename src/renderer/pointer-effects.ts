import {
  addClick, createEffectState, drawFrame, effectiveEffects, needsFrame, type EffectConfig
} from './lib/pointerEffects'
import { addDesktopMove, createFillTrack, resetFill } from './lib/pointerFill'
import type { DesktopPointerConfig, DesktopPointerFrame } from './lib/pointerDesktop'
import { createPointerFrameLoop, sizePointerCanvas } from './lib/pointerFrameLoop'
import { ghostCursor } from './lib/pointerImages'

declare global {
  interface Window {
    pointerEffectsOverlay?: { onFrame(callback: (packet: DesktopPointerFrame) => void): () => void }
  }
}

const canvas = document.querySelector('canvas')!
const context = canvas.getContext('2d')!
let state = createEffectState()
// The positions before the newest, to fill the points between them (main reads one about every 16ms)
const track = createFillTrack()
let prefs: DesktopPointerConfig | undefined
let config: EffectConfig | undefined
function release() {
  loop.stop()
  canvas.width = canvas.height = 0
}

function clear() {
  state = createEffectState()
  resetFill(track)
  release()
}

const loop = createPointerFrameLoop((time, elapsed) => {
  if (!config) return false
  const width = window.innerWidth
  const height = window.innerHeight
  sizePointerCanvas(context, width, height, window.devicePixelRatio || 1)
  drawFrame(context, state, width, height, time, elapsed, config)
  if (needsFrame(state, config)) return true
  if (!state.spot.visible) release()
  return false
})

function wake() {
  if (!config || (!state.spot.visible && !needsFrame(state, config))) return
  loop.wake()
}

window.pointerEffectsOverlay?.onFrame(packet => {
  switch (packet.type) {
    case 'config': {
      prefs = packet.config
      const { move, click, reduced, dark, ink, moveLevel, clickLevel } = prefs
      config = { ...effectiveEffects(move, click, reduced), reduced, dark, ink, moveLevel, clickLevel,
        moveOnTerminal: true, clickOnTerminal: true }
      clear()
      break
    }
    case 'clear':
      clear()
      break
    case 'leave':
      // Finish old particles on this monitor and hide its spotlight immediately.
      state.spot.a = 0
      state.spot.visible = false
      state.lastX = state.lastY = -99
      resetFill(track)
      if (!state.move.length && !state.click.length) release()
      break
    case 'move':
      if (config && prefs) {
        const { set, size } = prefs
        addDesktopMove(state, track, config.move, packet.x, packet.y, performance.now(), config.moveLevel, config.ink, config.dark,
          config.move === 'ghost' ? () => ghostCursor(set, 'default', set === 'system' ? 32 : size) : undefined)
        wake()
      }
      break
    case 'press':
      if (config) {
        addClick(state, config.click, packet.x, packet.y, performance.now(), config.clickLevel, config.ink, config.dark)
        wake()
      }
      break
  }
})

window.addEventListener('resize', wake)
document.addEventListener('visibilitychange', () => { if (document.hidden) clear() })
