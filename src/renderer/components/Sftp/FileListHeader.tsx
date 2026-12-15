import { Fragment, useLayoutEffect, useRef, type RefObject } from 'react'
import { RiArrowUpSLine, RiArrowDownSLine } from 'react-icons/ri'
import type { FileSort, FileSortKey } from '../../lib/fileSort'

interface Column {
  key: FileSortKey
  label: string
  className: string
  remoteOnly?: boolean
}

// Same order and width classes as the cells in each file row
const COLUMNS: Column[] = [
  { key: 'name', label: '이름', className: 'col-name' },
  { key: 'owner', label: '소유자', className: 'col-owner', remoteOnly: true },
  { key: 'permissions', label: '권한', className: 'col-permissions', remoteOnly: true },
  { key: 'modifyTime', label: '수정일', className: 'col-mtime' },
  { key: 'size', label: '크기', className: 'col-size' }
]

const maxWidth = 4096
const minWidth = (column: Column) => column.key === 'name' ? 100 : 52
const property = (column: Column) => '--sftp-' + column.className
const storageKey = (type: string, column: Column) => `sftp.column.${type}.${column.key}`

// Update the shared variables directly so dragging doesn't re-render the virtual file rows.
export function useFileColumnWidths(type: 'local' | 'remote', list: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const element = list.current!
    const restore = (event?: StorageEvent) => {
      if (event?.key && !event.key.startsWith(`sftp.column.${type}.`)) return
      for (const column of COLUMNS) {
        if (event?.key && event.key !== storageKey(type, column)) continue
        try {
          const value = Number(localStorage.getItem(storageKey(type, column)))
          if (value >= minWidth(column) && value <= maxWidth) {
            element.style.setProperty(property(column), value + 'px')
          } else element.style.removeProperty(property(column))
        } catch { /* Storage may be unavailable. */ }
      }
    }
    restore()
    const observer = new ResizeObserver(entries => {
      for (const { target } of entries) {
        target.nextElementSibling?.setAttribute('aria-valuenow', String((target as HTMLElement).offsetWidth))
      }
    })
    element.querySelectorAll('.file-list-header-cell').forEach(cell => observer.observe(cell))
    window.addEventListener('storage', restore)
    return () => {
      observer.disconnect()
      window.removeEventListener('storage', restore)
    }
  }, [type, list])

  return (column: Column, width: number | null, save = true) => {
    const value = width === null ? null : Math.max(minWidth(column), Math.min(maxWidth, Math.round(width)))
    const style = list.current!.style
    if (value === null) style.removeProperty(property(column))
    else style.setProperty(property(column), value + 'px')
    if (!save) return
    try {
      if (value === null) localStorage.removeItem(storageKey(type, column))
      else localStorage.setItem(storageKey(type, column), String(value))
    } catch { /* Keep the width for this panel. */ }
  }
}

interface FileListHeaderProps {
  type: 'local' | 'remote'
  resizeColumn: ReturnType<typeof useFileColumnWidths>
  sort: FileSort
  onSort: (key: FileSortKey) => void
}

/** Column headers for the SFTP file list; clicking one sorts by it, clicking again reverses. */
export function FileListHeader({ type, sort, onSort, resizeColumn }: FileListHeaderProps) {
  const drag = useRef<{ id: number, x: number, width: number } | null>(null)
  const columns = COLUMNS.filter(column => type === 'remote' || !column.remoteOnly)
  return (
    // Keys pressed on a header button belong to the button: the list's Enter/Backspace/arrow
    // shortcuts would otherwise cancel the click or navigate to the parent folder
    <div className="file-list-header" role="row" onKeyDown={(e) => e.stopPropagation()}>
      {columns.map(column => {
        const isActive = sort.key === column.key
        const SortIcon = sort.direction === 'asc' ? RiArrowUpSLine : RiArrowDownSLine
        return (
          <Fragment key={column.key}>
            <button
              type="button"
              role="columnheader"
              aria-sort={isActive ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
              className={`file-list-header-cell ${column.className} ${isActive ? 'is-sorted' : ''}`}
              // Keep focus on the list so its keyboard shortcuts keep working after sorting
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSort(column.key)}
              title={`${column.label} 기준 정렬`}
            >
              <span className="file-list-header-label">{column.label}</span>
              {isActive && <SortIcon size={14} aria-hidden="true" />}
            </button>
            <span
              className="file-column-handle"
              role="separator"
              aria-label={`${column.label} 열 너비`}
              aria-orientation="vertical"
              aria-valuemin={minWidth(column)}
              aria-valuemax={maxWidth}
              tabIndex={0}
              title={`${column.label} 열 너비 조절 · 더블클릭하면 기본 너비로 복원`}
              onPointerDown={e => {
                if (e.button !== 0 || !e.isPrimary) return
                e.preventDefault()
                e.currentTarget.setPointerCapture(e.pointerId)
                drag.current = { id: e.pointerId, x: e.clientX, width: e.currentTarget.previousElementSibling!.getBoundingClientRect().width }
              }}
              onPointerMove={e => {
                const start = drag.current
                if (start?.id === e.pointerId && e.currentTarget.hasPointerCapture(e.pointerId)) {
                  resizeColumn(column, start.width + e.clientX - start.x, false)
                }
              }}
              onLostPointerCapture={e => {
                const start = drag.current
                if (start?.id !== e.pointerId) return
                drag.current = null
                const width = e.currentTarget.previousElementSibling!.getBoundingClientRect().width
                if (width !== start.width) resizeColumn(column, width)
              }}
              onDoubleClick={() => resizeColumn(column, null)}
              onKeyDown={e => {
                if (e.key === 'Enter') resizeColumn(column, null)
                else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  const width = e.currentTarget.previousElementSibling!.getBoundingClientRect().width
                  resizeColumn(column, width + (e.key === 'ArrowLeft' ? -8 : 8))
                } else return
                e.preventDefault()
              }}
            />
          </Fragment>
        )
      })}
    </div>
  )
}
