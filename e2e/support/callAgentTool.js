const fs = require('node:fs')
const path = require('node:path')
const { sleep } = require('./driver')

// The fake CLI runs the request over its own existing MCP connection and writes the response here.
async function callAgentTool(agent, name, args = {}, allowError = false) {
  const fixture = suffix => path.join(process.env.E2E_PROFILE, `${agent}-mcp-${suffix}`)
  fs.writeFileSync(fixture('request'), JSON.stringify({ name, arguments: args }))
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    let result
    try { result = JSON.parse(fs.readFileSync(fixture('response'), 'utf8')) } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
      await sleep(75)
      continue
    }
    fs.unlinkSync(fixture('response'))
    if (result.error || result.isError) {
      const error = result.error || result.content?.[0]?.text
      if (allowError) return { error }
      throw new Error(`${name}: ${error}`)
    }
    if (result.content?.some(item => item.type === 'image')) return result.content
    const text = result.content?.find(item => item.type === 'text')?.text
    return text ? JSON.parse(text) : result.content
  }
  throw new Error(`${name}: the fixture did not respond`)
}

module.exports = { callAgentTool }
