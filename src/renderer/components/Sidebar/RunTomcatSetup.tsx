import { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { RiCloseLine, RiPlayCircleLine } from 'react-icons/ri'
import type { RunPreset, RunPresetResult, RunTomcatSetupProposal } from '../../types'
import { openSettingsTab } from '../../lib/settingsNavigation'
import { reloadProjectPresets, runPresetAction, runPresetApi } from '../../stores/runPresetStore'

type SetupResult = RunPresetResult & { preset?: RunPreset; cancelled?: true }

export function RunTomcatSetup({ folder, proposal }: { folder: string; proposal: RunTomcatSetupProposal }) {
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { id, revision, missing } = proposal
  const api = runPresetApi()

  async function change(operation: () => Promise<SetupResult> | undefined, start = false) {
    setBusy(true)
    setError('')
    try {
      const result = await operation()
      if (result?.cancelled) return
      if (!result?.ok) { setError(result?.error || 'Tomcat 실행 구성 제안을 처리하지 못했습니다.'); return }
      await reloadProjectPresets(folder)
      if (start && result.preset) {
        setOpen(false)
        await runPresetAction(folder, 'start', result.preset.id)
      }
    } catch {
      setError('Tomcat 실행 구성 제안을 처리하지 못했습니다.')
    } finally { setBusy(false) }
  }

  const refresh = () => api.runSetupRefresh?.(folder, id)
  const hasToolToInstall = missing.some(tool => tool !== 'jdk')
  const showTools = () => {
    setSettings(true)
    openSettingsTab('development', {
      ...(!missing.includes('tomcat') && missing.includes('mavenJdk') && { jdkFeature: 17 }),
      ...(!missing.includes('tomcat') && !missing.includes('mavenJdk') && missing.includes('jdk') && proposal.java >= 8 && { jdkFeature: proposal.java }),
      ...(missing.includes('tomcat') && { tomcatDownload: true, tomcatSeries: proposal.tomcatSeries }),
      onClose: () => { setSettings(false); void change(refresh) }
    })
  }

  return <Dialog.Root open={open && !settings} onOpenChange={value => { if (!busy && !settings) { setError(''); setOpen(value) } }}>
    <div className="run-preset-proposal-line run-tomcat-setup-card">
      <RiPlayCircleLine size={14} aria-hidden="true" />
      <span className="run-preset-proposal-text"><strong>Tomcat 실행 구성 제안</strong> · {proposal.by}</span>
      <Dialog.Trigger asChild><button type="button" className="run-preset-proposal-btn">검토</button></Dialog.Trigger>
    </div>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-overlay" />
      <Dialog.Content className="modal-content run-suggestions-dialog run-tomcat-setup-dialog">
        <Dialog.Title className="modal-title">Tomcat 실행 구성 제안</Dialog.Title>
        <Dialog.Close asChild>
          <button type="button" className="modal-close-btn" aria-label="닫기" disabled={busy}><RiCloseLine size={18} aria-hidden="true" /></button>
        </Dialog.Close>
        <Dialog.Description className="run-preset-hint">{proposal.by} · {proposal.name} · {proposal.relative === '.' ? '프로젝트 폴더' : proposal.relative}</Dialog.Description>
        <dl className="run-tomcat-setup-details">
          <dt>서버</dt><dd>Tomcat {proposal.tomcatVersion ?? proposal.tomcatSeries} · JDK {proposal.java}</dd>
          {proposal.jdkPath && <><dt>JDK 설치 폴더</dt><dd>{proposal.jdkPath}</dd></>}
          <dt>기동 전 빌드</dt><dd>{proposal.maven ?? 'Maven'} · <code>package</code> · Maven 실행 JDK {proposal.mavenJava}</dd>
          <dt>컴파일 JDK</dt><dd>JDK {proposal.java}</dd>
          <dt>배포 폴더</dt><dd><code>{proposal.webapp}</code></dd>
          <dt>접속 주소</dt><dd><code>http://127.0.0.1:{proposal.port}{proposal.contextPath}</code></dd>
          {proposal.contextXml && <><dt>컨텍스트 XML</dt><dd><code>{proposal.contextXml}</code></dd></>}
          {proposal.mirrors.map(({ repositoryId, url }) => (
            <div className="run-tomcat-setup-mirror" key={repositoryId}><dt>{repositoryId} 미러</dt><dd>{url}</dd></div>
          ))}
        </dl>
        {proposal.notice && <p className="run-preset-warn">{proposal.notice}</p>}
        {missing.length > 0 && <div className="run-tomcat-setup-missing">
          <strong>이 PC에서 필요한 도구</strong>
          <ul>
            {missing.includes('tomcat') && <li>Tomcat {proposal.tomcatSeries}</li>}
            {missing.includes('jdk') && <li>컴파일과 서버에 사용할 JDK {proposal.java}</li>}
            {missing.includes('mavenJdk') && <li>Maven 실행용 JDK 17 또는 21</li>}
            {missing.includes('maven') && <li>Maven</li>}
          </ul>
          <div className="modal-actions">
            {missing.includes('jdk') && <button type="button" className="btn-secondary modal-btn" disabled={busy}
              onClick={() => void change(() => api.runSetupChooseJdk?.(folder, id))}>JDK 설치 폴더 선택</button>}
            {(hasToolToInstall || (missing.includes('jdk') && proposal.java >= 8)) && <button type="button" className="btn-secondary modal-btn"
              disabled={busy} onClick={showTools}>개발 도구 열기</button>}
            <button type="button" className="btn-secondary modal-btn" disabled={busy} onClick={() => void change(refresh)}>다시 확인</button>
          </div>
        </div>}
        {error && <p className="run-preset-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn-secondary modal-btn" disabled={busy} onClick={() => void change(() => api.runSetupDiscard?.(folder, id))}>버리기</button>
          <button type="button" className="btn-primary modal-btn" disabled={busy || missing.length > 0}
            onClick={() => void change(() => api.runSetupApply?.(folder, id, revision), true)}>적용하고 실행</button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
