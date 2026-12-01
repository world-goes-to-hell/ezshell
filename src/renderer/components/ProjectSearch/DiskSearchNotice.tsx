// What the "이 PC" tab shows above its results: how to turn the service on, that it needs updating, or how far
// it has read the drives. A step the user has to take is shown large, with its button.
import { RiShieldKeyholeLine } from 'react-icons/ri'
import type { DiskSearch } from './useDiskSearch'

const entriesText = (count: number) => count >= 10_000 ? `${Math.round(count / 10_000)}만 개` : `${count.toLocaleString('ko-KR')}개`

function Action({ title, detail, button, disk }: { title: string; detail: string; button?: string; disk: DiskSearch }) {
  return (
    <div className="project-search-disk-action" role="status">
      <RiShieldKeyholeLine size={22} aria-hidden="true" />
      <div>
        <strong>{title}</strong>
        <p>{detail}</p>
      </div>
      {button && <button type="button" className="project-search-disk-button" disabled={disk.busy}
        onMouseDown={event => event.preventDefault()} onClick={disk.enable}>
        {disk.busy ? '관리자 권한 확인 중…' : button}
      </button>}
    </div>
  )
}

export function DiskSearchNotice({ disk, recent = false, recentNeedsUpdate = false }: {
  disk: DiskSearch; recent?: boolean; recentNeedsUpdate?: boolean
}) {
  const { status, notice } = disk
  const message = notice ? <div className="project-search-disk-notice" role="alert">{notice}</div>
    : disk.info ? <div className="project-search-disk-notice" role="status">{disk.info}</div> : null
  if (!status) return message || <div className="project-search-disk-notice">색인기 상태를 확인하는 중…</div>
  const UAC = '누르면 Windows 관리자 권한 확인 창이 한 번 뜹니다. 서비스는 파일 이름만 읽고, 다른 사용자의 폴더는 결과에 넣지 않습니다. 관리자만 열 수 있는 폴더의 이름은 결과에 나올 수 있습니다.'
  switch (status.state) {
    case 'unsupported':
      return <div className="project-search-disk-notice">이 PC 전체 검색은 Windows 에서만 쓸 수 있습니다.</div>
    case 'missing':
      return <div className="project-search-disk-notice">이 빌드에는 색인기가 들어 있지 않습니다. (개발 중이면 <code>npm run build:indexer</code>)</div>
    case 'off':
      return <>{message}<Action disk={disk} title="빠른 전체 검색이 꺼져 있습니다"
        detail={`이 PC 의 모든 드라이브에서 파일 이름을 바로 찾으려면 켜 주세요. ${UAC}`} button="빠른 전체 검색 켜기" /></>
    case 'stopped':
      return <>{message}<Action disk={disk} title="색인기 서비스가 멈춰 있습니다" detail={`다시 켜면 서비스를 새로 등록하고 시작합니다. ${UAC}`} button="다시 켜기" /></>
    case 'refused':
      return <div className="project-search-disk-notice" role="alert">색인기가 아닌 다른 프로그램이 같은 연결 이름을 쓰고 있어 연결하지 않았습니다. PC 를 다시 시작한 뒤 열어 주세요.</div>
    case 'lost':
      return <div className="project-search-disk-notice" role="alert">색인기 연결이 끊겼습니다. 이 탭을 다시 열면 다시 연결합니다.</div>
    default: {
      const volumes = status.volumes ?? []
      const reading = status.state === 'indexing'
        ? <div className="project-search-disk-notice">드라이브를 읽는 중… {volumes.map(volume => `${volume.root.replace('\\', '')} ${volume.ready ? entriesText(volume.entries) : volume.error ? '읽지 못함' : '읽는 중'}`).join(' · ')}</div>
        : null
      const update = (status.update || recentNeedsUpdate)
        ? <Action disk={disk} title="색인기를 업데이트해야 합니다"
            detail={(recent ? '최근 파일을 보려면 새 색인기가 필요합니다. ' : '앱과 함께 새 색인기가 왔습니다. 지금 것으로도 검색은 됩니다. ') + UAC}
            button="색인기 업데이트" />
        : null
      return <>{message}{update}{reading}</>
    }
  }
}
