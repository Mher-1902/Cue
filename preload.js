const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cue', {
  settingsGet: () => ipcRenderer.invoke('settings:get'),
  settingsSet: (patch) => ipcRenderer.invoke('settings:set', patch),
  ask: (payload) => ipcRenderer.send('ask', payload),
  captureStart: () => ipcRenderer.invoke('capture:start'),
  captureStop: (id) => ipcRenderer.invoke('capture:stop', id),
  captureState: () => ipcRenderer.invoke('capture:state'),
  audioPcm: (payload) => ipcRenderer.send('capture:pcm', payload),
  audioSource: (payload) => ipcRenderer.send('capture:source', payload),
  retryTranscript: () => ipcRenderer.invoke('history:retry'),
  listTranscripts: () => ipcRenderer.invoke('history:list'),
  openTranscript: (id) => ipcRenderer.invoke('history:open', id),
  copyTranscript: (text) => ipcRenderer.invoke('history:copy', text),
  deleteTranscript: (id) => ipcRenderer.invoke('history:delete', id),
  resizeWindow: (width, height) => ipcRenderer.send('window:resize', { width, height }),
  setIgnoreMouse: (v) => ipcRenderer.send('mouse:ignore', v),
  openPane: (url) => ipcRenderer.send('open-pane', url),
  log: (msg) => ipcRenderer.send('log', msg),
  on: (channel, cb) => {
    const allowed = ['window:reopen', 'capture:state', 'capture:sources', 'llm:prepare', 'llm:start', 'llm:token', 'llm:done', 'llm:error', 'status'];
    if (!allowed.includes(channel)) return;
    ipcRenderer.on(channel, (_e, data) => cb(data));
  }
});
