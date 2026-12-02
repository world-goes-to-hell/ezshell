const net = require('node:net')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js')
const { connect, createChecks, pageProblems, unlock } = require('../support/driver')

const { check, finish } = createChecks()
const query = selector => `document.querySelector(${JSON.stringify(selector)})`
const lane = name => `[...document.querySelectorAll('.mcp-lane-header')].find(el => el.querySelector('h3')?.textContent === ${JSON.stringify(name)})`
const press = (driver, selector) => driver.js(`${query(selector)}.click()`)

async function freePort() {
  const listener = net.createServer()
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve))
  const port = listener.address().port
  await new Promise(resolve => listener.close(resolve))
  return port
}

async function run() {
  const main = await connect()
  const client = new Client({ name: 'activity-colours-test', version: '1.0.0' })
  const sockets = new Set()
  // A loopback endpoint that never completes an SSH handshake holds the request in its waiting state.
  const fixtureHost = net.createServer(socket => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.once('close', () => sockets.delete(socket))
  })
  await new Promise(resolve => fixtureHost.listen(0, '127.0.0.1', resolve))
  let detached
  try {
    await unlock(main)
    const common = { host: '127.0.0.1', port: fixtureHost.address().port, username: 'fixture', authType: 'password', mcpEnabled: true }
    const sessions = [
      { ...common, id: 'explicit', name: '개발 서버', folderId: 'subfolder', backgroundColor: '#3b82f6' },
      { ...common, id: 'inherited', name: '운영 서버', folderId: 'subfolder' },
      { ...common, id: 'plain', name: '기타 서버' }
    ]
    const folders = [{ id: 'root', name: '운영', backgroundColor: '#ef4444' }, { id: 'subfolder', name: '시스템', parentId: 'root' }]
    await main.js(`window.electronAPI.saveFolders(${JSON.stringify({ folders, expandedFolders: [] })})`)
    if (!(await main.js(`window.electronAPI.saveSessions(${JSON.stringify(sessions)})`)).success) throw new Error('Could not save fixture sessions')
    const port = await freePort()
    const token = await main.js(`(async () => {
      const result = await window.electronAPI.mcpUpdateConfig({ enabled: true, port: ${port}, alertLevel: 'all' });
      return result.success && result.status.running ? result.status.config.token : '';
    })()`)
    if (!token) throw new Error('Could not start the fixture MCP endpoint')
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } }
    }))

    let opened = false
    for (const { id, name } of sessions) {
      const pending = client.callTool({ name: 'run_command', arguments: { session: id, command: 'pwd', reason: '활동 색상 화면 시험' } })
      const request = `(await window.electronAPI.mcpListActivity()).items.find(item => item.sessionId === ${JSON.stringify(id)} && item.state === 'waiting')`
      if (!await main.until(`(async () => !!${request})()`)) throw new Error('The fixture request did not enter the waiting state')
      if (!opened) {
        if (!await main.until(`!!${query('.mcp-activity-indicator')}`)) throw new Error('No activity indicator')
        await press(main, '.mcp-activity-indicator')
        await main.js(`[...document.querySelectorAll('.mcp-activity-view-btn')].find(button => button.textContent.trim() === '서버별').click()`)
        opened = true
      }
      if (id !== 'plain') {
        const expected = id === 'explicit' ? 'rgb(59, 130, 246)' : 'rgb(239, 68, 68)'
        check(`${name}: the waiting lane uses its session colour`, await main.until(`
          ${lane(name)}?.closest('.mcp-lane')?.classList.contains('is-active') && getComputedStyle(${lane(name)}).borderLeftColor === ${JSON.stringify(expected)}`))
      }
      const stopped = await main.js(`(async () => window.electronAPI.mcpCancelActivity((${request})?.id))()`)
      for (const socket of sockets) socket.destroy()
      if (!stopped.success || !(await pending).isError) throw new Error('The waiting fixture request was not cancelled')
    }
    const colours = `[${sessions.map(({ name }) => lane(name)).join(',')}].map(header => header && getComputedStyle(header).borderLeftColor)`
    const expected = ['rgb(59, 130, 246)', 'rgb(239, 68, 68)', 'rgba(0, 0, 0, 0)']
    const matches = `JSON.stringify(${colours}) === ${JSON.stringify(JSON.stringify(expected))}`
    check('the main panel shows explicit and inherited colours and an uncoloured header', await main.until(matches), JSON.stringify(await main.js(colours)))
    await press(main, '[aria-label="MCP 활동 새 창으로 열기"]')
    detached = await connect(page => page.url.includes('mcpActivityMode'))
    check('the detached activity window keeps the same colours when reading the activity snapshot', await detached.until(matches),
      JSON.stringify(await detached.js(colours)))
    await detached.shot('mcp-activity-colors')
    const problems = [...await pageProblems(main), ...await pageProblems(detached)]
    check('no page errors or CSP refusals', !problems.length, problems.join(' | '))
  } finally {
    await client.close()
    for (const socket of sockets) socket.destroy()
    await new Promise(resolve => fixtureHost.close(resolve))
    detached?.close()
    main.close()
  }
  finish()
}

run().catch(error => { console.error(error); process.exitCode = 1 })
