// JSON objects over a stream, one per line: what an agent chat channel carries.
const { StringDecoder } = require('node:string_decoder')

/**
 * @param {import('stream').Readable} stream
 * @param {number} limit the longest line taken, in characters
 * @param {(message: object) => void} onMessage
 * @param {() => void} onOverflow a longer line came: the stream cannot be followed any more
 */
function readJsonLines(stream, limit, onMessage, onOverflow) {
  const decoder = new StringDecoder('utf8')
  let parts = []
  let length = 0
  let isDone = false

  const take = (line) => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message && typeof message === 'object') onMessage(message)
  }

  stream.on('data', (data) => {
    if (isDone) return
    const pieces = decoder.write(data).split('\n')
    for (let i = 0; i < pieces.length; i += 1) {
      parts.push(pieces[i])
      length += pieces[i].length
      if (length > limit) {
        isDone = true
        parts = []
        return onOverflow()
      }
      if (i === pieces.length - 1) return
      const line = parts.join('')
      parts = []
      length = 0
      take(line)
    }
  })
}

module.exports = { readJsonLines }
