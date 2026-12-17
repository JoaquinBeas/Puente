const { contextBridge, ipcRenderer } = require('electron');

// Los ajustes guardados en archivo mandan sobre localStorage (que Windows puede
// perder si la app se cierra de golpe). Se copian antes de que cargue la página.
const SETTINGS_KEYS = ['puente.signal', 'puente.key', 'puente.quality'];
try {
  const saved = ipcRenderer.sendSync('settings-get');
  if (location.pathname.endsWith('/index.html')) {
    if (saved) {
      for (const k of SETTINGS_KEYS) {
        if (saved[k]) localStorage.setItem(k, saved[k]); else localStorage.removeItem(k);
      }
    } else if (localStorage.getItem('puente.signal')) {
      saveSettings(); // versiones anteriores: pasar lo de localStorage al archivo
    }
  }
} catch (_) {}
function saveSettings() {
  const data = {};
  for (const k of SETTINGS_KEYS) data[k] = localStorage.getItem(k) || '';
  ipcRenderer.sendSync('settings-set', data);
}

contextBridge.exposeInMainWorld('puente', {
  deviceInfo: () => ipcRenderer.invoke('device-info'),
  input: (msg) => ipcRenderer.send('input', msg),
  window: (action) => ipcRenderer.send('window', action),
  platform: process.platform,
  displays: () => ipcRenderer.invoke('displays'),
  selectDisplay: (id) => ipcRenderer.invoke('select-display', id),
  overlay: (info) => ipcRenderer.send('overlay', info || null),
  overlayEnd: () => ipcRenderer.send('overlay-end'),
  onOverlayInfo: (fn) => ipcRenderer.on('overlay-info', (_e, info) => fn(info)),
  onEndHosting: (fn) => ipcRenderer.on('end-hosting', () => fn()),
  saveSettings,
  cfDeploy: (token, key) => ipcRenderer.invoke('cf-deploy', { token, key }),
  onCfProgress: (fn) => ipcRenderer.on('cf-progress', (_e, text) => fn(text)),
  openCfTokens: () => ipcRenderer.send('open-cf-tokens'),
  openCfSignup: () => ipcRenderer.send('open-cf-signup'),
});
