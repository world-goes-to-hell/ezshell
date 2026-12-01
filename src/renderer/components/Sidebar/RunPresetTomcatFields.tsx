// The fields of a Tomcat run preset in the add / edit dialog (docs/plan/2026-11-25-local-project-run.md,
// stage 2): which Tomcat, the web folder with WEB-INF, the context path and port and the build before the
// server first (RunPresetTomcatFields); the VM arguments, the context.xml and the approved jars under 고급
// (RunPresetTomcatAdvanced). main makes a CATALINA_BASE of its own for the preset; what runs as typed is
// confirmed before it first runs, like a typed command (the dialog says it once, at the bottom).
// Quick fills: `이클립스 설정` fills the web folder and context path from the Eclipse project's settings and
// shows what else it read; `워크스페이스 서버` fills the VM arguments, port, context and context.xml from a
// server of an Eclipse workspace. The IDE import can also fill a Maven WAR build and its output.
// The context.xml (JNDI) is pointed at, never copied into the preset; jars approved from a diagnosis can
// only be taken away here.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { RiCloseLine, RiDownloadLine, RiFileCodeLine, RiFolder3Line, RiServerLine, RiLink } from 'react-icons/ri'
import { eclipseFill, eclipseSummary, PLAIN_TEXT_WARNING, secretVmArgNames, shortPath, workspaceServerFill, type PresetDraft } from '../../lib/runPresets'
import type { WorkspaceServer } from '../../types'
import { runPresetApi } from '../../stores/runPresetStore'
import type { ApacheToolRuntime } from '../../types'
import './RunPresetTomcat.css'

export const tomcatLabel = (tool: ApacheToolRuntime) =>
  [`Tomcat ${tool.version ?? tool.series ?? '(버전 모름)'}`, tool.managed ? '' : '· 이 PC'].filter(Boolean).join(' ')

/** Keep the import result with the draft while the settings window is open. */
export function useTomcatImports(folder: string, relative: string, set: (patch: Partial<PresetDraft>) => void) {
  const importKey = JSON.stringify([folder, relative])
  const currentImportKey = useRef(importKey)
  currentImportKey.current = importKey
  const [eclipseResult, setEclipseResult] = useState<{ key: string; lines: string[] } | { key: string; error: string } | null>(null)
  const [resultList, setResultList] = useState<{
    key: string; kind: 'workspace' | 'ide'; name: string; servers: WorkspaceServer[]; notes: string[]; error?: string
  } | null>(null)
  const [selectedServer, setSelectedServer] = useState<number | null>(null)
  const [reading, setReading] = useState(false)
  const eclipse = eclipseResult?.key === importKey ? eclipseResult : null
  const importedServers = resultList?.key === importKey ? resultList : null
  const canImport = typeof runPresetApi().runPresetEclipseImport === 'function'
  const canWorkspace = typeof window.electronAPI.runPresetWorkspaceServers === 'function'
  const canIde = typeof window.electronAPI.runPresetIdeServers === 'function'
  const importEclipse = async () => {
    const read = runPresetApi().runPresetEclipseImport
    if (!read || reading) return
    setReading(true)
    setResultList(null)
    try {
      const result = await read(folder, relative)
      if (currentImportKey.current !== importKey) return
      if (result?.ok === false || !result?.draft) {
        setEclipseResult({ key: importKey, error: result?.error || '이클립스 설정을 읽지 못했습니다.' })
        return
      }
      const imported = { ...result.draft, sources: Array.isArray(result.draft.sources) ? result.draft.sources : [], libs: Array.isArray(result.draft.libs) ? result.draft.libs : [] }
      set(eclipseFill(imported, relative))
      setEclipseResult({ key: importKey, lines: eclipseSummary(imported, Array.isArray(result.notes) ? result.notes : []) })
    } catch {
      if (currentImportKey.current === importKey) setEclipseResult({ key: importKey, error: '이클립스 설정을 읽지 못했습니다.' })
    } finally {
      setReading(false)
    }
  }

  const readServers = async (kind: 'workspace' | 'ide', pickFile = false) => {
    if (reading) return
    const label = kind === 'ide' ? 'IntelliJ·VS Code 설정' : '이클립스 워크스페이스'
    const empty = kind === 'ide' ? '이 프로젝트에서 Tomcat 실행 설정을 찾지 못했습니다.' : '이 워크스페이스의 Servers 폴더에서 Tomcat 설정을 찾지 못했습니다.'
    setReading(true)
    try {
      const result = await (kind === 'ide' ? window.electronAPI.runPresetIdeServers?.(folder, relative, pickFile)
        : window.electronAPI.runPresetWorkspaceServers?.(folder))
      if (currentImportKey.current !== importKey || result?.cancelled) return
      setEclipseResult(null)
      if (!result?.ok) throw new Error(result?.error || `${label}을 읽지 못했습니다.`)
      const servers = Array.isArray(result?.servers) ? result.servers.filter(server => server && typeof server.name === 'string') : []
      const name = 'workspace' in result && typeof result.workspace === 'string' ? result.workspace : label
      const notes = Array.isArray(result.notes) ? result.notes : []
      setResultList({ key: importKey, kind, name, servers, notes, error: servers.length ? undefined : empty })
      const pick = kind === 'ide' && servers.length === 1
      setSelectedServer(pick ? 0 : null)
      if (pick) set(workspaceServerFill(servers[0]))
    } catch (error) {
      if (currentImportKey.current === importKey) {
        setEclipseResult(null)
        setResultList({ key: importKey, kind, name: label, servers: [], notes: [],
          error: error instanceof Error ? error.message : `${label}을 읽지 못했습니다.` })
      }
    } finally {
      setReading(false)
    }
  }
  const chooseServer = (server: WorkspaceServer, index: number) => {
    set(workspaceServerFill(server))
    setSelectedServer(index)
  }
  return { eclipse, importedServers, selectedServer, reading, canImport, canWorkspace, canIde, importEclipse, readServers, chooseServer }
}

