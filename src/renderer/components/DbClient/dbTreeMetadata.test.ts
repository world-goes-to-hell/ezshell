import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSerialQueue } from '../../lib/serialQueue'
import type { DbResult, DbTableColumn } from '../../types/db'
import { createDbTreeMetadata } from './dbTreeMetadata'

const columns: DbResult<{ columns: DbTableColumn[] }> = {
  success: true,
  columns: [{ name: 'email', type: 'text', isNullable: false, isKey: false }]
}

afterEach(() => vi.unstubAllGlobals())

describe('DB tree metadata', () => {
  it('shares an in-flight read and its result between search and tree expansion', async () => {
    const dbColumns = vi.fn().mockResolvedValue(columns)
    vi.stubGlobal('window', { electronAPI: { dbColumns } })
    const metadata = createDbTreeMetadata('id', createSerialQueue())

    const search = metadata.columns('shop', 'public', 'customers')
    expect(metadata.columns('shop', 'public', 'customers')).toBe(search)
    expect(await search).toEqual(columns)
    await metadata.columns('shop', 'public', 'customers')
    expect(dbColumns).toHaveBeenCalledExactlyOnceWith('id', 'shop', 'public', 'customers')
  })

  it('keeps schemas and databases distinct and retries failures', async () => {
    const dbColumns = vi.fn().mockResolvedValueOnce({ success: false, error: 'unavailable' }).mockResolvedValue(columns)
    vi.stubGlobal('window', { electronAPI: { dbColumns } })
    const metadata = createDbTreeMetadata('id', createSerialQueue())

    await metadata.columns('shop', 'public', 'customers')
    expect(await metadata.columns('shop', 'public', 'customers')).toEqual(columns)
    await metadata.columns('shop', 'other', 'customers')
    await metadata.columns('archive', 'other', 'customers')
    expect(dbColumns).toHaveBeenCalledTimes(4)
  })

  it('does not let an older failed request invalidate a refreshed entry', async () => {
    const dbColumns = vi.fn().mockResolvedValueOnce({ success: false, error: 'unavailable' }).mockResolvedValue(columns)
    vi.stubGlobal('window', { electronAPI: { dbColumns } })
    const metadata = createDbTreeMetadata('id', createSerialQueue())

    const previous = metadata.columns('shop', 'public', 'customers')
    metadata.clear()
    const refreshed = metadata.columns('shop', 'public', 'customers')
    expect(refreshed).not.toBe(previous)
    await previous
    expect(await refreshed).toEqual(columns)
    expect(metadata.columns('shop', 'public', 'customers')).toBe(refreshed)
    expect(dbColumns).toHaveBeenCalledTimes(2)
  })
})
