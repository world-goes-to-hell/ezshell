import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { RiArrowDownSLine, RiArrowRightSLine, RiDownloadLine, RiFolderOpenLine, RiGitBranchLine,
  RiLinksLine, RiMoreLine, RiPlayLine, RiRobot2Line, RiTerminalBoxLine } from 'react-icons/ri'
import { folderLabel, pathKey } from '../../lib/localWorkspaceTree'
import { OPEN_LOCAL_TERMINAL_EVENT, readLocalProjects, writeLocalProjects } from '../../lib/localProjectList'
import type { LocalAgent, NestedRepositoryPullResult, NestedRepositoryStatus } from '../../types'
import { changedRepository, checkNestedRepositoryRemote, pullNestedRepositories, pullPending, repositoryForPreset,
  setNestedRepositoryAutoFetch, setNestedRepositoryTrust, useNestedRepositories } from '../../stores/nestedRepositoryStore'
import { toast } from '../../stores/toastStore'
import { menuSections, TerminalContextMenu, type TerminalMenuEntry } from '../Terminal/TerminalContextMenu'
import { RepositoryBranchDialog } from './RepositoryBranchDialog'
import { NestedRepositoryRemoteDialog } from './NestedRepositoryRemoteDialog'
import { GitLoginButton } from './GitLoginButton'
import { needsGitLogin } from '../../lib/gitLogin'
import './NestedRepositories.css'

export function NestedRepositorySettings() {
  const enabled = useNestedRepositories(state => state.autoFetchEnabled)
  const [saving, setSaving] = useState(false)
  useEffect(() => { void setNestedRepositoryAutoFetch() }, [])
  return (
    <section className="settings-section">
      <h3 className="settings-section-title"><RiGitBranchLine size={18} /> 하위 Git 저장소</h3>
      <label className="nested-repositories-setting">
        <input type="checkbox" checked={enabled} disabled={saving} onChange={event => {
          setSaving(true)
          void setNestedRepositoryAutoFetch(event.target.checked).finally(() => setSaving(false))
        }} />
        신뢰한 로컬 작업의 자동 원격 확인 허용
      </label>
      <p className="settings-section-desc">각 로컬 작업에서 켤 수 있습니다. 창으로 돌아올 때 작업당 10분에 한 번까지 확인합니다.</p>
    </section>
  )
}

/** `sameAs`: the branch the project's own line already shows; the nested repositories' branch is then not repeated */
/**
 * The nested repositories on a project's line: their count (`showCount`: a folder that is not a Git
 * repository puts it in its Git mark instead) and how many have commits to pull. Their branches are on
 * their own cards below (2026-11-30 user request: the common branch read as the plain folder's own).
 */
export function NestedRepositorySummary({ project, showCount }: { project: string; showCount: boolean }) {
  const summary = useNestedRepositories(state => state.summaries[pathKey(project)])
  if (!summary?.count || (!showCount && summary.behind === 0)) return null
  return <span className="nested-repository-summary">
    {showCount && <span title={`하위 Git 저장소 ${summary.count}개`}>하위 {summary.count}개</span>}
    {summary.behind > 0 && <span className="nested-repository-behind" title={`받을 커밋이 있는 저장소 ${summary.behind}개`}>↓{summary.behind}개</span>}
  </span>
}

function NestedRepositoryBranchChip({ branch }: { branch: string }) {
  const sizeRef = useRef<HTMLSpanElement>(null)
  const [compact, setCompact] = useState(false)
  const short = branch.slice(branch.lastIndexOf('/') + 1)
  useLayoutEffect(() => {
    const size = sizeRef.current
    if (!size || short === branch) return
    const fit = () => setCompact(size.scrollWidth > size.clientWidth)
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(size)
    return () => observer.disconnect()
  }, [branch, short])
  return <span className="nested-repository-chip" data-kind="branch" title={branch}>
    <span ref={sizeRef} className="nested-repository-branch-size" aria-hidden="true">{branch}</span>
    <span className="nested-repository-branch-label">{compact ? short : branch}</span>
  </span>
}

