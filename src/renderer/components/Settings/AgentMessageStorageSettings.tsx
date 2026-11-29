// Settings > MCP > 에이전트 메시지: how many agent messages are kept on this PC and for how long, and removing them
// (docs/plan/2026-11-29-agent-message-storage.md, src/ipc/agentMessageStore.js)
import { useEffect, useId, useState, type KeyboardEvent } from 'react'
import type { AgentMessageStorageFilter, AgentMessageStorageSettings as StorageSettings, AgentMessageStorageState } from '../../types'
import { confirmDialog } from '../../stores/confirmStore'
import { toast } from '../../stores/toastStore'
import './AgentIdleSettings.css'

const LIMIT = { min: 100, max: 100000 }
const DAYS = { min: 1, max: 3650 }
const DEFAULT_DAYS = 30

const clamp = (value: number, { min, max }: { min: number; max: number }) => Math.min(max, Math.max(min, Math.round(value)))
const countLabel = (count: number) => count.toLocaleString('ko-KR')
const sizeLabel = (state: AgentMessageStorageState) => `${countLabel(state.count)}개 · ${(state.bytes / (1024 * 1024)).toFixed(1)} MB`

/** Local midnight of a date input's value (YYYY-MM-DD) */
function localMidnight(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const time = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime()
  return Number.isFinite(time) ? time : null
}

const blurOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
  if (event.key === 'Enter') {
    event.preventDefault()
    event.currentTarget.blur()
  }
}

