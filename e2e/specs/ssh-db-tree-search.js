const mysql = require('mysql2')
const { connect, connectSsh, createChecks, pageProblems, unlock } = require('../support/driver')

// Serve a small read-only catalog over the SSH fixture's real forwardOut channel.
const tables = {
  shop: { customers: ['customer_id', 'contact_email'], orders: ['order_number', 'created_at'] },
  archive: { old_orders: ['archived_email'] }
}

async function startCatalog() {
  const server = mysql.createServer()
  const connections = new Set()
  const columnReads = []
  const queries = []
  server.on('connection', connection => {
    connections.add(connection)
    connection.stream.on('close', () => connections.delete(connection))
    connection.on('error', () => {})
    connection.serverHandshake({
      protocolVersion: 10, serverVersion: '8.0.30', connectionId: 1,
      statusFlags: 2, characterSet: 45, capabilityFlags: 0x0008a20d,
      authCallback(_request, reply) {
        reply(null)
        connection._resetSequenceId()
      }
    })
    const rows = (names, values) => {
      connection.writeColumns(names.map(name => ({
        name, orgName: name, catalog: 'def', schema: '', table: '', orgTable: '',
        characterSet: 45, columnLength: 255, columnType: 253, flags: 0, decimals: 0
      })))
      for (const row of values) connection.writeTextRow(row)
      connection.writeEof()
    }
    const answer = sql => {
      queries.push(sql)
      if (sql === 'SELECT VERSION(), DATABASE()') rows(['version', 'database'], [['8.0.30', 'shop']])
      else if (sql.startsWith('SET ')) connection.writeOk()
      else if (sql.includes('information_schema.SCHEMATA')) rows(['SCHEMA_NAME'], [['archive'], ['shop'], ['sys']])
      else if (sql.includes('information_schema.TABLES')) {
        const schema = /TABLE_SCHEMA = '([^']+)'/.exec(sql)?.[1]
        rows(['TABLE_NAME', 'TABLE_TYPE'], Object.keys(tables[schema] ?? {}).map(name => [name, 'BASE TABLE']))
      } else if (sql.includes('information_schema.COLUMNS')) {
        const schema = /TABLE_SCHEMA = '([^']+)'/.exec(sql)?.[1]
        const table = /TABLE_NAME = '([^']+)'/.exec(sql)?.[1]
        columnReads.push([schema, table])
        rows(['COLUMN_NAME', 'COLUMN_TYPE', 'IS_NULLABLE', 'COLUMN_KEY'],
          (tables[schema]?.[table] ?? []).map(name => [name, 'varchar(255)', 'NO', '']))
      } else connection.writeError({ code: 1064, message: 'Unexpected fixture SQL' })
      connection._resetSequenceId()
    }
    connection.on('query', answer)
    // mysql2's server fixture sends SET here even when the client uses an ordinary query.
    connection.on('stmt_prepare', answer)
  })
  await new Promise((resolve, reject) => {
    server._server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    port: server._server.address().port, columnReads, queries,
    close() {
      for (const connection of connections) connection.destroy()
      server.close()
    }
  }
}

;(async () => {
  const { check, finish } = createChecks()
  const catalog = await startCatalog()
  const main = await connect()
  let db
  try {
    await unlock(main)
    if (!await connectSsh(main)) throw new Error('The test SSH connection did not open')
    const opened = await main.js(`window.electronAPI.dbOpen(document.querySelector('.terminal-tab').dataset.tabId,
      'Fixture SSH', { engine: 'mysql', host: '127.0.0.1', port: ${catalog.port} },
      { user: 'reader', password: 'test', database: 'shop' }, 'window')`)
    if (!opened?.success) throw new Error(opened?.error ?? 'The DB window did not open')
    db = await connect(page => page.url.includes('dbMode=true'))
    const { js, until, send } = db
    const press = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      const event = { key, code, windowsVirtualKeyCode, modifiers }
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...event })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
    }
    const find = () => press('f', 'KeyF', 70, process.platform === 'darwin' ? 4 : 2)
    const search = `document.querySelector('.db-tree-search input')`
    const matches = `[...document.querySelectorAll('.db-tree-match .db-tree-name')].map(row => row.textContent)`
    const searchTerm = term => js(`(() => {
      const field = ${search}
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(term)})
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)

    if (!await until(`!!document.querySelector('.db-tree-row[data-ddl-table="customers"]') && !!document.querySelector('.cm-content')`)) {
      throw new Error('The SQL editor and table tree did not load: ' + JSON.stringify({
        page: await js('document.body.innerText'),
        problems: await pageProblems(db),
        queries: catalog.queries
      }))
    }
    await js(`document.querySelector('.cm-content').focus()`)
    await find()
    check('Ctrl+F in the SQL editor still opens editor search', await until(`!!document.querySelector('.cm-search') && !${search}`))
    await press('Escape', 'Escape', 27)

    await js(`document.querySelector('.db-tree-row[data-ddl-table="orders"]').focus()`)
    await find()
    check('Ctrl+F in the table list opens and focuses DB search', await until(`document.activeElement === ${search}`))
    check('opening search alone does not read columns', catalog.columnReads.length === 0)
    await searchTerm('ORDER')
    check('the same search finds matching table and column names regardless of case', await until(`${matches}.join() === 'orders,order_number'`))
    await searchTerm('EMAIL')
    check('search finds the column of a collapsed table with its parent table name', await until(`
      ${matches}.join() === 'contact_email' && document.querySelector('.db-tree-match-detail').textContent === 'customers' &&
      !document.querySelector('[data-tree-column="contact_email"]')
    `))
    await db.shot('ssh-db-tree-search')
    await press('Enter', 'Enter', 13)
    check('Enter reveals and focuses the matching column in the tree', await until(`
      !${search} && document.activeElement.dataset.treeColumn === 'contact_email' &&
      document.activeElement.closest('[data-tree-database]').dataset.treeDatabase === 'shop'
    `))

    await find()
    await searchTerm('missing')
    check('a missing name is reported after the scan', await until(`
      document.querySelector('.db-tree [role="status"]')?.textContent === '일치하는 테이블이나 컬럼이 없습니다'
    `))
    await press('Escape', 'Escape', 27)
    check('Escape restores the tree and its previous focus', await until(`!${search} && document.activeElement.dataset.treeColumn === 'contact_email'`))
    check('column reads stay in this database and cached results are reused',
      JSON.stringify(catalog.columnReads) === JSON.stringify([['shop', 'customers'], ['shop', 'orders']]), JSON.stringify(catalog.columnReads))

    await js(`document.querySelector('[data-tree-database="archive"] .is-database').focus()`)
    await find()
    await searchTerm('archived_email')
    check('search from a different database uses the focused branch', await until(`
      document.querySelector('.db-tree-search-scope')?.textContent === 'archive' && ${matches}.join() === 'archived_email'
    `))
    const problems = await pageProblems(db)
    check('the DB window has no console errors or CSP refusals', problems.length === 0, problems.join(' | '))
  } finally {
    db?.close()
    main.close()
    catalog.close()
  }
  finish()
})().catch(error => { console.error(error); process.exit(1) })