export function NestedRepositoryRunChips({ root, relative, runningSince }: { root: string; relative: string; runningSince?: number }) {
  const id = pathKey(root)
  const group = useNestedRepositories(state => state.groups[id])
  const repository = repositoryForPreset(group, relative)
  const pulling = useNestedRepositories(state => repository ? pullPending(state.progress[id]?.[repository.folder]) : false)
  const lastPulled = useNestedRepositories(state => repository ? state.lastPulled[pathKey(repository.path)] : undefined)
  const restart = runningSince !== undefined && lastPulled !== undefined && runningSince < lastPulled
  if (!repository || repository.error !== undefined) return null
  const showBranch = repository.branch !== group?.branch || !repository.branch
  if (!showBranch && !repository.behind && !repository.changed && !restart) return null
  const branch = repository.branch ?? '분리된 HEAD'
  return <span className="nested-repository-chips">
    {showBranch && <NestedRepositoryBranchChip branch={branch} />}
    {repository.behind > 0 && <button className="nested-repository-chip" type="button" data-kind="behind" disabled={pulling}
      title={`${repository.folder} 최신 커밋 받기 (${repository.behind}개)`}
      onClick={event => { event.stopPropagation(); void pullNestedRepositories(root, [repository]) }}>↓{repository.behind}</button>}
    {repository.changed > 0 && <span className="nested-repository-chip" data-kind="dirty" title={`수정 ${repository.changed}개`}>수정</span>}
    {restart && <span className="nested-repository-chip" data-kind="dirty" title="새 커밋을 반영하려면 재기동하세요.">재기동 필요</span>}
  </span>
}

function pullLabel(result: NestedRepositoryPullResult) {
  switch (result.kind) {
    case 'queued': return '대기'
    case 'running': return '받는 중'
    case 'received': return `받음 ${result.count}`
    case 'skipped': return '건너뜀'
    case 'failed': return '실패'
  }
}

/** A failed pull or fetch: the remote address is often why (http://, a moved server) */
function RemoteAction({ folder, open }: { folder: string; open: (folder: string) => void }) {
  return <button type="button" className="nested-repository-result-action" onClick={() => open(folder)}
    aria-label={`${folder} 원격 주소 바꾸기`}>원격 주소 바꾸기</button>
}

