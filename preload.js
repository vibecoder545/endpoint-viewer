const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nav', {
    send: (cmd, value) => ipcRenderer.send('nav', cmd, value),
    onState: (cb) => ipcRenderer.on('nav-state', (e, state) => cb(state)),
    onFocusAddress: (cb) => ipcRenderer.on('focus-address', () => cb()),
    onEditProxy: (cb) => ipcRenderer.on('edit-proxy', (e, proxy) => cb(proxy)),
    onDownloads: (cb) => ipcRenderer.on('downloads', (e, state) => cb(state))
});
