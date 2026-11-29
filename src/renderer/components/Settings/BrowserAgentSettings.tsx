import { useEffect, useState } from 'react'
import { RiShieldKeyholeLine } from 'react-icons/ri'

export function BrowserAgentSettings() {
  const [origins, setOrigins] = useState<string[] | null>(null)
  const [removing, setRemoving] = useState<ReadonlySet<string>>(() => new Set())
  const [error, setError] = useState('')
  useEffect(() => {
    let mounted = true
    let request = 0
    const load = async () => {
      const current = ++request
      try {
        const list = await window.electronAPI.browserAgentOrigins()
        if (mounted && current === request) {
          setOrigins(list.slice().sort())
          setError('')
        }
      } catch {
        if (mounted && current === request) setError('늘 허락한 사이트를 불러오지 못했습니다.')
      }
    }
    const off = window.electronAPI.onBrowserAgentPermissionClosed(() => void load())
    void load()
    return () => { mounted = false; off() }
  }, [])

  async function forget(origin: string) {
    setRemoving(current => new Set(current).add(origin))
    setError('')
    try {
      const result = await window.electronAPI.browserAgentForgetOrigin({ origin })
      if (result.success) setOrigins(current => current?.filter(item => item !== origin) ?? null)
      else setError(result.error)
    } catch {
      setError('사이트의 허락을 지우지 못했습니다.')
    } finally {
      setRemoving(current => {
        const next = new Set(current)
        next.delete(origin)
        return next
      })
    }
  }

  return <section className="settings-section browser-agent-settings">
    <h3 className="settings-section-title"><RiShieldKeyholeLine size={18} aria-hidden="true" />늘 허락한 사이트</h3>
    <p className="settings-section-desc">허락을 지우면 에이전트가 이 사이트를 사용할 때 다시 묻습니다.</p>
    {error && <p className="browser-agent-permission-error" role="alert">{error}</p>}
    {origins === null && !error && <p className="settings-section-desc" role="status">불러오는 중…</p>}
    {origins?.length === 0 && <p className="settings-section-desc">늘 허락한 사이트가 없습니다.</p>}
    {!!origins?.length && <ul className="browser-agent-origins">
      {origins.map(origin => <li key={origin}>
        <code dir="ltr">{origin}</code>
        <button type="button" className="btn-secondary" aria-label={`${origin} 허락 지우기`}
          disabled={removing.has(origin)} onClick={() => void forget(origin)}>지우기</button>
      </li>)}
    </ul>}
  </section>
}
