import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  RiArrowDownSLine, RiArrowRightSLine, RiDatabase2Line, RiEyeLine, RiFolderLine, RiFileCodeLine, RiKey2Line, RiPlayLine, RiRefreshLine, RiSearchLine, RiTableLine
} from 'react-icons/ri'
import { SchemaCountMenu, TreeFilterMenu } from './TreeFilterMenu'
import { DbTreeSearch, type DbTreeMatch } from './DbTreeSearch'
import { isDatabaseShown, isSchemaShown, type TreeFilter } from '../../lib/dbTreeFilter'
import { matchesBinding } from '../../lib/shortcutMatch'
import { shortcutLabel } from '../../lib/shortcutModifiers'
import type { SerialQueue } from '../../lib/serialQueue'
import type { DbDatabase, DbSchema, DbTable, DbTableColumn } from '../../types/db'
import type { ConnectableEngine } from '../../lib/dbChoices'
import { createDbTreeMetadata, treeKey as key } from './dbTreeMetadata'

type Loaded<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; items: T }

interface DatabaseTreeProps {
  dbId: string
  engine: ConnectableEngine
  queue: SerialQueue
  /** False while a query runs: nothing new is read then */
  isIdle: boolean
  databases: Loaded<DbDatabase[]>
  /** The database queries run in */
  current: string
  /** PostgreSQL: the schema unqualified names go to in the current database */
  currentSchema: string
  onSetSchema: (database: string, schema: string) => void
  filter: TreeFilter
  onFilterChange: (filter: TreeFilter) => void
  onRefresh: () => void
  onSwitch: (database: string) => void
  onPreview: (database: string, schema: string, table: string) => void
  onInsert: (text: string) => void
  /** Copy the CREATE statements of a table, or of a whole schema when no table is given */
  onCopyDdl: (database: string, schema: string, table?: string) => void
  /** Width in pixels (the handle beside the tree changes it) */
  width: number
}

const failed = (result: { success: false; error: string } | undefined): Loaded<never> =>
  ({ status: 'error', message: result ? result.error : '읽지 못했습니다.' })
const FIND_KEYS = ['Ctrl', 'F']

/**
 * Every database the account may see, like DataGrip: database → schema → table → column
 * (MySQL: database → table → column, a database being its schema). Each level is read when opened;
 * a PostgreSQL database other than the current one is read over a short connection in main.
 */
