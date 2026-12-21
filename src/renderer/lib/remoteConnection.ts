interface Connection {
  enabled: boolean
  isRunning: boolean
  hasTailscale: boolean
  error: string | null
  mode?: 'tailnet' | 'ngrok'
}

export function connectionSummary(status: Connection, reconnecting = false) {
  const tunnel = status.mode === 'ngrok'
  if (!status.enabled) return { stateText: '꺼짐', problem: null }
  if (tunnel && reconnecting) return { stateText: '다시 연결 중', problem: null }
  if (status.isRunning) {
    return { stateText: tunnel ? '인터넷 공개' : status.mode ? '켜짐' : '접속 가능', problem: null }
  }
  let problem = status.error
  if (!tunnel && !status.hasTailscale) {
    problem = status.mode
      ? 'Tailscale에 로그인하거나 연결 방식을 ngrok으로 바꾸세요.'
      : 'Tailscale 주소를 찾지 못했습니다. Tailscale에 로그인한 뒤 다시 시도하세요.'
  }
  return { stateText: problem ? '연결 실패' : '연결 준비 중', problem }
}