export function RunPresetTomcatFields({ folder, relative, draft, set, tomcats, imports, projectFolderField, jdkField, onTomcatDownload }: {
  folder: string
  relative: string
  draft: PresetDraft
  set: (patch: Partial<PresetDraft>) => void
  tomcats: ApacheToolRuntime[] | null | 'error'
  imports: ReturnType<typeof useTomcatImports>
  projectFolderField: ReactNode
  jdkField: ReactNode
  onTomcatDownload: () => void
}) {
  const [webapps, setWebapps] = useState<string[]>([])
  const [targets, setTargets] = useState<string[] | null>(null)
  const [targetsError, setTargetsError] = useState<string | null>(null)
  const deploymentSection = useRef<HTMLElement>(null)
  const webappInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let active = true
    void runPresetApi().runPresetWebapps?.(folder).then(result => {
      if (active && Array.isArray(result?.folders)) setWebapps(result.folders.filter(item => typeof item === 'string'))
    }).catch(() => {})
    return () => { active = false }
  }, [folder])

  const wantsAnt = draft.prepareTool === 'ant'
  useEffect(() => {
    if (!wantsAnt) return
    const ask = runPresetApi().runPresetAntTargets
    if (!ask) { setTargets([]); return }
    let active = true
    setTargets(null)
    setTargetsError(null)
    const timer = window.setTimeout(() => {
      ask(folder, relative).then(result => {
        if (!active) return
        const list = Array.isArray(result?.targets) ? result.targets.filter(item => typeof item === 'string') : []
        setTargets(list)
        if (result?.ok === false && result.error) setTargetsError(result.error)
      }, () => { if (active) setTargets([]) })
    }, 300)
    return () => { active = false; window.clearTimeout(timer) }
  }, [folder, relative, wantsAnt])

  const { eclipse, importedServers, selectedServer, reading, canImport, canWorkspace, canIde, importEclipse, readServers, chooseServer } = imports
  const selectedImport = selectedServer === null ? undefined : importedServers?.servers[selectedServer]
  const where = relative === '.' ? '프로젝트 폴더' : relative
  const available = Array.isArray(tomcats) ? tomcats : []
  const missing = Array.isArray(tomcats) && available.length === 0
  const missingSelection = Boolean(draft.tomcat && Array.isArray(tomcats) && !available.some(tool => tool.id === draft.tomcat))
  const runtimeNotice = tomcats === 'error' ? 'Tomcat 목록을 불러오지 못했습니다' : missing ? 'Tomcat을 설치해야 합니다'
    : missingSelection ? '저장된 Tomcat을 찾을 수 없습니다' : null
  return (
    <div className="run-preset-tomcat">
      <section className="run-preset-tomcat-section" aria-labelledby="run-preset-runtime-heading">
        <h3 id="run-preset-runtime-heading">실행 환경</h3>
        {runtimeNotice && (
          <div className="run-preset-tomcat-notice">
            <span className="run-preset-tomcat-notice-icon"><RiServerLine size={20} aria-hidden="true" /></span>
            <div className="run-preset-tomcat-notice-copy" role="status">
              <strong>{runtimeNotice}</strong>
              <p>{tomcats === 'error' ? '개발 도구에서 설치된 Tomcat을 확인한 뒤 이 화면으로 돌아오세요.'
                : missing ? '이 PC에서 사용할 수 있는 Tomcat이 없습니다. 프로젝트에 맞는 버전을 받아 주세요.'
                : '설치된 Tomcat을 다시 선택하거나 프로젝트에 맞는 버전을 받아 주세요.'}</p>
            </div>
            <button type="button" className="btn-primary modal-btn run-preset-tomcat-download" onClick={onTomcatDownload}>
              <RiDownloadLine size={16} aria-hidden="true" /> Tomcat 다운로드
            </button>
          </div>
        )}
        <div className={missing || tomcats === 'error' ? undefined : 'run-preset-fields'}>
          {!missing && tomcats !== 'error' && (
            <div className="form-group">
              <div className="run-preset-tomcat-label-row">
                <label htmlFor="run-preset-tomcat">Tomcat</label>
                {available.length > 0 && !missingSelection && <button type="button" className="run-preset-link" onClick={onTomcatDownload}>다른 버전 받기</button>}
              </div>
              <select id="run-preset-tomcat" value={draft.tomcat} disabled={tomcats === null} onChange={event => set({ tomcat: event.target.value })}>
                <option value="" disabled>{tomcats === null ? '설치된 Tomcat 확인 중…' : '사용할 Tomcat 선택'}</option>
                {available.map(tool => <option key={tool.id} value={tool.id}>{tomcatLabel(tool)}</option>)}
                {missingSelection && <option value={draft.tomcat} disabled>{draft.tomcat} (이 PC에서 찾을 수 없음)</option>}
              </select>
            </div>
          )}
          {jdkField}
        </div>
      </section>
      <section className="run-preset-tomcat-section" aria-labelledby="run-preset-import-heading">
        <h3 id="run-preset-import-heading">프로젝트 설정</h3>
        {projectFolderField}
        {(canImport || canWorkspace || canIde) && (
          <div className="run-preset-eclipse">
            <p className="run-preset-tomcat-help">기존 IDE 설정을 가져오거나 아래에서 배포 값을 직접 입력하세요.</p>
            <div className="run-preset-quick-fill">
              {canIde && (
                <button type="button" className="run-preset-eclipse-btn" data-primary onClick={() => void readServers('ide')} disabled={reading}
                  title="IDE 배포 설정을 가져옵니다. Maven WAR 프로젝트는 pom.xml에서 빌드와 웹 폴더를 찾습니다.">
                  <RiFileCodeLine size={14} aria-hidden="true" /> IntelliJ·VS Code 설정
                </button>
              )}
              {canImport && (
                <button type="button" className="run-preset-eclipse-btn" onClick={() => void importEclipse()} disabled={reading}
                  title={`${where}의 .classpath·.settings 를 읽어 웹 폴더와 컨텍스트 경로를 채웁니다`}>
                  <RiFileCodeLine size={14} aria-hidden="true" /> 이클립스 설정
                </button>
              )}
              {canWorkspace && (
                <button type="button" className="run-preset-eclipse-btn" onClick={() => void readServers('workspace')} disabled={reading}
                  title="이클립스 워크스페이스 폴더를 고르면 Servers 의 server.xml·context.xml 과 실행 설정의 VM 인자를 읽습니다">
                  <RiServerLine size={13} aria-hidden="true" /> 워크스페이스 서버
                </button>
              )}
            </div>
            {reading && <p className="run-preset-tomcat-help" role="status">프로젝트 설정을 읽고 있습니다…</p>}
            {eclipse && ('error' in eclipse
              ? <p className="run-preset-warn" role="alert">{eclipse.error}</p>
              : <ul className="run-preset-eclipse-read" aria-label="이클립스 설정에서 읽은 것">
                  {eclipse.lines.map((line, index) => <li key={index}>{line}</li>)}
                </ul>)}
            {importedServers && <>
              {importedServers.error && <p className="run-preset-warn" role="alert">{importedServers.error}</p>}
              {importedServers.servers.length > 1 && !selectedImport && <p className="run-preset-tomcat-help">가져올 실행 설정을 선택하세요.</p>}
              {selectedImport && (
                <div className="run-preset-import-result">
                  <p className="run-preset-tomcat-help" role="status"><strong>{selectedImport.name}</strong> 설정을 가져왔습니다.</p>
                  <button type="button" className="run-preset-eclipse-btn" onClick={() => {
                    deploymentSection.current?.scrollIntoView({ block: 'start' })
                    webappInput.current?.focus({ preventScroll: true })
                  }}>배포 설정 확인</button>
                </div>
              )}
              {selectedImport?.deploymentNotice && <p className="run-preset-warn" role="status">{selectedImport.deploymentNotice}</p>}
              {importedServers.servers.length > 0 && (
                <div className="run-preset-servers" role="radiogroup" aria-label={`${importedServers.name} 의 서버`}>
                  {importedServers.servers.map((server, index) => (
                    <label key={`${index}:${server.name}`} className="run-preset-server" data-on={selectedServer === index || undefined}>
                      <input type="radio" name="run-preset-server" checked={selectedServer === index} onChange={() => chooseServer(server, index)} />
                      <span>
                        <strong>{server.name}</strong>
                        <small>{[server.source, server.webapp, server.prepare && `Maven ${server.prepare.goals}`, server.port && `포트 ${server.port}`, server.contextPath && `경로 ${server.contextPath}`, server.vmArgs && 'VM 인자', server.contextXml && 'context.xml'].filter(Boolean).join(' · ') || '읽은 값 없음'}</small>
                      </span>
                    </label>
                  ))}
                </div>
              )}
              {importedServers.notes.map(note => <small key={note} className="run-preset-hint">{note}</small>)}
              {importedServers.kind === 'ide' && (
                <button type="button" className="run-preset-eclipse-btn" disabled={reading} onClick={() => void readServers('ide', true)}>설정 파일 선택…</button>
              )}
            </>}
          </div>
        )}
      </section>
      <section ref={deploymentSection} className="run-preset-tomcat-section" aria-labelledby="run-preset-deployment-heading">
        <h3 id="run-preset-deployment-heading">배포 및 접속</h3>
        <div className="form-group">
          <label htmlFor="run-preset-webapp">배포 폴더</label>
          <div className="run-preset-folder-input">
            <RiFolder3Line size={14} aria-hidden="true" />
            <input id="run-preset-webapp" ref={webappInput} list="run-preset-webapps" value={draft.webapp} placeholder="예: target/my-app, WebContent" aria-describedby="run-preset-webapp-help"
              onChange={event => set({ webapp: event.target.value })} spellCheck={false} autoComplete="off" />
            <datalist id="run-preset-webapps">
              {webapps.map(name => <option key={name} value={name} />)}
            </datalist>
          </div>
          <p id="run-preset-webapp-help" className="run-preset-tomcat-help">프로젝트 기준으로 WEB-INF가 들어 있는 폴더를 지정하세요. Maven WAR는 빌드 결과 폴더를 지정합니다.</p>
        </div>
        <div className="form-group" role="radiogroup" aria-label="기동 전 빌드">
          <span className="run-preset-field-label">기동 전 빌드</span>
          <div className="run-preset-reload-options run-preset-prepare-options">
            {([['none', '없음'], ['ant', 'Ant 타깃'], ['maven', 'Maven 목표'], ['eclipse', '이클립스식']] as const).map(([value, label]) => (
              <label key={value} className="run-preset-reload-option" data-on={draft.prepareTool === value || undefined}>
                <input type="radio" name="run-preset-prepare" value={value} checked={draft.prepareTool === value}
                  onChange={() => set({ prepareTool: value })} />
                <strong>{label}</strong>
              </label>
            ))}
          </div>
          {draft.prepareTool === 'none' && <p className="run-preset-tomcat-help">배포 폴더가 이미 준비되어 있으면 빌드 없이 사용할 수 있습니다.</p>}
          {draft.prepareTool === 'ant' && (
            targets !== null && targets.length === 0 ? (
              <small className="run-preset-warn">{targetsError ?? '이 폴더의 build.xml 에서 타깃을 찾지 못했습니다. 폴더를 확인해 주세요.'}</small>
            ) : (
              <select aria-label="Ant 타깃" value={draft.antTarget} onChange={event => set({ antTarget: event.target.value })}>
                {!draft.antTarget && <option value="">{targets === null ? '찾는 중…' : '타깃 고르기'}</option>}
                {targets?.map(target => <option key={target} value={target}>{target}</option>)}
                {draft.antTarget && targets !== null && !targets.includes(draft.antTarget) && <option value={draft.antTarget}>{draft.antTarget} (build.xml 에 없음)</option>}
              </select>
            )
          )}
          {draft.prepareTool === 'eclipse' && (
            <small className="run-preset-hint run-preset-prepare-note">build.xml 없이 이클립스 설정(.classpath 의 소스·lib)으로 javac 컴파일합니다. 결과는 프로젝트가 아니라 앱 폴더에 둡니다.</small>
          )}
          {draft.prepareTool === 'maven' && (
            <input className="run-preset-command" aria-label="Maven 목표" value={draft.mavenGoals} placeholder="예: package" aria-describedby="run-preset-maven-prepare-help"
              onChange={event => set({ mavenGoals: event.target.value })} spellCheck={false} autoComplete="off" />
          )}
          {draft.prepareTool === 'maven' && <p id="run-preset-maven-prepare-help" className="run-preset-tomcat-help">{where}에서 Maven 빌드를 마친 뒤 배포합니다.</p>}
        </div>
        <div className="run-preset-tomcat-row">
          <div className="form-group">
            <label htmlFor="run-preset-context">접속 경로 <span className="run-preset-hint">(컨텍스트)</span></label>
            <input id="run-preset-context" value={draft.contextPath} placeholder="/" maxLength={65}
              onChange={event => set({ contextPath: event.target.value })} spellCheck={false} autoComplete="off" />
          </div>
          <div className="form-group">
            <label htmlFor="run-preset-port">포트</label>
            <input id="run-preset-port" inputMode="numeric" value={draft.portText} placeholder="8080" maxLength={5}
              onChange={event => set({ portText: event.target.value.replace(/[^0-9]/g, '') })} autoComplete="off" />
          </div>
        </div>
        {/* main opens the HTTP connector on the loopback only (src/ipc/tomcatRun.js) */}
        <div className="run-preset-tomcat-local"><RiLink size={15} aria-hidden="true" /><span>이 PC에서 접속</span> <code>http://127.0.0.1:{draft.portText || '8080'}{draft.contextPath.trim() || '/'}</code></div>
      </section>
    </div>
  )
}

