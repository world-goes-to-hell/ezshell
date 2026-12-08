export type OfficeImage = { mime: string; bytes: Uint8Array<ArrayBuffer>; alt?: string }
type OfficeCellImage = OfficeImage & { row: number; column: number }

export type OfficeDocumentBlock =
  | { kind: 'paragraph'; runs: Array<{ text: string; bold?: boolean; italic?: boolean; underline?: boolean }>; heading?: 1 | 2 | 3 | 4 | 5 | 6 }
  | { kind: 'table'; rows: string[][]; images?: OfficeCellImage[] }
  | ({ kind: 'image' } & OfficeImage)

export interface OfficeDocumentPreview {
  kind: 'document'
  blocks: OfficeDocumentBlock[]
  truncated?: boolean
}

export interface OfficeSheet {
  name: string
  rows: string[][]
  images?: OfficeCellImage[]
  links?: Array<{ row: number; column: number; url: string }>
  shortenedCells?: Array<[row: number, column: number]>
  truncated?: boolean
}

export interface OfficeSpreadsheetPreview {
  kind: 'spreadsheet'
  sheets: OfficeSheet[]
  truncated?: boolean
}

export type OfficeSlideItem = { x: number; y: number; width: number; height: number } & (
  | { kind: 'text'; text: string; fontSize?: number; bold?: boolean; color?: string }
  | ({ kind: 'image' } & OfficeImage)
  | { kind: 'shape'; fill?: string; stroke?: string; geometry?: 'ellipse' }
)

export interface OfficePresentationPreview {
  kind: 'presentation'
  slides: Array<{ title: string; width: number; height: number; items: OfficeSlideItem[]; background?: string }>
  truncated?: boolean
}

export type OfficePreviewData = OfficeDocumentPreview | OfficeSpreadsheetPreview | OfficePresentationPreview
