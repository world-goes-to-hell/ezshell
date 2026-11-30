import type { SerialQueue } from '../../lib/serialQueue'
import type { DbResult } from '../../types/db'

export const treeKey = (...parts: string[]): string => parts.join('\u0000')

/** Share the tree's metadata with search. A successful read is kept until the tree is refreshed. */
function cachedRead<Args extends string[], T>(
  queue: SerialQueue, load: (...args: Args) => Promise<DbResult<T>> | undefined
) {
  const cache = new Map<string, Promise<DbResult<T> | undefined>>()
  return {
    read(...args: Args) {
      const id = treeKey(...args)
      const pending = cache.get(id)
      if (pending) return pending
      const request = queue.run(async () => load(...args)).catch(() => undefined)
      cache.set(id, request)
      void request.then(result => {
        if (!result?.success && cache.get(id) === request) cache.delete(id)
      })
      return request
    },
    clear: () => cache.clear()
  }
}

export function createDbTreeMetadata(dbId: string, queue: SerialQueue) {
  const schemas = cachedRead(queue, (database: string) => window.electronAPI.dbSchemas?.(dbId, database))
  const tables = cachedRead(queue, (database: string, schema: string) => window.electronAPI.dbTables?.(dbId, database, schema))
  const columns = cachedRead(queue, (database: string, schema: string, table: string) => window.electronAPI.dbColumns?.(dbId, database, schema, table))
  return {
    schemas: schemas.read,
    tables: tables.read,
    columns: columns.read,
    clear() {
      schemas.clear()
      tables.clear()
      columns.clear()
    }
  }
}

export type DbTreeMetadata = ReturnType<typeof createDbTreeMetadata>
