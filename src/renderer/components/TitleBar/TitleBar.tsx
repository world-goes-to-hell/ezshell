import { RiSubtractFill, RiCheckboxBlankFill, RiCloseFill, RiSettings3Fill } from 'react-icons/ri'
// ?no-inline: emitted as a file; a small SVG would otherwise become a data: URL, which the page CSP (img-src 'self') blocks
import appIcon from '../../assets/app-icon.svg?no-inline'

interface TitleBarProps {
  onSettingsClick?: () => void
  title?: string
}

export function TitleBar({ onSettingsClick, title = 'ezShell' }: TitleBarProps) {
  const handleMinimize = () => window.electronAPI?.minimizeWindow()
  const handleMaximize = () => window.electronAPI?.maximizeWindow()
  const handleClose = () => window.electronAPI?.closeWindow()

  return (
    <div className="title-bar">
      <div className="title-bar-drag">
        <img className="title-bar-icon" src={appIcon} alt="" width={16} height={16} draggable={false} />
        <span className="title-bar-title">{title}</span>
      </div>
      <div className="title-bar-controls">
        {onSettingsClick && (
          <button type="button" className="title-bar-btn" title="설정" aria-label="설정" aria-haspopup="dialog"
            onClick={event => {
              event.currentTarget.focus({ preventScroll: true })
              onSettingsClick()
            }}>
            <RiSettings3Fill size={18} aria-hidden />
          </button>
        )}
        <button className="title-bar-btn title-bar-min" onClick={handleMinimize} title="최소화" aria-label="최소화">
          <RiSubtractFill size={18} />
        </button>
        <button className="title-bar-btn title-bar-max" onClick={handleMaximize} title="최대화" aria-label="최대화">
          <RiCheckboxBlankFill size={16} />
        </button>
        <button className="title-bar-btn title-bar-close" onClick={handleClose} title="닫기" aria-label="닫기">
          <RiCloseFill size={18} />
        </button>
      </div>
    </div>
  )
}