export function NestedRepositoryList({ root, onAddPreset, onSelectRepository }: {
  root: string
  onAddPreset: (relative: string) => void
  onSelectRepository?: (path: string) => void
}) {
  const id = pathKey(root)
  const group = useNestedRepositories(state => state.groups[id])
  const progress = useNestedRepositories(state => state.progress[id])
  const trusted = useNestedRepositories(state => group ? !!state.trusted[pathKey(group.project)] : false)
  const autoFetchEnabled = useNestedRepositories(state => state.autoFetchEnabled)
  const [savingTrust, setSavingTrust] = useState(false)
  const [checkingRemote, setCheckingRemote] = useState(false)
  // The worktree stays the same when opening one of its repositories in another terminal.
  const view = useNestedRepositories(state => state.listViews[id])
  const { expanded, showAll } = view ?? { expanded: false, showAll: false }
  const updateView = (change: Partial<{ expanded: boolean; showAll: boolean }>) => {
    useNestedRepositories.setState(state => ({
      listViews: { ...state.listViews, [id]: { expanded: false, showAll: false, ...state.listViews[id], ...change } }
    }))
  }
  const [menu, setMenu] = useState<{ repository: NestedRepositoryStatus; position: { x: number; y: number } } | null>(null)
  const [branchFolder, setBranchFolder] = useState<string | null>(null)
  const [remoteFolder, setRemoteFolder] = useState<string | null>(null)
  if (!group?.repositories.length) return null
  const { repositories, branch } = group
  const active = repositories.some(repo => pullPending(progress?.[repo.folder]))
  const shown = repositories.filter(repo => showAll || changedRepository(repo, branch) || progress?.[repo.folder])

  const openMenu = (event: MouseEvent<HTMLElement>, repository: NestedRepositoryStatus) => {
    event.preventDefault()
    event.stopPropagation()
    const rect = event.clientX === 0 && event.clientY === 0 || event.currentTarget instanceof HTMLButtonElement
      ? event.currentTarget.getBoundingClientRect() : null
    setMenu({ repository, position: { x: rect?.left ?? event.clientX, y: rect?.bottom ?? event.clientY } })
  }
  const openTerminal = (repository: NestedRepositoryStatus, agent?: LocalAgent) => {
    const name = folderLabel(repository.path)
    const branch = repository.error === undefined ? repository.branch : null
    const workspaceLabel = !agent && branch ? `${name} · ${branch}` : name
    window.dispatchEvent(new CustomEvent(OPEN_LOCAL_TERMINAL_EVENT, {
      detail: { cwd: repository.path, workspaceLabel, agent }
    }))
  }
  const promote = (repository: NestedRepositoryStatus) => {
    const current = readLocalProjects()
    if (current.some(folder => pathKey(folder) === pathKey(repository.path))) return
    if (!writeLocalProjects([repository.path, ...current])) toast.error('로컬 작업을 추가하지 못했습니다.')
  }
  const openExplorer = async (repository: NestedRepositoryStatus) => {
    const result = await window.electronAPI.localProjectOpenFolder?.(repository.path).catch(() => undefined)
    if (!result?.success) toast.error('파일 탐색기로 열지 못했습니다', result?.error)
  }

  return (
    <section className="nested-repositories" data-nested-root={root} aria-label="하위 저장소">
      <button className="nested-repositories-toggle" type="button" aria-expanded={expanded}
        onClick={() => updateView({ expanded: !expanded })}>
        {expanded ? <RiArrowDownSLine size={13} /> : <RiArrowRightSLine size={13} />} 저장소 {repositories.length}개
      </button>
      {expanded && <>
        <div className="nested-repositories-controls nested-repository-remote-controls">
          {group.manualOnly ? <span title="승인한 폴더 밖의 워크트리입니다.">수동 확인만</span> :
          <label className="nested-repository-trust" title={autoFetchEnabled ? undefined : '설정에서 모든 자동 원격 확인을 껐습니다.'}>
            <input type="checkbox" role="switch" checked={trusted} disabled={savingTrust} onChange={event => {
              setSavingTrust(true)
              void setNestedRepositoryTrust(group.project, event.target.checked).finally(() => setSavingTrust(false))
            }} />
            자동으로 원격 확인
          </label>}
          <button type="button" className="nested-repository-pull" disabled={checkingRemote || active}
            onClick={() => {
              setCheckingRemote(true)
              void checkNestedRepositoryRemote(group.project).finally(() => setCheckingRemote(false))
            }}>
            {checkingRemote ? '확인 중…' : '원격 확인'}
          </button>
        </div>
        <div className="nested-repositories-controls">
          <div className="nested-repository-filter" role="group" aria-label="저장소 필터">
            <button type="button" aria-pressed={!showAll} onClick={() => updateView({ showAll: false })}>다른 것</button>
            <button type="button" aria-pressed={showAll} onClick={() => updateView({ showAll: true })}>전체</button>
          </div>
          <button type="button" className="nested-repository-pull" disabled={active}
            onClick={() => void pullNestedRepositories(root, repositories)}><RiDownloadLine size={12} /> 모두 최신으로</button>
        </div>
        {shown.length > 0 ? <ul className="nested-repository-list">
          {shown.map(repo => {
            const result = progress?.[repo.folder]
            const state = repo.error === undefined ? repo : null
            return <li key={repo.folder} className="nested-repository-row" data-nested-repo={repo.folder}
              onContextMenu={event => openMenu(event, repo)}>
              <div className="nested-repository-main">
                <button type="button" className="nested-repository-open" aria-label={`${repo.folder}에서 터미널 열기`}
                  title={repo.path} onClick={() => openTerminal(repo)}>
                  <RiGitBranchLine size={13} aria-hidden="true" />
                  <span className="nested-repository-name">{repo.folder}</span>
                </button>
                {state && <button type="button" className="nested-repository-ref" data-different={state.branch !== branch || undefined}
                  aria-label={`${repo.folder} 브랜치 변경`} title={`${state.branch ?? '분리된 HEAD'} · 브랜치 변경`}
                  onClick={() => setBranchFolder(repo.folder)}>
                  {state.branch ?? '분리된 HEAD'}
                </button>}
              </div>
              <span className="nested-repository-changes">
                {!!state?.ahead && <span title="로컬이 앞선 커밋">↑{state.ahead}</span>}
                {!!state?.behind && <span className="nested-repository-behind" title="받을 커밋">↓{state.behind}</span>}
                {!!state?.changed && <span className="nested-repository-dirty" title="수정한 파일">수정 {state.changed}</span>}
              </span>
              <button type="button" className="nested-repository-more" aria-label={`${repo.folder} 메뉴`}
                onClick={event => openMenu(event, repo)}><RiMoreLine size={14} /></button>
              {result && <span className="nested-repository-result" data-result={result.kind}
                data-reason={result.kind === 'skipped' ? result.reason : undefined} role="status">
                {pullLabel(result)}{'message' in result && ` · ${result.message}`}
                {result.kind === 'failed' && needsGitLogin(result.message) && <GitLoginButton directory={repo.path} label={repo.folder} />}
                {result.kind === 'failed' && <RemoteAction folder={repo.folder} open={setRemoteFolder} />}
              </span>}
              {!result && repo.error && <span className="nested-repository-result" data-result="failed">{repo.error}</span>}
              {!result && state?.fetchError && <span className="nested-repository-result" data-result="failed">가져오기 실패 · {state.fetchError}
                {needsGitLogin(state.fetchError) && <GitLoginButton directory={repo.path} label={repo.folder} />}
                <RemoteAction folder={repo.folder} open={setRemoteFolder} /></span>}
              {!result && state?.upstreamGone && <span className="nested-repository-result" data-result="skipped">원격 브랜치가 지워졌습니다.</span>}
            </li>
          })}
        </ul> : <p className="nested-repository-empty">다른 저장소가 없습니다.</p>}
      </>}
      {menu && <TerminalContextMenu position={menu.position} onClose={() => setMenu(null)}
        target={{ name: menu.repository.folder, hint: '하위 저장소', items: [] }}
        top={menuSections<TerminalMenuEntry>(
          onSelectRepository ? [{ label: '작업 공간에서 보기', icon: RiFolderOpenLine, onSelect: () => onSelectRepository(menu.repository.path) }] : [],
          [
            { label: '로컬 터미널 열기', icon: RiTerminalBoxLine, onSelect: () => openTerminal(menu.repository) },
            { label: '최신으로 받기', icon: RiDownloadLine, disabled: pullPending(progress?.[menu.repository.folder]),
              onSelect: () => void pullNestedRepositories(root, [menu.repository]) },
            { label: '에이전트 열기', icon: RiRobot2Line, items: [
              { label: 'Claude Code', icon: RiRobot2Line, onSelect: () => openTerminal(menu.repository, 'claude') },
              { label: 'Codex', icon: RiRobot2Line, onSelect: () => openTerminal(menu.repository, 'codex') }
            ] }
          ],
          [{ label: '파일 탐색기로 열기', icon: RiFolderOpenLine, onSelect: () => void openExplorer(menu.repository) }],
          [
            { label: '브랜치 변경…', icon: RiGitBranchLine, onSelect: () => setBranchFolder(menu.repository.folder) },
            { label: '원격 주소…', icon: RiLinksLine, onSelect: () => setRemoteFolder(menu.repository.folder) },
            { label: '기동 설정…', icon: RiPlayLine, onSelect: () => onAddPreset(menu.repository.folder) },
            { label: '따로 로컬 작업으로 올리기', icon: RiFolderOpenLine, onSelect: () => promote(menu.repository) }
          ]
        )} />}
      {branchFolder && <RepositoryBranchDialog project={group.project} root={root} folder={branchFolder}
        onClose={() => setBranchFolder(null)} />}
      {remoteFolder && <NestedRepositoryRemoteDialog project={group.project} root={root} folder={remoteFolder}
        directory={repositories.find(repo => repo.folder === remoteFolder)?.path}
        onClose={() => setRemoteFolder(null)} />}
    </section>
  )
}
