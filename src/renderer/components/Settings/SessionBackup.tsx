import { useState } from 'react'
import { RiDownload2Line, RiUpload2Line, RiFileTextLine } from 'react-icons/ri'
import { useSessionStore } from '../../stores/sessionStore'
import { useToastStore } from '../../stores/toastStore'
import './SessionBackup.css'
import { ExternalImportDialog } from './ExternalImportDialog'
import { BackupSessionTree } from './BackupSessionTree'
import { checkState, toggleMany } from '../../lib/backupTree'
import { UiSettingsBackup } from './UiSettingsBackup'

type BackupSection = 'export' | 'import' | 'external' | 'ui'

const BACKUP_SECTIONS: { id: BackupSection; label: string }[] = [
  { id: 'export', label: '세션 백업' },
  { id: 'import', label: '세션 가져오기' },
  { id: 'external', label: '다른 프로그램에서 가져오기' },
  { id: 'ui', label: '화면 설정' }
]

export function SessionBackup() {
  const { sessions, folders } = useSessionStore()
  const addToast = useToastStore(state => state.addToast)
  const [selectedSessions, setSelectedSessions] = useState<Set<string>>(new Set())
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge')
  const [isExporting, setIsExporting] = useState(false)
  const [isImporting, setIsImporting] = useState(false)
  // "다른 프로그램에서 가져오기" (Xshell, PuTTY, MobaXterm, Tabby, OpenSSH config)
  const [isExternalOpen, setIsExternalOpen] = useState(false)
  // The three jobs of this tab, one at a time (all on one page was a long scroll)
  const [section, setSection] = useState<BackupSection>('export')

  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const matches = query ? sessions.filter(s =>
    [s.name, s.username, s.host].some(value => value?.toLowerCase().includes(query))) : sessions
  const ids = matches.map(s => s.id)
  const checked = checkState(ids, selectedSessions)
  const selectedCount = ids.filter(id => selectedSessions.has(id)).length
  const hiddenCount = selectedSessions.size - selectedCount
  const toggleSelectAll = () => setSelectedSessions(toggleMany(ids, selectedSessions))

  const handleExport = async () => {
    if (selectedSessions.size === 0) {
      addToast({ type: 'error', title: '선택된 세션이 없습니다' })
      return
    }

    setIsExporting(true)
    try {
      const exportData = {
        sessions: sessions.filter(s => selectedSessions.has(s.id)),
        folders: folders,
        exportDate: new Date().toISOString(),
        version: '1.0'
      }

      const result = await window.electronAPI.exportSessions(exportData)
      if (result.success) {
        addToast({ type: 'success', title: `${selectedSessions.size}개 세션이 내보내졌습니다` })
      } else {
        addToast({ type: 'error', title: '세션 내보내기 실패' })
      }
    } catch (error) {
      console.error('Export error:', error)
      addToast({ type: 'error', title: '세션 내보내기 중 오류 발생' })
    } finally {
      setIsExporting(false)
    }
  }

  const handleImport = async () => {
    setIsImporting(true)
    try {
      const result = await window.electronAPI.importSessions(importMode)
      if (result.success) {
        addToast({ type: 'success', title: `${result.count}개 세션이 가져와졌습니다` })
        // Reload sessions from backend
        await useSessionStore.getState().loadFromBackend()
      } else if (result.cancelled) {
        // User cancelled, do nothing
      } else {
        addToast({ type: 'error', title: '세션 가져오기 실패' })
      }
    } catch (error) {
      console.error('Import error:', error)
      addToast({ type: 'error', title: '세션 가져오기 중 오류 발생' })
    } finally {
      setIsImporting(false)
    }
  }

  return (
    <div className="session-backup">
      <div className="theme-filter-tabs backup-tabs" role="tablist" aria-label="세션 백업">
        {BACKUP_SECTIONS.map(item => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={section === item.id}
            className={`theme-filter-tab ${section === item.id ? 'active' : ''}`}
            onClick={() => setSection(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Export Section */}
      {section === 'export' && (
      <div className="backup-section">
        <div className="backup-section-header">
          <h4>세션 내보내기</h4>
          <p>폴더 정보와 비밀번호가 포함된 JSON 파일입니다. 안전하게 보관하세요.</p>
        </div>

        <div className="session-selection">
          <div className="session-select-header">
            <input type="search" className="backup-search" aria-label="세션 검색" placeholder="세션 이름, 호스트, 계정 검색"
              value={search} onChange={event => setSearch(event.target.value)} />
            <label className="session-checkbox-label">
              <input
                type="checkbox"
                ref={node => { if (node) node.indeterminate = checked === 'some' }}
                checked={checked === 'all'}
                disabled={!ids.length}
                onChange={toggleSelectAll}
                className="session-checkbox"
              />
              <span>{query ? '검색 결과 선택' : '모두 선택'} ({selectedCount}/{ids.length})</span>
            </label>
          </div>

          <div className="session-list">
            {matches.length === 0 ? (
              <div className="session-list-empty">
                <RiFileTextLine size={32} />
                <p>{query ? '검색 결과가 없습니다' : '저장된 세션이 없습니다'}</p>
              </div>
            ) : (
              <BackupSessionTree key={query || undefined} filtering={!!query} folders={folders} sessions={matches} selected={selectedSessions} onChange={setSelectedSessions} />
            )}
          </div>
        </div>

        <div className="backup-export-actions">
          {query && hiddenCount > 0 && <span role="status">검색 결과 밖에서 선택한 {hiddenCount}개도 포함됩니다.</span>}
          <button
            className="backup-btn backup-btn-primary"
            onClick={handleExport}
            disabled={selectedSessions.size === 0 || isExporting}
          >
            <RiDownload2Line size={20} />
            {isExporting ? '내보내는 중...' : `선택한 세션 내보내기 (${selectedSessions.size})`}
          </button>
        </div>
      </div>
      )}

      {/* Import Section */}
      {section === 'import' && (
      <div className="backup-section">
        <div className="backup-section-header">
          <h4>세션 가져오기</h4>
          <p>JSON 파일에서 세션을 가져옵니다</p>
        </div>

        <div className="import-options">
          <label className="import-option">
            <input
              type="radio"
              name="importMode"
              value="merge"
              checked={importMode === 'merge'}
              onChange={(e) => setImportMode(e.target.value as 'merge' | 'replace')}
            />
            <div className="import-option-content">
              <div className="import-option-title">병합</div>
              <div className="import-option-desc">기존 세션을 유지하고 새 세션을 추가합니다</div>
            </div>
          </label>

          <label className="import-option">
            <input
              type="radio"
              name="importMode"
              value="replace"
              checked={importMode === 'replace'}
              onChange={(e) => setImportMode(e.target.value as 'merge' | 'replace')}
            />
            <div className="import-option-content">
              <div className="import-option-title">교체</div>
              <div className="import-option-desc">기존 세션을 모두 삭제하고 새 세션으로 교체합니다</div>
            </div>
          </label>
        </div>

        <button
          className="backup-btn backup-btn-secondary"
          onClick={handleImport}
          disabled={isImporting}
        >
          <RiUpload2Line size={20} />
          {isImporting ? '가져오는 중...' : '세션 가져오기'}
        </button>
      </div>
      )}

      {/* From other programs */}
      {section === 'external' && (
      <div className="backup-section">
        <div className="backup-section-header">
          <h4>다른 프로그램에서 가져오기</h4>
          <p>Xshell·Xftp·PuTTY·MobaXterm·Tabby·OpenSSH config 의 세션을 옮겨 옵니다. 저장된 비밀번호는 가져오지 않습니다.</p>
        </div>
        <button className="backup-btn backup-btn-secondary" onClick={() => setIsExternalOpen(true)}>
          <RiUpload2Line size={20} />
          다른 프로그램에서 가져오기…
        </button>
        {isExternalOpen && <ExternalImportDialog onClose={() => setIsExternalOpen(false)} />}
      </div>
      )}

      {/* Notes for the tab in view (other programs: its own dialog explains what is taken) */}
      {/* Theme, shortcuts, panel sizes (its own notes) */}
      {section === 'ui' && <UiSettingsBackup />}

      {section === 'import' && (
      <div className="backup-info">
        <h5>주의사항</h5>
        <ul>
          <li>교체 모드는 기존 세션을 모두 삭제합니다. 신중하게 선택하세요.</li>
          <li>폴더 정보도 함께 가져와집니다.</li>
        </ul>
      </div>
      )}
    </div>
  )
}
