import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { RiCloseLine, RiEyeLine, RiKey2Line, RiListUnordered, RiSearchLine, RiTableLine } from 'react-icons/ri'
import type { ConnectableEngine } from '../../lib/dbChoices'
import { isSchemaShown, type TreeFilter } from '../../lib/dbTreeFilter'
import type { DbTable, DbTableColumn } from '../../types/db'
import { treeKey, type DbTreeMetadata } from './dbTreeMetadata'

export interface DbTreeMatch {
  database: string
  schema: string
  table: string
  column?: string
}

type TableEntry = { schema: string; table: DbTable; columns?: DbTableColumn[] }
type Scan = { filter: TreeFilter; entries: TableEntry[]; checked: number; missed: number; done: boolean }

interface DbTreeSearchProps {
  database: string | undefined
  engine: ConnectableEngine
  metadata: DbTreeMetadata
  filter: TreeFilter
  isIdle: boolean
  inputRef: RefObject<HTMLInputElement | null>
  onClose: () => void
  onReveal: (match: DbTreeMatch) => void
}

const RESULT_PAGE = 100
const START_DELAY_MS = 200
const UPDATE_INTERVAL_MS = 120

/** Searching a database uses the same read-only metadata as expanding the tree. */
function useSearchCatalog({ database, engine, metadata, filter, isIdle }: DbTreeSearchProps, active: boolean) {
  const [scan, setScan] = useState<Scan | null>(null)
  const finishedFilter = useRef<TreeFilter | null>(null)

  useEffect(() => {
    if (!active || !database || !isIdle || finishedFilter.current === filter) return
    let cancelled = false
    const load = async (database: string) => {
      const entries: TableEntry[] = []
      let missed = 0
      let checked = 0
      let lastUpdate = 0
      const publish = (done = false) => {
        lastUpdate = performance.now()
        setScan({ filter, entries: entries.slice(), checked, missed, done })
      }

      let scopes = [database]
      if (engine !== 'mysql') {
        const schemas = await metadata.schemas(database)
        if (cancelled) return
        if (!schemas?.success) missed++
        scopes = schemas?.success ? schemas.schemas.filter(schema => isSchemaShown(filter, database, schema)).map(schema => schema.name) : []
      }
      for (const schema of scopes) {
        const tables = await metadata.tables(database, schema)
        if (cancelled) return
        if (tables?.success) entries.push(...tables.tables.map(table => ({ schema, table })))
        else missed++
      }

      // Show table names before checking columns. Never queue the entire scan against the DB.
      publish()
      for (const [index, entry] of entries.entries()) {
        const columns = await metadata.columns(database, entry.schema, entry.table.name)
        if (cancelled) return
        checked++
        if (columns?.success) entries[index] = { ...entry, columns: columns.columns }
        else missed++
        if (performance.now() - lastUpdate >= UPDATE_INTERVAL_MS) publish()
      }
      if (!missed) finishedFilter.current = filter
      publish(true)
    }
    const timer = window.setTimeout(() => void load(database), START_DELAY_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [active, database, engine, filter, isIdle, metadata])

  return scan?.filter === filter ? scan : null
}

export function DbTreeSearch(props: DbTreeSearchProps) {
  const { database, engine, isIdle, inputRef, onClose, onReveal } = props
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(RESULT_PAGE)
  const resultsRef = useRef<HTMLUListElement>(null)
  const term = query.trim().toLowerCase()
  const scan = useSearchCatalog(props, Boolean(term))
  const matches = useMemo(() => {
    if (!term || !database || !scan) return []
    const found: Array<{ target: DbTreeMatch; name: string; detail: string; Icon: typeof RiTableLine }> = []
    const includes = (name: string, path: string) => (term.includes('.') ? path : name).toLowerCase().includes(term)
    for (const { schema, table, columns } of scan.entries) {
      const target = { database, schema, table: table.name }
      const tablePath = `${schema}.${table.name}`
      if (includes(table.name, tablePath)) {
        found.push({ target, name: table.name, detail: engine === 'mysql' ? '테이블' : schema,
          Icon: table.kind === 'view' ? RiEyeLine : RiTableLine })
      }
      for (const column of columns ?? []) {
        if (includes(column.name, `${tablePath}.${column.name}`)) {
          found.push({ target: { ...target, column: column.name }, name: column.name,
            detail: engine === 'mysql' ? table.name : tablePath, Icon: column.isKey ? RiKey2Line : RiListUnordered })
        }
      }
    }
    return found
  }, [database, engine, scan, term])

  return (
    <>
      <div className="db-tree-search">
        <RiSearchLine size={14} aria-hidden="true" />
        <input ref={inputRef} type="text" aria-label="테이블 및 컬럼 검색" placeholder="테이블 또는 컬럼 이름"
          value={query} spellCheck={false} autoFocus
          onChange={event => { setQuery(event.target.value); setLimit(RESULT_PAGE) }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || matches.length === 0) return
            if (event.key === 'Enter' || event.key === 'ArrowDown') {
              event.preventDefault()
              if (event.key === 'Enter') onReveal(matches[0].target)
              else resultsRef.current?.querySelector('button')?.focus()
            }
          }} />
        <button type="button" className="db-icon-button" onClick={onClose} title="검색 닫기 (Esc)" aria-label="검색 닫기">
          <RiCloseLine size={15} />
        </button>
      </div>
      <div className="db-tree-body">
        <div className="db-tree-note db-tree-search-scope" title={database}>{database ?? '검색할 데이터베이스가 없습니다'}</div>
        {database && term && (
          <>
            <div className="db-tree-note" role="status">
              {scan?.done ? (matches.length ? `${matches.length}개 일치` : scan.missed ? '읽은 항목에 일치하는 결과가 없습니다' : '일치하는 테이블이나 컬럼이 없습니다')
                : !isIdle ? '현재 작업이 끝나면 검색을 이어갑니다'
                : scan ? `컬럼 검색 중… ${scan.checked}/${scan.entries.length}` : '테이블 목록을 읽는 중…'}
            </div>
            {scan?.missed ? <div className="db-tree-note is-error">일부 메타데이터를 읽지 못했습니다.</div> : null}
            <ul ref={resultsRef} aria-label="검색 결과">
              {matches.slice(0, limit).map(({ target, name, detail, Icon }) => (
                <li key={treeKey(target.schema, target.table, target.column ?? '')}>
                  <button type="button" className="db-tree-row db-tree-match"
                    title={target.column ? `컬럼 · ${detail}.${name}` : `테이블 · ${target.schema}.${name}`}
                    onClick={() => onReveal(target)}>
                    <Icon className="db-tree-icon" size={14} aria-hidden="true" />
                    <span className="db-tree-match-label">
                      <span className="db-tree-name">{name}</span>
                      <span className="db-tree-match-detail">{detail}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {matches.length > limit && (
              <button type="button" className="db-tree-row db-tree-match" onClick={() => {
                setLimit(limit + RESULT_PAGE)
                requestAnimationFrame(() => resultsRef.current?.querySelector<HTMLButtonElement>(`li:nth-child(${limit + 1}) button`)?.focus())
              }}>검색 결과 더 보기</button>
            )}
          </>
        )}
      </div>
    </>
  )
}
