// electron-builder afterPack (build.afterPack): each step returns at once on the other OS.
// - Windows: vcruntime140.dll next to the ngrok SDK's native module (scripts/win-vc-runtime.cjs)
// - macOS: node-pty's spawn-helper made runnable, then the ad-hoc signature (scripts/mac-adhoc-sign.cjs).
//   It must stay last: changing a file after signing breaks the signature.
const addVcRuntime = require('./win-vc-runtime.cjs').default
const prepareMacApp = require('./mac-adhoc-sign.cjs').default

exports.default = async function afterPack(context) {
  await addVcRuntime(context)
  await prepareMacApp(context)
}
