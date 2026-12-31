import { create } from 'zustand'
import type { VoiceInputStatus } from '../types'

/** The speech model on this PC. Null until main answered, or where voice input is not available. */
export const useVoiceInputStore = create<{ status: VoiceInputStatus | null }>(() => ({ status: null }))

let watching = false
export function watchVoiceInput(): void {
  const api = window.electronAPI
  if (!api.voiceInputStatus) return
  if (!watching) {
    watching = true
    api.onVoiceInputChanged?.(status => useVoiceInputStore.setState({ status }))
  }
  // Asked each time a chat or the settings open: main reports no change while the app is locked
  void refreshVoiceInput()
}

export async function refreshVoiceInput(): Promise<void> {
  const result = await window.electronAPI.voiceInputStatus?.().catch(() => null)
  if (result?.ok) {
    const { state, received, size, error } = result
    useVoiceInputStore.setState({ status: { state, received, size, error } })
  }
}

export const megabytes = (bytes: number) => Math.round(bytes / 1024 / 1024).toLocaleString('ko-KR') + 'MB'
