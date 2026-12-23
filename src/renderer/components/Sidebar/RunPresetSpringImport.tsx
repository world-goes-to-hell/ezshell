// Fills the Spring Boot fields from a Java launch of VS Code's launch.json (main reads it:
// src/ipc/springIdeImport.js). The dialog keys this by the folder, so another folder starts over.
import { useEffect, useRef, useState } from 'react'
import { RiFileCodeLine } from 'react-icons/ri'
import type { PresetDraft } from '../../lib/runPresets'
import type { SpringLaunch } from '../../types'
import './RunPresetTomcat.css'

interface Read { launches: SpringLaunch[]; notes: string[]; error?: string }

const hasValues = (launch: SpringLaunch) => !!(launch.port || launch.vmArgs)
const summaryOf = (launch: SpringLaunch) =>
  [launch.mainClass, launch.port && `포트 ${launch.port}`, launch.vmArgs && 'VM 인자'].filter(Boolean).join(' · ')

export function RunPresetSpringImport({ folder, relative, set }: {
  folder: string
  relative: string
  set: (patch: Partial<PresetDraft>) => void
}) {
  const [read, setRead] = useState<Read | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const [reading, setReading] = useState(false)
  // A read that ends after the folder changed must not fill the other folder's fields
  const shown = useRef(true)
  useEffect(() => {
    shown.current = true
    return () => { shown.current = false }
  }, [])
  if (typeof window.electronAPI.runPresetSpringLaunches !== 'function') return null

  const choose = (launch: SpringLaunch, index: number) => {
    set({ springPortText: launch.port ? String(launch.port) : '', springVmArgs: launch.vmArgs ?? '' })
    setSelected(index)
  }

  const load = async () => {
    setReading(true)
    setSelected(null)
    const failed = 'VS Code 설정을 읽지 못했습니다.'
    try {
      const result = await window.electronAPI.runPresetSpringLaunches?.(folder, relative)
      if (!shown.current) return
      if (!result?.ok) {
        setRead({ launches: [], notes: [], error: result?.error || failed })
        return
      }
      const launches = result.launches ?? []
      setRead({ launches, notes: result.notes ?? [],
        error: launches.length ? undefined : '.vscode/launch.json 에서 Java 실행을 찾지 못했습니다.' })
      // One launch fills at once; one with nothing to take leaves the typed values as they are
      if (launches.length === 1) {
        if (hasValues(launches[0])) choose(launches[0], 0)
        else setSelected(0)
      }
    } catch {
      if (shown.current) setRead({ launches: [], notes: [], error: failed })
    } finally {
      if (shown.current) setReading(false)
    }
  }

  const launch = selected === null ? undefined : read?.launches[selected]
  return (
    <div className="run-preset-eclipse run-preset-spring-import">
      <button type="button" className="run-preset-eclipse-btn" onClick={() => void load()} disabled={reading}
        title=".vscode/launch.json 의 Java 실행에서 실행 포트·프로필·VM 인자를 가져옵니다">
        <RiFileCodeLine size={14} aria-hidden="true" /> VS Code 설정
      </button>
      {read?.error && <p className="run-preset-warn" role="alert">{read.error}</p>}
      {launch && (
        <p className="run-preset-tomcat-help" role="status">
          <strong>{launch.name}</strong> {hasValues(launch) ? '설정을 가져왔습니다.' : '설정에는 가져올 값이 없습니다.'}
        </p>
      )}
      {read && read.launches.length > 1 && (
        <>
          {!launch && <p className="run-preset-tomcat-help">가져올 실행 설정을 선택하세요.</p>}
          <div className="run-preset-servers" role="radiogroup" aria-label="VS Code 실행 설정">
            {read.launches.map((item, index) => (
              <label key={`${index}:${item.name}`} className="run-preset-server" data-on={selected === index || undefined}>
                <input type="radio" name="run-preset-spring-launch" checked={selected === index} onChange={() => choose(item, index)} />
                <span><strong>{item.name}</strong><small>{summaryOf(item)}</small></span>
              </label>
            ))}
          </div>
        </>
      )}
      {[...(launch?.notes ?? []), ...(read?.notes ?? [])].map(note => <small key={note} className="run-preset-hint">{note}</small>)}
    </div>
  )
}
