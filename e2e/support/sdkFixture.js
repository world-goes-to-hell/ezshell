const send = data => process.stdout.write(JSON.stringify(data) + '\n')
if (process.argv[3] === 'auth') {
  send({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' })
} else {
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const msg = JSON.parse(line)
    const reply = result => send({ id: msg.id, result })
    if (msg.type === 'user') {
      send({ type: 'assistant', message: { content: [{ type: 'text', text: 'Claude 응답 확인' }] } })
      send({ type: 'result', subtype: 'success' })
    }
    if (msg.method === 'initialize') reply({})
    if (msg.method === 'account/read') reply({ account: { type: 'chatgpt' } })
    if (msg.method === 'thread/start') reply({ thread: { id: 'thread' } })
    if (msg.method === 'turn/start') {
      reply({ turn: { id: 'turn' } })
      send({ id: 123, method: 'item/commandExecution/requestApproval', params: { command: 'pwd', threadId: 'thread' } })
    }
    if (msg.id === 123 && msg.result?.decision === 'accept') {
      send({ method: 'item/agentMessage/delta', params: { threadId: 'thread', itemId: 'a', delta: 'Codex 응답 확인' } })
      send({ method: 'turn/completed', params: { threadId: 'thread', turn: { status: 'completed' } } })
    }
  })
}
