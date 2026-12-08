const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('projectHud', {
  state: () => ipcRenderer.invoke('project-hud-state'),
  onState(callback) {
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('project-hud-state', listener)
    return () => ipcRenderer.removeListener('project-hud-state', listener)
  },
  resize: (height, menuOpen) => ipcRenderer.send('project-hud-size', height, menuOpen),
  setVisible: (id, visible) => ipcRenderer.invoke('project-hud-visible', id, visible),
  setPinned: pinned => ipcRenderer.invoke('project-hud-pinned', pinned),
  setTransparentBackground: value => ipcRenderer.invoke('project-hud-transparent-background', value),
  navigate: action => ipcRenderer.invoke('project-hud-navigate', action),
  close: () => ipcRenderer.send('project-hud-close')
})
