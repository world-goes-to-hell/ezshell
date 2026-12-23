// Adds or edits a run preset (mockups/dev-run-presets.html scene 2). What a first-time user needs comes first
// (review of the dialog, 2026-11-26): the kind (a way main found, a Tomcat, a typed command), its folder and
// fields, a name (filled in from them until the user types one), the JDK for Java runs, and the two
// switches about errors and agents. The rest waits under 고급, which opens by itself when something in it
// is set. main checks all of it again; what runs as typed is shown in full and confirmed before it first runs.
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { RiArrowRightSLine, RiFolder3Line, RiPlayLine } from 'react-icons/ri'
import { RunPresetTomcatAdvanced, RunPresetTomcatFields, useTomcatImports } from './RunPresetTomcatFields'
import { RunPresetMavenFields } from './RunPresetMavenFields'
import { RunPresetSpringImport } from './RunPresetSpringImport'
import {
  draftOf, emptyDraft, hasAdvancedValues, hasRunContent, hotReloadChoice, hotReloadToSave, isSpringBootTask, LOG_ENCODINGS, presetFromDraft,
  PLAIN_TEXT_WARNING, secretCommandArgNames, secretEnvNames, secretVmArgNames, suggestCustomCommand, suggestPresetName, usesJdk, usesMaven,
  type HotReload, type PresetDraft, type RunCandidate, type RunPreset
} from '../../lib/runPresets'
import { draftKey, dropDraft, keepDraft, reloadProjectPresets, runPresetAction, runPresetApi, takeDraft, worktreeRuns } from '../../stores/runPresetStore'
import { JdkRequirementNotice } from '../Settings/JdkSettings'
import { openSettingsTab, type OpenSettings } from '../../lib/settingsNavigation'
import type { ApacheToolRuntime, HotswapAgentStatus, JdkRuntime, LogEncoding, RunMavenRepositoryNotice } from '../../types'

const HOT_RELOAD_OPTIONS: Array<{ value: HotReload; label: string; detail?: string }> = [
  { value: 'off', label: '끄기' },
  { value: 'standard', label: '표준', detail: '메서드 안의 코드 수정 · 모든 JDK' },
  { value: 'enhanced', label: '확장', detail: '메서드·필드 추가, Spring 빈 다시 읽기 · JBR 17·21·25 필요' }
]

// The store's vendor ids by the names Settings > 개발 도구 shows (a JDK found on the PC keeps its own)
const VENDOR_NAMES: Record<string, string> = { temurin: 'Eclipse Temurin', zulu: 'Azul Zulu', jbr: 'JetBrains Runtime' }
const jdkLabel = (jdk: JdkRuntime) => [VENDOR_NAMES[jdk.vendor] ?? jdk.vendor, `JDK ${jdk.feature}`, jdk.version && `(${jdk.version})`, jdk.managed ? '' : '· 이 PC'].filter(Boolean).join(' ')

