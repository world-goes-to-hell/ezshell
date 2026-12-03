import { useEffect, useMemo, useRef, useState } from 'react'
import type { OfficeDocumentBlock, OfficeDocumentPreview, OfficeImage, OfficePreviewData } from '../../types'
import { OfficeSheets } from './OfficeSheets'
import { OfficeSlides } from './OfficeSlides'
import './OfficePreview.css'

function DocumentImage({ mime, bytes, alt }: OfficeImage) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const objectUrl = URL.createObjectURL(new Blob([bytes], { type: mime }))
    setUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [bytes, mime])
  return url ? <img src={url} alt={alt || ''} loading="lazy" /> : null
}

function DocumentBlock({ block, index }: { block: OfficeDocumentBlock; index: number }) {
  if (block.kind === 'image') return <DocumentImage {...block} />
  if (block.kind === 'table') {
    return <div className="office-document-table" tabIndex={0} aria-label="문서 표">
      <table><tbody>{block.rows.map((row, index) => <tr key={index}>
        {row.map((cell, column) => <td key={column}>{cell}</td>)}
      </tr>)}</tbody></table>
    </div>
  }
  const Element = block.heading ? `h${block.heading}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' : 'p'
  return <Element data-office-heading={block.heading ? index : undefined}>{block.runs.length ? block.runs.map((run, index) => <span key={index}
    className={[run.bold && 'office-run-bold', run.italic && 'office-run-italic', run.underline && 'office-run-underline'].filter(Boolean).join(' ')}>
    {run.text}
  </span>) : <br />}</Element>
}

function OfficeDocument({ document }: { document: OfficeDocumentPreview }) {
  const scroll = useRef<HTMLDivElement>(null)
  const headings = useMemo(() => document.blocks.flatMap((block, index) => {
    if (block.kind !== 'paragraph' || !block.heading) return []
    const label = block.runs.map(run => run.text).join('').trim().slice(0, 120)
    return label ? [{ index, label, level: block.heading }] : []
  }), [document.blocks])

  return <>
    {headings.length > 1 && <div className="office-document-tools">
      <select className="office-document-outline" aria-label="목차" value="" onChange={event => {
        const index = Number(event.currentTarget.value)
        scroll.current?.querySelector(`[data-office-heading="${index}"]`)?.scrollIntoView({ block: 'start' })
      }}>
        <option value="" disabled>목차</option>
        {headings.map(({ index, label, level }) => <option key={index} value={index}>
          {'　'.repeat(Math.min(3, level - 1))}{label}
        </option>)}
      </select>
    </div>}
    <div className="office-document-scroll" ref={scroll} tabIndex={0} aria-label="문서 본문">
      <article className="office-document">
        {document.blocks.length === 0 && <p role="status">표시할 문서 내용이 없습니다.</p>}
        {document.blocks.map((block, index) => <DocumentBlock block={block} index={index} key={index} />)}
        {document.truncated && <p className="office-document-limit" role="status">문서의 일부를 표시합니다.</p>}
      </article>
    </div>
  </>
}

export function OfficePreview({ document }: { document: OfficePreviewData }) {
  return <div className="office-preview" data-office-kind={document.kind}>
    {document.kind === 'spreadsheet' ? <OfficeSheets document={document} />
      : document.kind === 'presentation' ? <OfficeSlides document={document} />
        : <OfficeDocument document={document} />}
  </div>
}