export function DatabaseTree(props: DatabaseTreeProps) {
  const { dbId, engine, queue, isIdle, databases, current, filter } = props
  const [schemas, setSchemas] = useState<Record<string, Loaded<DbSchema[]>>>({})
  const [tables, setTables] = useState<Record<string, Loaded<DbTable[]>>>({})
  const [columns, setColumns] = useState<Record<string, Loaded<DbTableColumn[]>>>({})
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const [searchScope, setSearchScope] = useState<{ database?: string } | null>(null)
  const [revealTarget, setRevealTarget] = useState<DbTreeMatch | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const searchButton = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const treeBody = useRef<HTMLDivElement>(null)
  const revision = useRef(0)
  const metadata = useMemo(() => createDbTreeMetadata(dbId, queue), [dbId, queue])
  const shownDatabases = databases.status === 'ready' ? databases.items.filter(d => isDatabaseShown(filter, d)) : []
  const searchDatabase = shownDatabases.find(db => db.name === (searchScope?.database ?? current))?.name
    ?? (searchScope?.database === undefined ? shownDatabases[0]?.name : undefined)
  // The current database starts open, once its list is in (and again after a refresh)
  const didOpenCurrent = useRef(false)
  useEffect(() => {
    if (databases.status !== 'ready' || !current || didOpenCurrent.current) return
    didOpenCurrent.current = true
    if (databases.items.some(d => d.name === current)) openDatabase(current)
    // openDatabase reads only state set up above; running again on its identity would reopen it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [databases, current])

  const toggle = (id: string): boolean => {
    const isOpening = !open.has(id)
    setOpen(state => {
      const next = new Set(state)
      if (isOpening) next.add(id)
      else next.delete(id)
      return next
    })
    return isOpening
  }

  const loadSchemas = async (database: string, revealing = false): Promise<void> => {
    if (schemas[database]?.status === 'ready' || (!isIdle && !revealing)) return
    const generation = revision.current
    setSchemas(state => ({ ...state, [database]: { status: 'loading' } }))
    const result = await metadata.schemas(database)
    if (revision.current !== generation) return
    setSchemas(state => ({ ...state, [database]: result?.success ? { status: 'ready', items: result.schemas } : failed(result && !result.success ? result : undefined) }))
  }

  const loadTables = async (database: string, schema: string, revealing = false): Promise<void> => {
    const id = key(database, schema)
    if (tables[id]?.status === 'ready' || (!isIdle && !revealing)) return
    const generation = revision.current
    setTables(state => ({ ...state, [id]: { status: 'loading' } }))
    const result = await metadata.tables(database, schema)
    if (revision.current !== generation) return
    setTables(state => ({ ...state, [id]: result?.success ? { status: 'ready', items: result.tables } : failed(result && !result.success ? result : undefined) }))
  }

  const loadColumns = async (database: string, schema: string, table: string, revealing = false): Promise<void> => {
    const id = key(database, schema, table)
    if (columns[id]?.status === 'ready' || (!isIdle && !revealing)) return
    const generation = revision.current
    setColumns(state => ({ ...state, [id]: { status: 'loading' } }))
    const result = await metadata.columns(database, schema, table)
    if (revision.current !== generation) return
    setColumns(state => ({ ...state, [id]: result?.success ? { status: 'ready', items: result.columns } : failed(result && !result.success ? result : undefined) }))
  }

  const openDatabase = (database: string): void => {
    if (!toggle(key('db', database))) return
    if (engine === 'mysql') void loadTables(database, database)
    else void loadSchemas(database)
  }

  const refresh = (): void => {
    revision.current++
    metadata.clear()
    setSchemas({})
    setTables({})
    setColumns({})
    setOpen(new Set())
    setRevealTarget(null)
    didOpenCurrent.current = false
    props.onRefresh()
  }

  const openSearch = (source: HTMLElement, database?: string): void => {
    if (searchInput.current) {
      searchInput.current.focus()
      searchInput.current.select()
      return
    }
    returnFocus.current = source
    setSearchScope({ database })
  }

  const closeSearch = (): void => {
    setSearchScope(null)
    requestAnimationFrame(() => {
      if (searchInput.current) return
      const previous = returnFocus.current
      const target = previous?.isConnected ? previous : searchButton.current
      target?.focus({ preventScroll: true })
    })
  }

  const revealMatch = (match: DbTreeMatch): void => {
    const { database, schema, table, column } = match
    setOpen(state => {
      const next = new Set(state)
      next.add(key('db', database))
      if (engine !== 'mysql') next.add(key('s', database, schema))
      if (column !== undefined) next.add(key('t', key(database, schema, table)))
      return next
    })
    // Search has already read these branches. Reveal from the same cache even if a query is running.
    if (engine !== 'mysql') void loadSchemas(database, true)
    void loadTables(database, schema, true)
    if (column !== undefined) void loadColumns(database, schema, table, true)
    setSearchScope(null)
    setRevealTarget(match)
  }

  useLayoutEffect(() => {
    if (!revealTarget) return
    const { database, schema, table, column } = revealTarget
    const row = treeBody.current?.querySelector<HTMLElement>(
      `.is-table[data-ddl-database="${CSS.escape(database)}"][data-ddl-schema="${CSS.escape(schema)}"][data-ddl-table="${CSS.escape(table)}"]`)
    const target = column === undefined ? row
      : row?.closest('li')?.querySelector<HTMLElement>(`[data-tree-column="${CSS.escape(column)}"]`)
    if (!target) return
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest' })
    setRevealTarget(null)
  }, [revealTarget, open, schemas, tables, columns])

  const note = (state: Loaded<unknown> | undefined, depth: number) => {
    if (!state || state.status === 'ready') return null
    return (
      <div className={`db-tree-note${state.status === 'error' ? ' is-error' : ''}`} style={{ paddingLeft: 12 + depth * 14 }}>
        {state.status === 'loading' ? '읽는 중…' : state.message}
      </div>
    )
  }

  const renderTables = (database: string, schema: string, depth: number) => {
    const state = tables[key(database, schema)]
    if (state?.status !== 'ready') return note(state, depth)
    if (state.items.length === 0) return <div className="db-tree-note" style={{ paddingLeft: 12 + depth * 14 }}>테이블 없음</div>
    return (
      <ul role="group">
        {state.items.map(table => {
          const id = key(database, schema, table.name)
          const isOpen = open.has(key('t', id))
          const cols = columns[id]
          return (
            <li key={table.name} role="treeitem" aria-expanded={isOpen}>
              <div className="db-tree-line">
                <button type="button" className="db-tree-row is-table" style={{ paddingLeft: 8 + depth * 14 }}
                  data-ddl-database={database} data-ddl-schema={schema} data-ddl-table={table.name}
                  onClick={() => { if (toggle(key('t', id))) void loadColumns(database, schema, table.name) }}
                  onDoubleClick={() => props.onInsert(table.name)}>
                  {isOpen ? <RiArrowDownSLine size={14} /> : <RiArrowRightSLine size={14} />}
                  {table.kind === 'view' ? <RiEyeLine size={14} className="db-tree-icon" /> : <RiTableLine size={14} className="db-tree-icon" />}
                  <span className="db-tree-name">{table.name}</span>
                </button>
                <button type="button" className="db-icon-button db-tree-preview" disabled={!isIdle}
                  onClick={() => props.onCopyDdl(database, schema, table.name)} title="DDL 복사 (Ctrl+Shift+C)" aria-label={`${table.name} DDL 복사`}>
                  <RiFileCodeLine size={13} />
                </button>
                <button type="button" className="db-icon-button db-tree-preview" disabled={!isIdle}
                  onClick={() => props.onPreview(database, schema, table.name)} title="처음 100행 보기" aria-label={`${table.name} 처음 100행 보기`}>
                  <RiPlayLine size={13} />
                </button>
              </div>
              {isOpen && (cols?.status === 'ready' ? (
                <ul role="group">
                  {cols.items.map(column => (
                    <li key={column.name} role="treeitem" className="db-tree-column" style={{ paddingLeft: 22 + depth * 14 }}
                      data-tree-column={column.name} tabIndex={-1}
                      onDoubleClick={() => props.onInsert(column.name)} title={`${column.name} ${column.type}${column.isNullable ? '' : ' NOT NULL'}`}>
                      {column.isKey ? <RiKey2Line size={12} className="db-tree-key" aria-label="기본 키" /> : <span className="db-tree-key" />}
                      <span className="db-tree-name">{column.name}</span>
                      <span className="db-tree-type">{column.type}</span>
                    </li>
                  ))}
                </ul>
              ) : note(cols, depth + 1))}
            </li>
          )
        })}
      </ul>
    )
  }

  const renderSchemas = (database: string) => {
    const state = schemas[database]
    if (state?.status !== 'ready') return note(state, 1)
    const shown = state.items.filter(s => isSchemaShown(filter, database, s))
    if (shown.length === 0) return <div className="db-tree-note" style={{ paddingLeft: 26 }}>보이는 스키마가 없습니다 (거르기에서 고르세요)</div>
    return (
      <ul role="group">
        {shown.map(schema => {
          const id = key('s', database, schema.name)
          const isOpen = open.has(id)
          const isDefault = database === current && schema.name === props.currentSchema
          return (
            <li key={schema.name} role="treeitem" aria-expanded={isOpen}>
              <div className="db-tree-line">
                <button type="button" className={`db-tree-row${schema.isSystem ? ' is-system' : ''}${isDefault ? ' is-current' : ''}`} style={{ paddingLeft: 22 }}
                  data-ddl-database={database} data-ddl-schema={schema.name}
                  onClick={() => { if (toggle(id)) void loadTables(database, schema.name) }}
                  onDoubleClick={() => { if (!isDefault) props.onSetSchema(database, schema.name) }}
                  title={isDefault ? '기본 스키마: 테이블 이름만 써도 이 스키마에서 찾습니다' : '두 번 누르면 기본 스키마로 정합니다 (테이블 이름만 써도 됨)'}>
                  {isOpen ? <RiArrowDownSLine size={14} /> : <RiArrowRightSLine size={14} />}
                  <RiFolderLine size={14} className="db-tree-icon is-schema" />
                  <span className="db-tree-name">{schema.name}</span>
                </button>
                <button type="button" className="db-icon-button db-tree-preview" disabled={!isIdle}
                  onClick={() => props.onCopyDdl(database, schema.name)} title="스키마 전체 DDL 복사 (Ctrl+Shift+C)" aria-label={`${schema.name} 스키마 DDL 복사`}>
                  <RiFileCodeLine size={13} />
                </button>
                {isDefault && <span className="db-tree-tag">기본</span>}
              </div>
              {isOpen && renderTables(database, schema.name, 2)}
            </li>
          )
        })}
      </ul>
    )
  }

  // Ctrl+Shift+C on the table or schema that has the focus copies its DDL (DataGrip's key);
  // Ctrl+Shift+V does the same, as it was asked for
  const onTreeKey = (event: React.KeyboardEvent): void => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return
    const source = event.target as HTMLElement
    if (matchesBinding(event, FIND_KEYS)) {
      event.preventDefault()
      event.stopPropagation()
      openSearch(source, source.closest<HTMLElement>('[data-tree-database]')?.dataset.treeDatabase)
      return
    }
    if (searchScope && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeSearch()
      return
    }
    if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || !['c', 'v'].includes(event.key.toLowerCase())) return
    const row = source.closest<HTMLElement>('[data-ddl-schema]')
    if (!row) return
    event.preventDefault()
    event.stopPropagation()
    props.onCopyDdl(row.dataset.ddlDatabase ?? '', row.dataset.ddlSchema ?? '', row.dataset.ddlTable)
  }

  return (
    <nav className="db-tree" aria-label="데이터베이스" style={{ width: props.width }} onKeyDown={onTreeKey}>
      <div className="db-tree-header">
        <span>데이터베이스</span>
        <div className="db-tree-actions">
          <button ref={searchButton} type="button" className="db-icon-button" onClick={event => openSearch(event.currentTarget)}
            title={`테이블 및 컬럼 검색 (${shortcutLabel(FIND_KEYS)})`} aria-label="테이블 및 컬럼 검색" aria-expanded={searchScope !== null}>
            <RiSearchLine size={14} />
          </button>
          <TreeFilterMenu engine={engine} databases={databases.status === 'ready' ? databases.items : []}
            schemas={schemas} filter={filter} onFilterChange={props.onFilterChange} onLoadSchemas={(db) => void loadSchemas(db)} />
          <button type="button" className="db-icon-button" onClick={refresh} disabled={!isIdle} title="새로고침" aria-label="데이터베이스 목록 새로고침">
            <RiRefreshLine size={14} />
          </button>
        </div>
      </div>
      {searchScope && (
        <DbTreeSearch key={key(searchDatabase ?? '', String(revision.current))} database={searchDatabase} engine={engine} metadata={metadata}
          filter={filter} isIdle={isIdle} inputRef={searchInput} onClose={closeSearch} onReveal={revealMatch} />
      )}
      <div ref={treeBody} className="db-tree-body" tabIndex={0} hidden={searchScope !== null}>
        {databases.status !== 'ready' && note(databases, 0)}
        {databases.status === 'ready' && shownDatabases.length === 0 && <div className="db-tree-note">보이는 DB 가 없습니다 (거르기에서 고르세요)</div>}
        <ul role="tree">
          {shownDatabases.map(database => {
            const isOpen = open.has(key('db', database.name))
            const isCurrent = database.name === current
            const loadedSchemas = schemas[database.name]
            return (
              <li key={database.name} role="treeitem" aria-expanded={isOpen} data-tree-database={database.name}>
                <div className="db-tree-line">
                  <button type="button" className={`db-tree-row is-database${isCurrent ? ' is-current' : ''}${database.isSystem ? ' is-system' : ''}`}
                    {...(engine === 'mysql' ? { 'data-ddl-database': database.name, 'data-ddl-schema': database.name } : {})}
                    onClick={() => openDatabase(database.name)}
                    onDoubleClick={() => { if (!isCurrent) props.onSwitch(database.name) }}
                    title={isCurrent ? '쿼리를 실행하는 DB' : '두 번 누르면 이 DB 에서 쿼리를 실행합니다'}>
                    {isOpen ? <RiArrowDownSLine size={14} /> : <RiArrowRightSLine size={14} />}
                    <RiDatabase2Line size={14} className="db-tree-icon is-db" />
                    <span className="db-tree-name">{database.name}</span>
                  </button>
                  {engine !== 'mysql' && (
                    <SchemaCountMenu database={database.name} loaded={loadedSchemas} filter={filter}
                      onFilterChange={props.onFilterChange} onOpen={() => void loadSchemas(database.name)} />
                  )}
                  {isCurrent && <span className="db-tree-tag">현재</span>}
                </div>
                {isOpen && (engine === 'mysql' ? renderTables(database.name, database.name, 1) : renderSchemas(database.name))}
              </li>
            )
          })}
        </ul>
      </div>
    </nav>
  )
}
