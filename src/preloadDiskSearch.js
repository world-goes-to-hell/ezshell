const { contextBridge, ipcRenderer } = require('electron')

function subscribe(channel, callback) {
  const listener = (_event, ...args) => callback(...args)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

contextBridge.exposeInMainWorld('diskSearch', {
  state: () => ipcRenderer.invoke('disk-search-state'),
  onState: callback => subscribe('disk-search-state', callback),
  painted: id => ipcRenderer.send('disk-search-painted', id),
  keep: (id, kept) => ipcRenderer.send('disk-search-keep', id, kept),
  dismiss: id => ipcRenderer.send('disk-search-dismiss', id),
  handoff: (id, text) => ipcRenderer.send('disk-search-handoff', id, text)
})

// The search panel is the main window's component: only the calls its 이 PC and 최근 tabs make (as in preload.js)
contextBridge.exposeInMainWorld('electronAPI', {
  diskIndexStatus: () => ipcRenderer.invoke('disk-index-status'),
  diskIndexSearch: (query, folders) => ipcRenderer.invoke('disk-index-search', { query, folders: folders === true }),
  diskIndexRecent: (query, hideAgentFiles = false) => ipcRenderer.invoke('disk-index-recent', { query, hideAgentFiles }),
  diskIndexPaths: (paths, mode) => ipcRenderer.invoke('disk-index-paths', { paths, mode }),
  diskIndexEnable: () => ipcRenderer.invoke('disk-index-enable'),
  diskIndexDisable: () => ipcRenderer.invoke('disk-index-disable'),
  diskIndexReveal: path => ipcRenderer.invoke('disk-index-reveal', path),
  diskIndexOpen: (path, how, mode) => ipcRenderer.invoke('disk-index-open', { path, how, mode })
})
