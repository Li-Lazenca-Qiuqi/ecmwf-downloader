const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('ecmwfDesktopUpdates', {
  getState: () => ipcRenderer.invoke('update:state'),
  check: () => ipcRenderer.invoke('update:check'),
  download: () => ipcRenderer.invoke('update:download'),
  apply: () => ipcRenderer.invoke('update:apply'),
  setAutomatic: enabled => ipcRenderer.invoke('update:automatic', enabled),
  notes: () => ipcRenderer.invoke('update:notes'),
  subscribe: callback => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('update:changed', listener)
    return () => ipcRenderer.off('update:changed', listener)
  },
})
