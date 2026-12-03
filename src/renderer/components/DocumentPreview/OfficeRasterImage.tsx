import { useEffect, useState } from 'react'
import type { OfficeImage } from '../../types'

export function OfficeRasterImage({ mime, bytes, alt, className }: OfficeImage & { className?: string }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const objectUrl = URL.createObjectURL(new Blob([bytes], { type: mime }))
    setUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [bytes, mime])
  return url ? <img className={className} src={url} alt={alt || ''} loading="lazy" draggable={false} /> : null
}
