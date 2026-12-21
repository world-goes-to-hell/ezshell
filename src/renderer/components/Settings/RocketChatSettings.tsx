import { useEffect, useState, type FormEvent } from 'react'
import { RiChat3Line } from 'react-icons/ri'
import { confirmDialog } from '../../stores/confirmStore'
import type { RocketChatSettings as SavedSettings, RocketChatSettingsInput } from '../../types'

const empty: RocketChatSettingsInput = { enabled: false, baseUrl: '', userId: '', token: '', preface: null }

export function RocketChatSettings() {
  const [saved, setSaved] = useState<SavedSettings | null>(null)
  const [form, setForm] = useState<RocketChatSettingsInput>(empty)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [needsToken, setNeedsToken] = useState(false)

  function show(value: SavedSettings) {
    setSaved(value)
    setForm({ enabled: value.enabled, baseUrl: value.baseUrl, userId: value.userId, token: '', preface: value.preface })
  }

  useEffect(() => {
    let mounted = true
    window.electronAPI.rocketChatSettingsGet().then(value => {
      if (!mounted) return
      if ('error' in value) setError(value.error)
      else show(value)
    }).catch(() => { if (mounted) setError('로켓챗 설정을 불러오지 못했습니다.') })
    const off = window.electronAPI.onRocketChatUnread(value => setNeedsToken(value.needsToken === true))
    return () => { mounted = false; off() }
  }, [])

  async function save(next: RocketChatSettingsInput) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await window.electronAPI.rocketChatSettingsSave(next)
      if (!result.success) {
        setError(result.error)
        return
      }
      setNeedsToken(false)
      setNotice(result.username ? result.username + ' 계정 연결을 확인했습니다.' : '로켓챗 설정을 저장했습니다.')
      const value = await window.electronAPI.rocketChatSettingsGet()
      if (!('error' in value)) show(value)
    } catch {
      setError('로켓챗 설정을 저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  function toggle(enabled: boolean) {
    if (!enabled && saved?.enabled) {
      void save({ enabled: false, baseUrl: saved.baseUrl, userId: saved.userId, preface: saved.preface })
    } else {
      setForm(previous => ({ ...previous, enabled }))
    }
  }

  async function clear() {
    if (!await confirmDialog({ title: '로켓챗 설정 삭제', message: '저장한 연결 설정과 토큰을 삭제할까요?', confirmLabel: '삭제' })) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await window.electronAPI.rocketChatSettingsClear()
      if (!result.success) setError(result.error)
      else {
        setNeedsToken(false)
        setNotice('로켓챗 설정을 삭제했습니다.')
        const value = await window.electronAPI.rocketChatSettingsGet()
        if (!('error' in value)) show(value)
      }
    } catch {
      setError('로켓챗 설정을 삭제하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void save(form)
  }
  return (
    <section className="settings-section rocketchat-settings">
      <h3 className="settings-section-title"><RiChat3Line size={18} aria-hidden="true" />로켓챗</h3>
      <p className="settings-section-desc">입력한 내용은 하단의 <strong>{form.enabled ? '연결 확인 및 저장' : '저장'}</strong>을 눌러야 적용됩니다. 사용 중인 로켓챗을 끄면 즉시 연결이 해제됩니다.</p>
      <p className="settings-section-desc">로켓챗 프로필의 Personal Access Tokens에서 토큰을 만드세요.</p>
      {needsToken && <p role="alert">토큰을 확인해 주세요.</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <form onSubmit={submit} autoComplete="off">
        <fieldset disabled={busy || !saved} className="rocketchat-fields">
          <label className="checkbox-label">
            <input type="checkbox" role="switch" checked={form.enabled} onChange={event => toggle(event.target.checked)} />
            로켓챗 사용
          </label>
          <label className="form-group">
            <span>서버 주소</span>
            <input type="url" value={form.baseUrl} maxLength={2048} required spellCheck={false}
              onChange={event => setForm({ ...form, baseUrl: event.target.value })} />
          </label>
          <label className="form-group">
            <span>유저 ID</span>
            <input value={form.userId} maxLength={64} required spellCheck={false}
              onChange={event => setForm({ ...form, userId: event.target.value })} />
          </label>
          <label className="form-group">
            <span>개인 액세스 토큰</span>
            <input type="password" autoComplete="new-password" value={form.token ?? ''} maxLength={4096} spellCheck={false}
              placeholder={saved?.hasToken ? '저장된 토큰 사용' : undefined}
              onChange={event => setForm({ ...form, token: event.target.value })} />
          </label>
          <label className="form-group">
            <span>머리말</span>
            <textarea rows={5} maxLength={2000} value={form.preface ?? ''} placeholder="기본 머리말을 사용합니다"
              onChange={event => setForm({ ...form, preface: event.target.value })} />
          </label>
          <button type="button" className="btn-secondary" onClick={() => setForm({ ...form, preface: null })}>기본 머리말로 되돌리기</button>
          <div className="modal-actions">
            {(saved?.baseUrl || saved?.hasToken || saved?.enabled) &&
              <button type="button" className="btn-secondary modal-btn" onClick={() => void clear()}>삭제</button>}
            <button type="submit" className="btn-primary modal-btn">
              {busy ? '처리 중…' : form.enabled ? '연결 확인 및 저장' : '저장'}
            </button>
          </div>
        </fieldset>
      </form>
    </section>
  )
}
