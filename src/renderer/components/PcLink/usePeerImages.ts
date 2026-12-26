// The pictures written into a linked PC's chat: chosen, pasted or dropped here, sent over one by one
// when the line goes, and named to the other PC by the ids it gave back.
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from '../../stores/toastStore'

export interface PeerImage {
  key: string
  file: File
  /** blob: address of the thumbnail */
  url: string
  /** The other PC's id once it has the picture */
  remoteId?: string
}

const MAX_IMAGES = 8
const MAX_BYTES = 10 * 1024 * 1024
const TYPES = new Set(['image/png', 'image/jpeg'])

const base64Of = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
  reader.onerror = () => reject(reader.error)
  reader.readAsDataURL(file)
})

export function usePeerImages() {
  const [images, setImages] = useState<PeerImage[]>([])
  const imagesRef = useRef(images)
  imagesRef.current = images

  useEffect(() => () => imagesRef.current.forEach(image => URL.revokeObjectURL(image.url)), [])

  const add = useCallback((files: Iterable<File>) => {
    const picked = [...files]
    const usable = picked.filter(file => TYPES.has(file.type) && file.size <= MAX_BYTES)
    if (usable.length < picked.length) toast.error('첨부하지 못한 파일이 있습니다', 'PNG 또는 JPG 이미지(10MB 까지)만 보낼 수 있습니다.')
    const room = MAX_IMAGES - imagesRef.current.length
    if (usable.length > room) toast.error('이미지는 한 메시지에 8장까지입니다')
    const added = usable.slice(0, Math.max(0, room)).map(file => ({ key: crypto.randomUUID(), file, url: URL.createObjectURL(file) }))
    if (added.length) setImages(current => [...current, ...added])
  }, [])

  const remove = useCallback((key: string) => {
    imagesRef.current.filter(image => image.key === key).forEach(image => URL.revokeObjectURL(image.url))
    setImages(current => current.filter(image => image.key !== key))
  }, [])

  /** The chat was opened again: the other PC no longer has what was sent over */
  const forget = useCallback(() => setImages(current => current.map(({ remoteId: _, ...image }) => image)), [])

  /** Sends over what the other PC does not have yet; its ids in order, or null when one did not go */
  const upload = useCallback(async (send: (data: string) => Promise<string | null>) => {
    const ids: string[] = []
    for (const image of imagesRef.current) {
      const remoteId = image.remoteId ?? await base64Of(image.file).then(send).catch(() => null)
      if (!remoteId) return null
      ids.push(remoteId)
      setImages(current => current.map(item => item.key === image.key ? { ...item, remoteId } : item))
    }
    return ids
  }, [])

  const clear = useCallback(() => {
    imagesRef.current.forEach(image => URL.revokeObjectURL(image.url))
    setImages([])
  }, [])

  return { images, add, remove, upload, clear, forget }
}
