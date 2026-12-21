import { expect, it } from 'vitest'
import { connectionSummary } from './remoteConnection'

const missing = { enabled: true, isRunning: false, hasTailscale: false, error: '주소 오류' }

it('reports one actionable address error only when enabled and clears it after retry', () => {
  expect(connectionSummary({ ...missing, enabled: false })).toEqual({ stateText: '꺼짐', problem: null })
  expect(connectionSummary(missing)).toEqual({ stateText: '연결 실패', problem: expect.stringContaining('Tailscale') })
  expect(connectionSummary({ ...missing, hasTailscale: true }).problem).toBe('주소 오류')
  expect(connectionSummary({ ...missing, hasTailscale: true, isRunning: true })).toEqual({ stateText: '접속 가능', problem: null })
})

it('keeps ngrok independent of Tailscale and suppresses manual retry during automatic recovery', () => {
  const tunnel = { ...missing, mode: 'ngrok' as const, error: '토큰 오류' }
  expect(connectionSummary(tunnel).problem).toBe('토큰 오류')
  expect(connectionSummary(tunnel, true)).toEqual({ stateText: '다시 연결 중', problem: null })
  expect(connectionSummary({ ...tunnel, isRunning: true }).stateText).toBe('인터넷 공개')
})
