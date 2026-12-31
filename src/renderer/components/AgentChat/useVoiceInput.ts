// Speaking into a chat's text box: record, turn each part into text, put it at the caret. Never sends.
import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { microphoneProblem, openVoiceCapture, type VoiceCapture } from '../../lib/voiceCapture'
import { createVoiceSegments, FRAMES_PER_SECOND, frameLevel, insertSpoken, VOICE_SAMPLE_RATE } from '../../lib/voiceSegments'
import { toast } from '../../stores/toastStore'
import { refreshVoiceInput, useVoiceInputStore, watchVoiceInput } from '../../stores/voiceInputStore'

const MAX_FRAMES = 10 * 60 * FRAMES_PER_SECOND
const QUIET_FRAMES = 60 * FRAMES_PER_SECOND

type Phase = 'idle' | 'starting' | 'listening' | 'finishing'
interface Recording { stop: (keep: boolean) => void }
/** Main said why, in words for the user */
class VoiceRefusal extends Error {}

// One microphone, one recording: starting in another chat finishes this one
let current: Recording | null = null

export function useVoiceInput(boxRef: RefObject<HTMLTextAreaElement | null>, place: (text: string, caret: number) => void, maxLength?: number) {
  const status = useVoiceInputStore(state => state.status)
  const [phase, setPhase] = useState<Phase>('idle')
  const [seconds, setSeconds] = useState(0)
  const [setup, setSetup] = useState(false)
  const recording = useRef<Recording | null>(null)
  const meterRef = useRef<HTMLButtonElement>(null)
  useEffect(watchVoiceInput, [])
  useEffect(() => () => recording.current?.stop(false), [])

  const insert = useEffectEvent((spoken: string) => {
    const box = boxRef.current
    if (!box) return
    const { text, caret } = insertSpoken(box.value, box.selectionStart, box.selectionEnd, spoken, maxLength)
    box.value = text
    box.setSelectionRange(caret, caret)
    place(text, caret)
  })

  async function start() {
    const api = window.electronAPI
    if (recording.current || !api.voiceInputTranscribe || !api.voiceInputPrepare) return
    current?.stop(true)
    boxRef.current?.focus({ preventScroll: true })
    const segments = createVoiceSegments()
    let capture: VoiceCapture | null = null
    let frames = 0
    let lastHeard = 0
    let pending = 0
    let heard = false
    let failed = false
    let over = false
    let dropped = false
    let texts = Promise.resolve()

    const transcribe = (audio: Float32Array) => {
      const spokenAt = frames
      pending++
      // One part at a time: a slow PC keeps the rest here, and a dropped recording never sends it
      texts = texts.then(async () => {
        if (dropped) return
        const result = await api.voiceInputTranscribe!(audio).catch(() => ({ ok: false as const, error: '음성 인식을 실행할 수 없습니다.' }))
        pending--
        if (dropped) return
        if (result.ok) {
          if (!result.text) return
          heard = true
          lastHeard = spokenAt
          insert(result.text)
        } else if (!('cancelled' in result) && !failed) {
          failed = true
          toast.error('말한 내용 일부를 넣지 못했습니다', result.error)
          mine.stop(true)
        }
      })
    }
    const mine: Recording = {
      stop(keep) {
        if (!keep) {
          dropped = true
          if (recording.current === mine) recording.current = null
        }
        if (!keep) capture?.close()
        if (over) {
          if (!keep) setPhase('idle')
          return
        }
        over = true
        meterRef.current?.style.removeProperty('--voice-level')
        if (current === mine) current = null
        setPhase(keep ? 'finishing' : 'idle')
        if (!keep) return
        void Promise.resolve(capture?.drain()).then(async () => {
          capture?.close()
          const rest = dropped ? null : segments.flush()
          if (rest && rest.length >= VOICE_SAMPLE_RATE / FRAMES_PER_SECOND) transcribe(rest)
          await texts
          if (recording.current === mine) recording.current = null
          if (dropped) return
          setPhase('idle')
          if (!heard && !failed && frames) toast.info('들린 말이 없습니다', '마이크가 켜져 있는지, 설정 → 터미널 → 음성 입력에서 고른 마이크가 맞는지 확인해 주세요.')
        })
      }
    }
    recording.current = mine
    current = mine
    setSeconds(0)
    setPhase('starting')
    try {
      const ready = await api.voiceInputPrepare()
      if (!ready.ok) throw new VoiceRefusal(ready.error)
      if (over) return
      const opened = await openVoiceCapture(frame => {
        if (dropped) return
        frames++
        meterRef.current?.style.setProperty('--voice-level', String(Math.min(1, frameLevel(frame) * 8)))
        if (frames % FRAMES_PER_SECOND === 0) setSeconds(frames / FRAMES_PER_SECOND)
        const part = segments.push(frame)
        if (part) transcribe(part)
        if (over) return
        // Not left on by accident: out of sight, long silence, or very long
        if (frames >= MAX_FRAMES || (!pending && frames - lastHeard >= QUIET_FRAMES)
          || !boxRef.current?.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true })) mine.stop(true)
      }, () => {
        toast.info('마이크 연결이 끊겼습니다', '지금까지 한 말만 넣습니다.')
        mine.stop(true)
      })
      if (over) opened.close()
      else {
        capture = opened
        setPhase('listening')
      }
    } catch (error) {
      if (over) return
      mine.stop(false)
      toast.error('마이크를 켜지 못했습니다', error instanceof VoiceRefusal ? error.message : microphoneProblem(error))
      void refreshVoiceInput()
    }
  }

  // The button and the line go away or turn off when pressed: the keys belong to the text box again
  const stop = (keep: boolean) => {
    recording.current?.stop(keep)
    boxRef.current?.focus({ preventScroll: true })
  }
  const active = phase === 'starting' || phase === 'listening'
  return {
    available: status !== null, status, phase, active, seconds, meterRef,
    busy: phase !== 'idle',
    setupOpen: setup && status !== null && status.state !== 'ready',
    closeSetup: () => setSetup(false),
    toggle() {
      if (active) stop(true)
      else if (phase === 'idle' && status?.state === 'ready') void start()
      else if (phase === 'idle') setSetup(open => !open)
    },
    cancel: () => stop(false),
    /** Escape anywhere in the chat drops the recording, before it can mean "stop the agent" */
    onEscape(event: KeyboardEvent<HTMLElement>): boolean {
      if (phase === 'idle' || event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return false
      event.preventDefault()
      event.stopPropagation()
      stop(false)
      return true
    },
    /** Enter ends the recording instead of sending, Escape drops it. True when the key was taken. */
    onKeyDown(event: KeyboardEvent<HTMLElement>): boolean {
      if (phase === 'idle' || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
      if (event.key !== 'Enter' && event.key !== 'Escape') return false
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) recording.current?.stop(event.key === 'Enter')
      return true
    }
  }
}

export type VoiceInput = ReturnType<typeof useVoiceInput>