/** A Tomcat preset's fields under 고급: the VM arguments, the context.xml (JNDI) and the approved jars */
export function RunPresetTomcatAdvanced({ folder, draft, set }: {
  folder: string
  draft: PresetDraft
  set: (patch: Partial<PresetDraft>) => void
}) {
  const [contextError, setContextError] = useState<string | null>(null)
  const chooseContextXml = async () => {
    const choose = window.electronAPI.runPresetChooseContextXml
    if (!choose) return
    try {
      const result = await choose(folder)
      setContextError(null)
      if (result?.ok && result.contextXml) set({ contextXml: result.contextXml, contextXmlLabel: result.label })
      else if (result?.ok === false && !result.cancelled) setContextError(result.error || 'context.xml 을 고르지 못했습니다.')
    } catch { /* nothing chosen */ }
  }
  return (
    <div className="run-preset-tomcat-advanced">
      <div className="form-group">
        <label htmlFor="run-preset-vmargs">VM 인자 <span className="run-preset-hint">(한 줄, CATALINA_OPTS)</span></label>
        <input id="run-preset-vmargs" className="run-preset-command" value={draft.vmArgs} placeholder="예: -Xmx1g -Dspring.profiles.active=local"
          onChange={event => set({ vmArgs: event.target.value })} spellCheck={false} autoComplete="off" />
        {secretVmArgNames(draft.vmArgs).length > 0 && (
          <small className="run-preset-warn run-preset-secret-warn" role="note">{PLAIN_TEXT_WARNING} ({secretVmArgNames(draft.vmArgs).map(name => `-D${name}`).join(', ')})</small>
        )}
      </div>
      <div className="form-group">
        <span className="run-preset-field-label">컨텍스트 설정 파일 <span className="run-preset-hint">(JNDI 데이터소스용 context.xml)</span></span>
        <div className="run-preset-context-xml">
          <RiFileCodeLine size={13} aria-hidden="true" />
          <span className="run-preset-context-xml-path" title={draft.contextXml || undefined}>
            {draft.contextXml ? (draft.contextXmlLabel || shortPath(draft.contextXml)) : '없음'}
          </span>
          {typeof window.electronAPI.runPresetChooseContextXml === 'function' && (
            <button type="button" className="run-preset-link" onClick={() => void chooseContextXml()}>{draft.contextXml ? '바꾸기' : '고르기'}</button>
          )}
          {draft.contextXml && (
            <button type="button" className="run-preset-link" onClick={() => set({ contextXml: '', contextXmlLabel: undefined })}>비우기</button>
          )}
        </div>
        {contextError && <small className="run-preset-warn" role="alert">{contextError}</small>}
        <small className="run-preset-hint">파일을 가리키기만 합니다. 비밀번호는 저장하지 않고 실행 때 원본에서 읽습니다.</small>
      </div>
      {draft.extraLibs.length > 0 && (
        <div className="form-group">
          <span className="run-preset-field-label">추가 lib <span className="run-preset-hint">(실행 진단에서 승인한 jar, /WEB-INF/lib 로 붙임)</span></span>
          <ul className="run-preset-extra-libs">
            {draft.extraLibs.map(jar => (
              <li key={jar}>
                <code title={jar}>{shortPath(jar)}</code>
                <button type="button" className="run-preset-extra-lib-remove" aria-label={`${shortPath(jar)} 빼기`} title="빼기"
                  onClick={() => set({ extraLibs: draft.extraLibs.filter(item => item !== jar) })}>
                  <RiCloseLine size={13} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          <small className="run-preset-hint">더하는 것은 실행 진단에서만 합니다.</small>
        </div>
      )}
      {draft.bundledDtd && <div className="form-group">
        <span className="run-preset-field-label">MyBatis JAR의 DTD 사용</span>
        <div className="run-preset-context-xml">
          <RiFileCodeLine size={13} aria-hidden="true" />
          <code className="run-preset-context-xml-path" title={draft.bundledDtd.resource}>{draft.bundledDtd.resource}</code>
          <button type="button" className="run-preset-link" onClick={() => set({ bundledDtd: undefined })}>해제</button>
        </div>
      </div>}
    </div>
  )
}
