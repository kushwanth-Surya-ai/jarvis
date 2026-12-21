// The page's only handle on the desktop shell. Kept to two verbs on purpose:
// the renderer is a web page and must not get general access to Electron.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('jarvisShell', {
  /** Bring the widget up on the current Space and take keyboard focus. */
  summon: () => ipcRenderer.send('jarvis:summon'),
  /** Hide to the menu bar; voice keeps listening for "Hey Jarvis". */
  hide: () => ipcRenderer.send('jarvis:hide'),
})
