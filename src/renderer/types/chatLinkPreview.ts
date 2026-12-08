import type { OfficePreviewData } from './officePreview'

interface ChatLinkPreviewMetadata {
  path: string
  name: string
  linked: boolean
  size: number | null
  modifiedAt: number
  line: number | null
}

export type ChatLinkPreviewData = ChatLinkPreviewMetadata & (
  | { kind: 'text'; text: string; truncated: boolean }
  | { kind: 'image' | 'pdf'; mime: string; data: Uint8Array<ArrayBuffer> }
  | { kind: 'office'; document: OfficePreviewData }
  | { kind: 'directory'; entries: { name: string; kind: 'directory' | 'file' | 'link' | 'other' }[]; truncated: boolean }
  | { kind: 'unavailable'; reason: 'too-large' | 'unsupported' }
  | { kind: 'unavailable'; reason: 'document-error'; message: string }
)

export type ChatLinkPreviewResult = { ok: true; preview: ChatLinkPreviewData } | { ok: false; error: string }