export function AgentMessageStorageSettings() {
  const api = window.electronAPI
  const available = typeof api.agentMessageStorage === 'function'
  const [state, setState] = useState<AgentMessageStorageState | null>(null)
  const [failed, setFailed] = useState(false)
  const [limitDraft, setLimitDraft] = useState<string | null>(null)
  const [daysDraft, setDaysDraft] = useState<string | null>(null)
  const [lastDays, setLastDays] = useState(DEFAULT_DAYS)
  const [project, setProject] = useState('')
  const [date, setDate] = useState('')
  const [busy, setBusy] = useState(false)
  const id = useId()

  const take = (next: AgentMessageStorageState | null) => {
    if (!next) {
      setFailed(true)
      return
    }
    setFailed(false)
    setState(next)
    if (next.settings.retentionDays > 0) setLastDays(next.settings.retentionDays)
  }

  useEffect(() => {
    if (!available) return
    let mounted = true
    let timer: number | undefined
    let tries = 0
    // The files are read after the unlock: until then the size is not known yet, so look again shortly
    const load = () => {
      void api.agentMessageStorage!().then(next => {
        if (!mounted) return
        take(next)
        if (next && !next.loaded && ++tries < 10) timer = window.setTimeout(load, 1000)
      }, () => { if (mounted) setFailed(true) })
    }
    load()
    return () => { mounted = false; window.clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available])

  if (!available) return null

  const save = async (next: Partial<StorageSettings>) => {
    try {
      const result = await api.agentMessageStorageSet!(next)
      if (!result) toast.error('메시지 보관 설정을 저장할 수 없습니다.')
      take(result)
    } catch {
      toast.error('메시지 보관 설정을 저장할 수 없습니다.')
    }
  }

  const commitLimit = (value: number) => {
    setLimitDraft(null)
    if (!Number.isFinite(value) || !state) return
    const limit = clamp(value, LIMIT)
    if (limit !== state.settings.limit) void save({ limit })
  }

  const commitDays = (value: number) => {
    setDaysDraft(null)
    if (!Number.isFinite(value) || !state) return
    const retentionDays = clamp(value, DAYS)
    setLastDays(retentionDays)
    if (retentionDays !== state.settings.retentionDays) void save({ retentionDays })
  }

  const remove = async (filter: AgentMessageStorageFilter, title: string) => {
    setBusy(true)
    try {
      const count = await api.agentMessageStorageCount!(filter)
      if (count === null) {
        toast.error('메시지를 지울 수 없습니다.')
        return
      }
      if (count === 0) {
        toast.info('지울 메시지가 없습니다.')
        return
      }
      const confirmed = await confirmDialog({
        title,
        message: `메시지 ${countLabel(count)}개를 지웁니다. 되돌릴 수 없습니다.`,
        confirmLabel: '삭제',
        danger: true
      })
      if (!confirmed) return
      const result = await api.agentMessageStorageRemove!(filter)
      if (!result) {
        toast.error('메시지를 지울 수 없습니다.')
        return
      }
      take(result)
      toast.success(`메시지 ${countLabel(result.removed)}개를 지웠습니다.`)
    } catch {
      toast.error('메시지를 지울 수 없습니다.')
    } finally {
      setBusy(false)
    }
  }

  const settings = state?.settings
  const projects = state?.projects ?? []
  const chosen = projects.find(item => item.key === project) ?? projects[0]
  const before = localMidnight(date)
  const retention = settings ? settings.retentionDays > 0 : false

  return (
    <section className="settings-section mcp-settings-group">
      <h3 className="settings-section-title">메시지 보관</h3>
      <p className="settings-section-desc">
        에이전트 메시지는 이 PC 에 암호화해 보관합니다. 앱을 완전히 껐다 켜면 그 전 메시지는 메시지 창에서 지난 기록으로만 봅니다.
      </p>
      {failed && !state && <p className="settings-section-desc" role="alert">메시지 보관 설정을 불러오지 못했습니다.</p>}
      {!failed && !state && <p className="settings-section-desc" role="status">불러오는 중…</p>}
      {state && settings && <>
        <label className="agent-idle-field">
          <span className="agent-idle-label">보관 개수</span>
          <input className="agent-idle-select" type="number" min={LIMIT.min} max={LIMIT.max} step={1}
            value={limitDraft ?? settings.limit} onChange={event => setLimitDraft(event.target.value)}
            onBlur={event => commitLimit(event.target.valueAsNumber)} onKeyDown={blurOnEnter} />
          <span aria-hidden="true">개</span>
        </label>
        <p className="settings-section-desc">
          {`${countLabel(LIMIT.min)}~${countLabel(LIMIT.max)}개. 넘으면 오래된 메시지부터 지웁니다.`}
        </p>
        <label className="agent-hooks-toggle">
          <input type="checkbox" checked={retention}
            onChange={event => void save({ retentionDays: event.target.checked ? lastDays : 0 })} />
          <span>기간이 지나면 자동 삭제</span>
        </label>
        <label className="agent-idle-field">
          <span className="agent-idle-label">보관 기간</span>
          <input className="agent-idle-select" type="number" min={DAYS.min} max={DAYS.max} step={1} disabled={!retention}
            value={daysDraft ?? (retention ? settings.retentionDays : lastDays)} onChange={event => setDaysDraft(event.target.value)}
            onBlur={event => { if (retention) commitDays(event.target.valueAsNumber); else setDaysDraft(null) }} onKeyDown={blurOnEnter} />
          <span aria-hidden="true">일</span>
        </label>
        <div className="agent-idle-field">
          <span className="agent-idle-label">지금 크기</span>
          <span role="status">{state.loaded ? sizeLabel(state) : '읽는 중…'}</span>
        </div>

        <div className="agent-idle-field">
          <label className="agent-idle-label" htmlFor={`${id}-project`}>프로젝트</label>
          <select id={`${id}-project`} className="agent-idle-select" value={chosen?.key ?? ''} disabled={!chosen}
            onChange={event => setProject(event.target.value)}>
            {!chosen && <option value="">프로젝트 없음</option>}
            {projects.map(item => <option key={item.key} value={item.key} title={item.key}>{`${item.name} (${countLabel(item.count)}개)`}</option>)}
          </select>
          <button type="button" className="btn-secondary" disabled={busy || !chosen}
            onClick={() => chosen && void remove({ project: chosen.key }, `${chosen.name} 메시지 삭제`)}>프로젝트 삭제</button>
        </div>
        <div className="agent-idle-field">
          <label className="agent-idle-label" htmlFor={`${id}-date`}>날짜</label>
          <input id={`${id}-date`} className="agent-idle-select" type="date" value={date} onChange={event => setDate(event.target.value)} />
          <button type="button" className="btn-secondary" disabled={busy || before === null}
            onClick={() => before !== null && void remove({ before }, `${date} 이전 메시지 삭제`)}>이 날짜 이전 삭제</button>
        </div>
        <div className="agent-idle-field">
          <span className="agent-idle-label">전체</span>
          <button type="button" className="btn-secondary" disabled={busy}
            onClick={() => void remove({ all: true }, '메시지 전체 삭제')}>전체 삭제</button>
        </div>
        <p className="settings-section-desc">
          이번 실행에서 아직 처리하지 않은 메시지는 지우지 않고 남깁니다.
        </p>
      </>}
    </section>
  )
}