export function RunPresetDialog({ folder, projectName, preset, seed, onClose }: {
  folder: string; projectName: string; roots: string[]; preset: RunPreset | null
  /** A start command the worktree menu found: its folder and way are chosen, and the run starts once added */
  seed?: { relative: string; taskId?: string }
  onClose: () => void
}) {
  // The input kept when the user went to fetch a JDK comes back when the dialog opens again; a found start
  // command chosen from the menu starts over from that command instead
  const keyOfDraft = draftKey(worktreeRuns(folder)?.projectKey ?? folder, preset?.id ?? null)
  const [draft, setDraft] = useState<PresetDraft>(() => {
    const kept = takeDraft(keyOfDraft)
    if (preset) return kept ?? draftOf(preset)
    if (seed) return { ...emptyDraft(), kind: 'task', relative: seed.relative, taskId: seed.taskId }
    return kept ?? emptyDraft()
  })
  // 추가하고 실행 (the form's only submit button, so Enter starts too) or 추가만, which sends the form itself
  const startAfter = useRef(!!seed?.taskId)
  const formRef = useRef<HTMLFormElement>(null)
  const formId = useId()
  const close = () => { dropDraft(keyOfDraft); onClose() }
  const [folders, setFolders] = useState<string[]>([])
  const [candidates, setCandidates] = useState<RunCandidate[] | null>(null)
  // Ways found one folder down, offered when the chosen folder has none
  const [nested, setNested] = useState<(RunCandidate & { relative: string })[]>([])
  const [pomRepository, setPomRepository] = useState<{
    folder: string; relative: string; notice: RunMavenRepositoryNotice; useMirror: boolean
  } | null>(null)
  const [jdks, setJdks] = useState<JdkRuntime[]>([])
  const [hotswapAgent, setHotswapAgent] = useState<HotswapAgentStatus | undefined>(undefined)
  const [tomcats, setTomcats] = useState<ApacheToolRuntime[] | null | 'error'>(null)
  // The JDK the project's build asks for (pom.xml, Gradle, Spring Boot 3), when known
  const [required, setRequired] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [folderError, setFolderError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [visitingSettings, setVisitingSettings] = useState(false)
  const set = (patch: Partial<PresetDraft>) => setDraft(current => ({ ...current, ...patch }))
  // A new preset's name follows what was chosen until the user types in it (an edited preset keeps its own)
  const [nameTouched, setNameTouched] = useState(() => !!preset || !!draft.name)
  // 고급 opens by itself when the preset has something set in it
  const [advancedOpen, setAdvancedOpen] = useState(() => hasAdvancedValues(draft))
  const contentRef = useRef<HTMLDivElement>(null)
  const canChooseFolder = typeof window.electronAPI.runPresetChooseFolder === 'function'
  // A folder dialog at the worktree; main checks the pick is inside it and gives it back relative
  const chooseFolder = async () => {
    const choose = window.electronAPI.runPresetChooseFolder
    if (!choose) return
    try {
      const result = await choose(folder, draft.relative)
      if (result?.ok && result.relative) { setFolderError(null); set({ relative: result.relative }) }
      else if (result?.ok === false && !result.cancelled) setFolderError(result.error || '폴더를 고르지 못했습니다.')
    } catch { setFolderError('폴더를 고르지 못했습니다.') }
  }

  // The project's top folders, to pick from (a deeper folder can be typed)
  useEffect(() => {
    let active = true
    void window.electronAPI.workspaceDirectoryList?.(folder).then(result => {
      if (active && result.success) setFolders(result.entries.filter(entry => entry.kind === 'directory' && !entry.name.startsWith('.')).map(entry => entry.name))
    }).catch(() => {})
    void window.electronAPI.runtimesRequired?.(folder).then(result => {
      if (active && typeof result?.feature === 'number') setRequired(result.feature)
    }).catch(() => {})
    return () => { active = false }
  }, [folder])

  // Read the tools again after Settings, where the user may have installed one.
  useEffect(() => {
    if (visitingSettings) return
    let request = 0
    const refresh = async () => {
      const id = ++request
      try {
        const result = await window.electronAPI.runtimesList()
        if (id !== request) return
        if (Array.isArray(result?.jdks)) setJdks(result.jdks.filter(jdk => jdk && typeof jdk.id === 'string'))
        setHotswapAgent({ installed: result?.hotswapAgent?.installed === true })
        if (!Array.isArray(result?.tools)) { setTomcats('error'); return }
        const found = result.tools.filter(tool => tool?.tool === 'tomcat' && typeof tool.id === 'string')
        setTomcats(found)
        if (found.length === 1) setDraft(current => current.kind === 'tomcat' && !current.tomcat
          ? { ...current, tomcat: found[0].id } : current)
      } catch { if (id === request) setTomcats('error') }
    }
    void refresh()
    const unsubscribe = window.electronAPI.onRuntimesProgress?.(progress => { if (progress === null) void refresh() })
    return () => { request++; unsubscribe?.() }
  }, [visitingSettings])

  // The ways main finds in the chosen folder (0.3s after typing stops)
  const relative = draft.relative.trim() || '.'
  const repository = usesMaven(draft) && draft.mavenSource !== 'pinned' &&
    pomRepository?.folder === folder && pomRepository.relative === relative ? pomRepository : null
  const savedPomMirror = repository && preset?.mavenMirrors?.some(mirror =>
    mirror.repositoryId === repository.notice.repositoryId && mirror.url === repository.notice.url)
  const tomcatImports = useTomcatImports(folder, relative, set)
  useEffect(() => {
    const ask = runPresetApi().runPresetsCandidates
    if (!ask) return
    let active = true
    setCandidates(null)
    setNested([])
    setPomRepository(null)
    const timer = window.setTimeout(() => {
      void ask(folder, relative).then(result => {
        if (!active) return
        const list = Array.isArray(result?.candidates) ? result.candidates : []
        setCandidates(list)
        setNested(Array.isArray(result?.nested) ? result.nested : [])
        if (result?.mavenRepository) setPomRepository({ folder, relative, notice: result.mavenRepository, useMirror: false })
        setDraft(current => current.kind === 'task' && !list.some(item => item.taskId === current.taskId)
          ? { ...current, taskId: list[0]?.taskId } : current)
        if (result?.ok === false && result.error) setError(result.error)
      }, () => { if (active) setCandidates([]) })
    }, 300)
    return () => { active = false; window.clearTimeout(timer) }
  }, [folder, relative])

  const jdkChoices = useMemo(() => {
    const known = jdks.some(jdk => jdk.id === draft.jdk)
    return [{ id: 'system', label: 'PC 기본값 (JAVA_HOME)' }, ...jdks.map(jdk => ({ id: jdk.id, label: jdkLabel(jdk) })),
      ...(!known && draft.jdk !== 'system' ? [{ id: draft.jdk, label: `${draft.jdk} (보관함에 없음)` }] : [])]
  }, [jdks, draft.jdk])

  // 바로 반영: what the chosen way to run and JDK allow
  const runtimesKnown = hotswapAgent !== undefined
  const reloadChoice = hotReloadChoice({ kind: draft.kind, taskId: draft.taskId, jdk: draft.jdk, jdks, hotswapAgent })
  const hotReload = hotReloadToSave(draft.hotReload, reloadChoice)

  // Select automatically when there is exactly one choice.
  const chooseTomcat = () => set({ kind: 'tomcat', tomcat: draft.tomcat || (Array.isArray(tomcats) && tomcats.length === 1 ? tomcats[0].id : '') })
  // Back to the ways found: the chosen one if it is still there, otherwise the first
  const chooseTask = () => set({ kind: 'task', taskId: candidates?.some(item => item.taskId === draft.taskId) ? draft.taskId : candidates?.[0]?.taskId ?? draft.taskId })
  const candidate = candidates?.find(item => item.taskId === draft.taskId)
  const spring = isSpringBootTask(draft.kind, draft.taskId)
  const springVmSecrets = spring ? secretVmArgNames(draft.springVmArgs) : []

  const suggested = suggestPresetName({ kind: draft.kind, relative: draft.relative, taskId: draft.taskId, command: candidate?.command, contextPath: draft.contextPath })
  useEffect(() => {
    if (!nameTouched && suggested !== draft.name) setDraft(current => ({ ...current, name: suggested }))
  }, [nameTouched, suggested, draft.name])

  // A typed command starts from the way found in the folder, and follows it until the user types in it
  // (a saved typed command is kept as it is)
  const [commandTouched, setCommandTouched] = useState(() => !!draft.command)
  const foundCommand = candidates === null ? null : suggestCustomCommand(candidates, draft.taskId)
  useEffect(() => {
    if (draft.kind === 'custom' && !commandTouched && foundCommand !== null && foundCommand !== draft.command) {
      setDraft(current => ({ ...current, command: foundCommand }))
    }
  }, [draft.kind, commandTouched, foundCommand, draft.command])

  const javaRun = usesJdk({ kind: draft.kind, taskId: draft.taskId, command: candidate?.command })
  // The JDK stays in sight for a Java run, or when one was chosen; a typed command picks it under 고급
  const jdkUp = javaRun || (draft.kind === 'task' && draft.jdk !== 'system')
  const isTomcat = draft.kind === 'tomcat'
  const needsTomcat = isTomcat && !draft.tomcat
  const tomcatHint = !needsTomcat ? null : tomcats === null ? '설치된 Tomcat을 확인하고 있습니다.'
    : tomcats === 'error' ? '개발 도구에서 Tomcat을 확인해 주세요.'
      : tomcats.length === 0 ? 'Tomcat을 설치하면 이 구성을 저장할 수 있습니다.' : '사용할 Tomcat을 선택해 주세요.'

  const toSettings = (options: Pick<OpenSettings, 'jdkFeature' | 'tomcatDownload'> = {}) => {
    keepDraft(keyOfDraft, draft)
    setVisitingSettings(true)
    openSettingsTab('development', { ...options, onClose: () => {
      setTomcats(null)
      setVisitingSettings(false)
    } })
  }

  // A refused save may be about a field under 고급: it opens when something is set there, so the field is in sight
  const failSave = (message: string) => {
    setError(message)
    if (hasAdvancedValues(draft)) setAdvancedOpen(true)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (needsTomcat) return
    // Before the store's list comes the answer is not known: main checks the enhanced grade again
    if (runtimesKnown && hotReload === 'enhanced' && !reloadChoice.enhanced) { setError(reloadChoice.enhancedMissing ?? '확장을 쓸 수 없습니다.'); return }
    const made = presetFromDraft({ ...draft, hotReload })
    if ('error' in made) { failSave(made.error); return }
    const save = runPresetApi().runPresetsSave
    if (!save) return
    setSaving(true)
    setError(null)
    try {
      const result = await save(folder, made.preset, repository?.useMirror ? repository.notice.previousUrl : undefined)
      if (result?.ok === false || !result?.preset) {
        failSave(result?.error || '구성을 저장하지 못했습니다.')
        return
      }
      await reloadProjectPresets(folder)
      close()
      if (!preset && startAfter.current) void runPresetAction(folder, 'start', result.preset.id)
    } catch {
      setError('구성을 저장하지 못했습니다.')
    } finally {
      setSaving(false)
    }
  }

  const jdkField = (
    <div className="form-group">
      <label htmlFor="run-preset-jdk">JDK</label>
      <select id="run-preset-jdk" value={draft.jdk} onChange={event => set({ jdk: event.target.value })}>
        {jdkChoices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
      </select>
      {javaRun && (
        <JdkRequirementNotice feature={required} jdks={jdks} onInstall={required === null ? undefined : () => toSettings({ jdkFeature: required })} />
      )}
    </div>
  )
  const projectFolderField = (
    <div className="form-group">
      <label htmlFor="run-preset-folder">{isTomcat ? '실행 폴더' : '폴더'} <span className="run-preset-hint">(프로젝트 안)</span></label>
      <div className="run-preset-folder-input">
        <RiFolder3Line size={13} aria-hidden="true" />
        <input id="run-preset-folder" list="run-preset-folders" value={draft.relative} placeholder=". (프로젝트 폴더)"
          onChange={event => { setFolderError(null); set({ relative: event.target.value }) }} spellCheck={false} autoComplete="off" />
        <datalist id="run-preset-folders">
          {folders.map(name => <option key={name} value={name} />)}
        </datalist>
        {canChooseFolder && (
          <button type="button" className="modal-btn run-preset-folder-browse" onClick={() => void chooseFolder()}>찾아보기</button>
        )}
      </div>
      {folderError && <small className="run-preset-warn" role="alert">{folderError}</small>}
    </div>
  )

  return (
    <Dialog.Root open={!visitingSettings} onOpenChange={open => { if (!open && !saving && !visitingSettings) close() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content ref={contentRef} className="modal-content run-preset-dialog" data-tomcat={isTomcat || undefined} aria-describedby={undefined} tabIndex={-1}
          onOpenAutoFocus={event => {
            // Editing: no field takes the focus (the name is already there); adding: the kind comes first
            if (preset) { event.preventDefault(); contentRef.current?.focus() }
          }}>
          <Dialog.Title className="modal-title run-preset-title">
            <span className="run-preset-title-icon"><RiPlayLine size={19} aria-hidden="true" /></span>
            <span className="run-preset-title-copy">
              <span>{preset ? '실행 구성 수정' : '실행 구성 추가'}</span>
              <span className="run-preset-project" title={projectName}>{projectName}</span>
            </span>
          </Dialog.Title>
          <form id={formId} ref={formRef} onSubmit={submit} className="run-preset-form">
            <div className="run-preset-kinds" role="radiogroup" aria-label="실행할 것">
              {([['task', '찾은 실행 방법', chooseTask], ['tomcat', 'Tomcat', chooseTomcat], ['custom', '직접 입력', () => set({ kind: 'custom' })]] as const).map(([value, label, choose]) => (
                <label key={value} className="run-preset-kind-tab" data-on={draft.kind === value || undefined}>
                  <input type="radio" name="run-preset-kind" value={value} checked={draft.kind === value} onChange={choose} />
                  <span>{label}</span>
                </label>
              ))}
            </div>
            {repository && (
              <section className="run-preset-pom-mirror" aria-label="Maven 저장소 점검">
                <strong className={savedPomMirror ? undefined : 'run-preset-warn'}>pom.xml의 구형 Maven 저장소 · {repository.notice.repositoryId}</strong>
                <dl>
                  <dt>현재 주소</dt><dd><code>{repository.notice.previousUrl}</code></dd>
                  <dt>공식 미러</dt><dd><code>{repository.notice.url}</code></dd>
                </dl>
                {savedPomMirror ? <span className="run-preset-hint">이 실행 구성에 공식 미러 적용됨</span> : (
                  <label>
                    <input type="checkbox" checked={repository.useMirror}
                      onChange={event => setPomRepository({ ...repository, useMirror: event.target.checked })} />
                    저장할 때 이 실행 구성에 공식 미러 적용
                  </label>
                )}
              </section>
            )}
            {!isTomcat && projectFolderField}
            {draft.kind === 'task' && (
              <div className="form-group" role="radiogroup" aria-label="찾은 실행 방법">
                <div className="run-preset-choices">
                  {candidates === null && <div className="run-preset-hint">찾는 중…</div>}
                  {candidates?.length === 0 && nested.length === 0 && <div className="run-preset-hint">이 폴더에서 찾은 실행 방법이 없습니다. 폴더를 바꾸거나 Tomcat·직접 입력을 고르세요.</div>}
                  {candidates?.length === 0 && nested.length > 0 && <>
                    <div className="run-preset-hint">하위 폴더에서 찾았습니다. 고르면 폴더 칸도 함께 바뀝니다.</div>
                    <div className="run-preset-choices run-preset-nested">
                      {nested.map(item => (
                        <label key={`${item.relative}/${item.taskId}`} className="run-preset-choice">
                          <input type="radio" name="run-preset-task" checked={false}
                            onChange={() => { setFolderError(null); set({ kind: 'task', relative: item.relative, taskId: item.taskId }) }} />
                          <span className="run-preset-choice-copy">
                            <span>{item.name} · {item.relative}</span>
                            <code title={item.command}>{item.command}</code>
                          </span>
                        </label>
                      ))}
                    </div>
                  </>}
                  {candidates?.map(item => (
                    <label key={item.taskId} className="run-preset-choice" data-on={draft.taskId === item.taskId || undefined}>
                      <input type="radio" name="run-preset-task" checked={draft.taskId === item.taskId}
                        onChange={() => set({ kind: 'task', taskId: item.taskId })} />
                      <span className="run-preset-choice-copy">
                        <span>{item.name}</span>
                        <code title={item.command}>{item.command}</code>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            {spring && <RunPresetSpringImport key={`${folder}\n${relative}`} folder={folder} relative={relative} set={set} />}
            {spring && (
              <div className="run-preset-fields run-preset-spring-fields">
                <div className="form-group">
                  <label htmlFor="run-preset-spring-port">실행 포트</label>
                  <input id="run-preset-spring-port" inputMode="numeric" value={draft.springPortText} placeholder="프로젝트 기본값"
                    onChange={event => set({ springPortText: event.target.value })} autoComplete="off" />
                </div>
                <div className="form-group">
                  <label htmlFor="run-preset-spring-vmargs">VM 인자</label>
                  <input id="run-preset-spring-vmargs" className="run-preset-command" value={draft.springVmArgs}
                    placeholder="예: -Xmx1g -Dspring.profiles.active=local"
                    onChange={event => set({ springVmArgs: event.target.value })} spellCheck={false} autoComplete="off" />
                  {springVmSecrets.length > 0 && (
                    <small className="run-preset-warn run-preset-secret-warn" role="note">{PLAIN_TEXT_WARNING} ({springVmSecrets.map(name => `-D${name}`).join(', ')})</small>
                  )}
                </div>
              </div>
            )}
            {draft.kind === 'custom' && (
              <div className="form-group">
                <input className="run-preset-command" value={draft.command} placeholder="예: ./gradlew bootRun --args='--spring.profiles.active=local'"
                  onChange={event => { setCommandTouched(true); set({ command: event.target.value }) }} spellCheck={false} autoComplete="off" aria-label="실행할 명령" />
                {!commandTouched && !!draft.command && <small className="run-preset-hint run-preset-command-found">이 폴더에서 찾은 실행 명령을 넣어 두었습니다. 필요하면 고쳐서 쓰세요.</small>}
                <small className="run-preset-warn">직접 입력한 명령은 그대로 실행됩니다.</small>
                {secretCommandArgNames(draft.command).length > 0 && (
                  <small className="run-preset-warn run-preset-secret-warn" role="note">{PLAIN_TEXT_WARNING} ({secretCommandArgNames(draft.command).join(', ')})</small>
                )}
              </div>
            )}
            {isTomcat && (
              <RunPresetTomcatFields folder={folder} relative={relative} draft={draft} set={set} tomcats={tomcats}
                imports={tomcatImports} projectFolderField={projectFolderField} jdkField={jdkField}
                onTomcatDownload={() => toSettings({ tomcatDownload: true })} />
            )}
            <div className={jdkUp && !isTomcat ? 'run-preset-fields' : undefined}>
              <div className="form-group">
                <label htmlFor="run-preset-name">이름</label>
                <input id="run-preset-name" value={draft.name} maxLength={20} placeholder="예: 백엔드"
                  onChange={event => { setNameTouched(true); set({ name: event.target.value }) }} spellCheck={false} autoComplete="off" />
              </div>
              {jdkUp && !isTomcat && jdkField}
            </div>
            <div className="run-preset-switches run-preset-permissions">
              <Switch on={draft.notify} onChange={notify => set({ notify })} label="오류가 나면 알리기" />
              <Switch on={draft.agentControl} onChange={agentControl => set({ agentControl })} label="이 프로젝트의 에이전트가 실행·재기동·중지하고 로그를 읽게 허용" />
            </div>
            <details className="run-preset-advanced" open={advancedOpen} onToggle={event => setAdvancedOpen(event.currentTarget.open)}>
              <summary><RiArrowRightSLine size={17} aria-hidden="true" />고급 설정</summary>
              <div className="run-preset-advanced-body">
                <div className="form-group run-preset-reload" role="radiogroup" aria-label="바로 반영" data-usable={reloadChoice.usable || undefined}>
                  <span className="run-preset-field-label">바로 반영 <span className="run-preset-hint">(Java 수정을 재기동 없이)</span></span>
                  <div className="run-preset-reload-options">
                    {HOT_RELOAD_OPTIONS.map(option => {
                      const disabled = option.value !== 'off' && (!reloadChoice.usable || (option.value === 'enhanced' && !reloadChoice.enhanced && hotReload !== 'enhanced'))
                      return (
                        <label key={option.value} className="run-preset-reload-option" data-on={hotReload === option.value || undefined} data-disabled={disabled || undefined}
                          title={option.value === 'enhanced' && disabled && reloadChoice.usable ? reloadChoice.enhancedMissing : undefined}>
                          <input type="radio" name="run-preset-reload" value={option.value} checked={hotReload === option.value} disabled={disabled}
                            onChange={() => set({ hotReload: option.value })} />
                          <strong>{option.label}</strong>
                        </label>
                      )
                    })}
                  </div>
                  {reloadChoice.usable && hotReload !== 'off' && (
                    <small className="run-preset-hint run-preset-reload-reason">{HOT_RELOAD_OPTIONS.find(option => option.value === hotReload)?.detail}</small>
                  )}
                  {!reloadChoice.usable && <small className="run-preset-hint run-preset-reload-reason">{reloadChoice.reason}</small>}
                  {/* What 확장 needs, once the user turned hot reload on (otherwise it is the disabled option's tooltip) */}
                  {runtimesKnown && reloadChoice.usable && !reloadChoice.enhanced && hotReload !== 'off' && (
                    <div className="run-preset-reload-missing" data-selected={hotReload === 'enhanced' || undefined}>
                      <small>{reloadChoice.enhancedMissing}</small>
                      {reloadChoice.needsDownload && <button type="button" className="run-preset-link" onClick={() => toSettings()}>설정 &gt; 개발 도구에서 받기</button>}
                    </div>
                  )}
                  {hotReload !== 'off' && <small className="run-preset-hint">바로 반영을 켜면 이 실행에 IDE 디버거를 붙일 수 없습니다.</small>}
                </div>
                {draft.kind === 'tomcat' && <RunPresetTomcatAdvanced folder={folder} draft={draft} set={set} />}
                {usesMaven(draft) && <RunPresetMavenFields folder={folder} presetId={preset?.id ?? null} draft={draft} set={set} jdks={jdks} />}
                {!jdkUp && jdkField}
                <div className="form-group">
                  <label htmlFor="run-preset-env">환경 변수 <span className="run-preset-hint">(한 줄에 하나, 이름=값)</span></label>
                  <textarea id="run-preset-env" rows={2} value={draft.envText} placeholder="SPRING_PROFILES_ACTIVE=local"
                    onChange={event => set({ envText: event.target.value })} spellCheck={false} />
                  {secretEnvNames(draft.envText).length > 0 && (
                    <small className="run-preset-warn run-preset-secret-warn" role="note">{PLAIN_TEXT_WARNING} ({secretEnvNames(draft.envText).join(', ')})</small>
                  )}
                </div>
                <div className="run-preset-fields run-preset-run-settings">
                  <div className="form-group">
                    <label htmlFor="run-preset-log-encoding">로그 인코딩</label>
                    <select id="run-preset-log-encoding" value={draft.logEncoding} onChange={event => set({ logEncoding: event.target.value as LogEncoding })}>
                      {LOG_ENCODINGS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                  </div>
                  <div className="run-preset-switches">
                    <Switch on={draft.inAll} onChange={inAll => set({ inAll })} label="모두 실행에 포함" />
                    <small>단계와 기다림 조건은 실행 구성 메뉴의 기동 순서에서 정합니다.</small>
                  </div>
                </div>
              </div>
            </details>
            {/* Say once that entered runtime options are confirmed before they run. */}
            {/* A Maven mirror or -s applied from a diagnosis is run content too (main asks again for it) */}
            {(hasRunContent(draft) || (!!preset?.mavenMirrors?.length && draft.kind !== 'custom') || preset?.mavenUserSettings === false) && (
              <small className="run-preset-warn run-preset-confirm-note">실행 포트·VM 인자·직접 입력한 명령 등 실행에 적용되는 설정은 처음 실행할 때와 바뀐 뒤에 한 번 더 확인합니다.</small>
            )}
          </form>
          <div className="run-preset-footer">
            {error && <p className="run-preset-error" role="alert">{error}</p>}
            <div className="modal-actions">
              {tomcatHint && <p className="run-preset-tomcat-footer-hint" role="status">{tomcatHint}</p>}
              <button type="button" className="btn-secondary modal-btn" onClick={close} disabled={saving}>취소</button>
              {preset || !seed?.taskId
                ? <button form={formId} type="submit" className="btn-primary modal-btn" disabled={saving || needsTomcat}>{preset ? '저장' : '추가'}</button>
                : <>
                    <button type="button" className="btn-secondary modal-btn" disabled={saving || needsTomcat}
                      onClick={() => { startAfter.current = false; formRef.current?.requestSubmit() }}>추가만</button>
                    <button form={formId} type="submit" className="btn-primary modal-btn" disabled={saving || needsTomcat} onClick={() => { startAfter.current = true }}>추가하고 실행</button>
                  </>}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <label className="run-preset-switch">
      <input type="checkbox" role="switch" checked={on} onChange={event => onChange(event.target.checked)} />
      <span className="run-preset-switch-track" aria-hidden="true" />
      <span>{label}</span>
    </label>
  )
}
