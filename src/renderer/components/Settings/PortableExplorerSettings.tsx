// 설정 > 터미널: the Explorer right-click item for a portable copy (src/portableExplorerMenu.js). The installed app
// gets its own from the installer, so this shows only when main says the app runs from the portable file.
import { useEffect, useState } from 'react'
import { RiFolderOpenLine } from 'react-icons/ri'
import type { PortableExplorerMenuResult } from '../../types'

type Shown = { portable: boolean; registered: boolean; current: boolean }

export function PortableExplorerSettings() {
  const [state, setState] = useState<Shown | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const apply = (result: PortableExplorerMenuResult | undefined) => {
    if (!result) return
    if (result.success) {
      setState({ portable: result.portable, registered: result.registered, current: result.current })
      setError(null)
    } else setError(result.error)
  }
  useEffect(() => {
    let active = true
    void window.electronAPI.portableExplorerMenuStatus?.().then(result => { if (active) apply(result) }, () => {})
    return () => { active = false }
  }, [])
  if (!state?.portable) return null
  const set = async (enabled: boolean) => {
    setBusy(true)
    try {
      apply(await window.electronAPI.portableExplorerMenuSet?.(enabled))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="settings-section portable-explorer-settings">
      <h3 className="settings-section-title">
        <RiFolderOpenLine size={18} />
        탐색기 우클릭 메뉴 (포터블)
      </h3>
      <p className="settings-section-desc">
        파일 탐색기에서 파일을 우클릭하면 <b>ezShell로 열기 (포터블)</b> 이 나오게 합니다. 설치형은 설치할 때 같은 메뉴가 생깁니다.
        이 Windows 사용자에게만 등록되고, 포터블 파일을 옮기면 다음 실행 때 새 위치로 바뀝니다. 포터블 파일을 지우기 전에 해제해 주세요.
      </p>
      <div className="portable-explorer-actions">
        <span role="status" className="portable-explorer-state">
          {state.registered ? (state.current ? '등록됨' : '등록됨 · 다른 위치의 포터블 파일') : '등록 안 됨'}
        </span>
        {state.registered
          ? <button type="button" className="btn-secondary" disabled={busy} onClick={() => void set(false)}>해제</button>
          : <button type="button" className="btn-primary" disabled={busy} onClick={() => void set(true)}>등록</button>}
        {state.registered && !state.current && (
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => void set(true)}>이 파일로 다시 등록</button>
        )}
      </div>
      {error && <p className="settings-section-desc" role="alert">{error}</p>}
    </section>
  )
}
