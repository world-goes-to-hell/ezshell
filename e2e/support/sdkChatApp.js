// Keep real auth, account data, network and billable turns outside the UI spec.
const sdk = require('../../out/main/src/agentChat/sdkSession.js')
const create = sdk.createSdkSession
const { spawn } = require('node:child_process')
sdk.createSdkSession = options => create({
  ...options, env: {}, resolve: kind => kind,
  launch(kind, args) {
    return spawn(process.execPath, [require.resolve('./sdkFixture.js'), kind, ...args], {
      windowsHide: true, env: { ELECTRON_RUN_AS_NODE: '1', SystemRoot: process.env.SystemRoot }
    })
  }
})
require('../../out/main/index.js')
