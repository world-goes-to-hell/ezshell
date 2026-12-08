const { contextBridge, ipcRenderer } = require('electron')

function subscribe(channel, callback) {
  const listener = (_event, ...args) => callback(...args)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

contextBridge.exposeInMainWorld('workOverview', {
  state: () => ipcRenderer.invoke('work-overview-state'),
  onState: callback => subscribe('work-overview-state', callback),
  onPreview: callback => subscribe('work-overview-preview', callback),
  painted: id => ipcRenderer.send('work-overview-painted', id),
  dismiss: id => ipcRenderer.send('work-overview-dismiss', id),
  jump: (id, agentId) => ipcRenderer.send('work-overview-jump', id, agentId),
  preview: (id, agentId) => ipcRenderer.send('work-overview-preview', id, agentId)
})
