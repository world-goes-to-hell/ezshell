// Ports of an SSH connection that someone else handles. A tab's connection tells every listener about
// a connection to a forwarded port, and the tab's own handler rejects ports it does not know: a port a
// linked PC forwarded through that connection (src/pcLink/proxy.js) is left to its owner. A claim names the
// address too: the same port on another address may be this PC's own forward.
// Loaded by main.js at runtime (copied to out/main/src), so keep it CommonJS.
const claims = new WeakMap()

const keyOf = (address, port) => `${address}:${port}`

function claim(conn, address, port) {
  const held = claims.get(conn) ?? new Set()
  claims.set(conn, held.add(keyOf(address, port)))
}

const release = (conn, address, port) => { claims.get(conn)?.delete(keyOf(address, port)) }

const isClaimed = (conn, address, port) => Boolean(claims.get(conn)?.has(keyOf(address, port)))

module.exports = { claim, release, isClaimed }
