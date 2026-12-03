import { useEffect, useRef, useState } from 'react'
import type { RocketChatAvatarRequest } from '../../types'

export function RocketChatAvatar({ name, request, className = '' }: {
  name: string
  request?: RocketChatAvatarRequest
  className?: string
}) {
  const { roomId, viewId, messageId } = request ?? {}
  const anchor = useRef<HTMLSpanElement>(null)
  const [src, setSrc] = useState('')

  useEffect(() => {
    setSrc('')
    const element = anchor.current
    if (!roomId || !element) return
    let disposed = false
    let url = ''
    const observer = new IntersectionObserver(entries => {
      if (disposed || !entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      const source = viewId && messageId ? { roomId, viewId, messageId } : { roomId }
      void window.electronAPI.rocketChatAvatar(source).then(result => {
        if (disposed || !result.success || !result.image) return
        url = URL.createObjectURL(new Blob([result.image.data], { type: result.image.type }))
        setSrc(url)
      }).catch(() => {})
    })
    observer.observe(element)
    return () => {
      disposed = true
      observer.disconnect()
      if (url) URL.revokeObjectURL(url)
    }
  }, [roomId, viewId, messageId])

  return <span ref={anchor} className={`rocketchat-picture ${className}`} aria-hidden="true">
    {src ? <img src={src} alt="" decoding="async" onError={() => setSrc('')} /> : [...name.trim()][0] || '?'}
  </span>
}
