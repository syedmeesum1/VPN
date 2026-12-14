const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vpnApi', {
  getVersion: () => ipcRenderer.invoke('app:getVersion'),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  loadProfiles: () => ipcRenderer.invoke('profiles:load'),
  saveProfiles: (data) => ipcRenderer.invoke('profiles:save', data),
  registerWarp: () => ipcRenderer.invoke('warp:register'),
  fetchVpnGate: () => ipcRenderer.invoke('vpngate:fetch'),
  connect: (config) => ipcRenderer.invoke('vpn:connect', config),
  disconnect: () => ipcRenderer.invoke('vpn:disconnect'),
  status: () => ipcRenderer.invoke('vpn:status'),
  stats: () => ipcRenderer.invoke('vpn:stats'),
});
