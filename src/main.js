// Proceso principal de Puente.
// Crea la ventana, entrega la captura de pantalla al renderer y ejecuta
// en el sistema los eventos de ratón y teclado que llegan del equipo remoto.

const {
  app,
  BrowserWindow,
  ipcMain,
  desktopCapturer,
  screen: electronScreen,
  session,
  shell,
} = require('electron');
const path = require('path');
const os = require('os');
const input = require('./input');
const cloudflare = require('./cloudflare');
const fs = require('fs');

// Mostrar las IP reales en la negociación WebRTC (sin nombres .local ocultos),
// así dos equipos de la misma red se conectan directamente entre sí.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

let win = null;

// Un fallo de red nunca debe mostrar un diálogo que bloquee la app.
process.on('uncaughtException', (err) => console.error('Error no controlado:', err));

// Permite abrir varias instancias con perfiles separados (útil para pruebas).
if (process.env.PUENTE_PROFILE) app.setPath('userData', process.env.PUENTE_PROFILE);

function createWindow() {
  win = new BrowserWindow({
    width: 480,
    height: 680,
    // Tamaño fijo en la pantalla principal: no se estira ni se maximiza.
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#0b0d12',
    title: 'Puente',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    frame: false, // barra propia: minimizar y cerrar con el mismo estilo que Ajustes
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Abrir enlaces externos en el navegador del sistema.
  // La ventana nunca navega fuera de la app.
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) e.preventDefault(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// ---------- Pantallas del equipo controlado ----------
// Se captura la pantalla elegida (por defecto, la principal) sin mostrar el selector
// del sistema, y el ratón remoto se mueve dentro de esa misma pantalla.
let captureDisplayId = null;

function displayList() {
  const primary = electronScreen.getPrimaryDisplay().id;
  return electronScreen.getAllDisplays()
    .slice()
    .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
    .map((d, i) => ({
      id: String(d.id),
      name: `Pantalla ${i + 1}`,
      primary: d.id === primary,
      width: Math.round(d.size.width * d.scaleFactor),
      height: Math.round(d.size.height * d.scaleFactor),
    }));
}

function currentDisplay() {
  const all = electronScreen.getAllDisplays();
  return all.find((d) => String(d.id) === captureDisplayId) || electronScreen.getPrimaryDisplay();
}

// Rectángulo de la pantalla en píxeles físicos del escritorio (lo que usa libnut).
function physicalRect(d) {
  if (process.platform === 'win32') return electronScreen.dipToScreenRect(null, d.bounds);
  const f = d.scaleFactor || 1;
  return { x: Math.round(d.bounds.x * f), y: Math.round(d.bounds.y * f), width: Math.round(d.bounds.width * f), height: Math.round(d.bounds.height * f) };
}

function selectDisplay(id) {
  const ids = electronScreen.getAllDisplays().map((d) => String(d.id));
  captureDisplayId = id && ids.includes(String(id)) ? String(id) : String(electronScreen.getPrimaryDisplay().id);
  input.setArea(physicalRect(currentDisplay()));
  placeOverlay();
  return captureDisplayId;
}

function setupDisplayMedia() {
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      const wanted = String(currentDisplay().id);
      const source = sources.find((s) => s.display_id === wanted) || sources[0];
      callback(source ? { video: source } : {});
    } catch (err) {
      console.error('No se pudo capturar la pantalla', err);
      callback({});
    }
  });
}

ipcMain.handle('displays', () => ({ list: displayList(), current: String(currentDisplay().id) }));
ipcMain.handle('select-display', (_e, id) => selectDisplay(id));

// ---------- Botón para cortar, sólo visible en el equipo controlado ----------
// Ventana pequeña siempre encima. Con setContentProtection Windows la excluye de
// la captura, así que quien controla no la ve ni aparece en el vídeo.
let overlay = null;

function placeOverlay() {
  if (!overlay || overlay.isDestroyed()) return;
  const wa = currentDisplay().workArea;
  overlay.setBounds({ x: Math.round(wa.x + (wa.width - 340) / 2), y: wa.y + 8, width: 340, height: 44 });
}

function showOverlay(info) {
  try {
    if (!overlay || overlay.isDestroyed()) {
      overlay = new BrowserWindow({
        width: 340,
        height: 44,
        frame: false,
        // Opaca a propósito: así Windows la excluye de la captura sin problemas.
        backgroundColor: '#0e1016',
        resizable: false,
        movable: true,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        focusable: true,
        show: false,
        hasShadow: false,
        webPreferences: {
          preload: path.join(__dirname, 'preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      overlay.removeMenu();
      overlay.on('closed', () => { overlay = null; });
      overlay.webContents.on('did-fail-load', (_e, code, desc) => log('Cápsula: fallo al cargar', code, desc));
      overlay.webContents.on('render-process-gone', (_e, d) => log('Cápsula: proceso caído', d.reason));
      overlay.loadFile(path.join(__dirname, 'renderer', 'overlay.html'));
    }
    placeOverlay();
    const ov = overlay;
    const reveal = () => {
      if (!ov || ov.isDestroyed()) return;
      ov.webContents.send('overlay-info', info);
      ov.setAlwaysOnTop(true, 'screen-saver');
      ov.showInactive();
      ov.moveTop();
      // La protección se aplica con la ventana ya visible (en Windows, aplicarla
      // antes de mostrarla puede dejarla oculta).
      ov.setContentProtection(true);
      log('Cápsula visible', ov.isVisible(), JSON.stringify(ov.getBounds()));
    };
    if (ov.webContents.isLoading()) ov.webContents.once('did-finish-load', reveal);
    else reveal();
    // Por si el sistema no la ha mostrado: se reintenta una vez.
    setTimeout(() => { if (ov && !ov.isDestroyed() && !ov.isVisible()) { log('Cápsula: reintento'); reveal(); } }, 1500);
  } catch (err) {
    log('Cápsula: error', err && err.stack);
  }
}
function hideOverlay() {
  if (overlay && !overlay.isDestroyed()) overlay.close();
  overlay = null;
}

ipcMain.on('overlay', (_e, info) => (info ? showOverlay(info) : hideOverlay()));
ipcMain.on('overlay-end', () => {
  if (win && !win.isDestroyed()) win.webContents.send('end-hosting');
  hideOverlay();
});

ipcMain.handle('device-info', () => ({
  name: os.hostname(),
  platform: process.platform,
  version: app.getVersion(),
}));

// Ajustes (servidor, clave y calidad) en un archivo propio, además de localStorage,
// para que nunca se pierdan al cerrar la app.
const SETTINGS_KEYS = ['puente.signal', 'puente.key', 'puente.quality'];
function settingsFile() { return path.join(app.getPath('userData'), 'ajustes.json'); }
ipcMain.on('settings-get', (e) => {
  try { e.returnValue = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { e.returnValue = null; }
});
ipcMain.on('settings-set', (e, data) => {
  const clean = {};
  for (const k of SETTINGS_KEYS) if (typeof data?.[k] === 'string' && data[k]) clean[k] = data[k].slice(0, 500);
  try { fs.writeFileSync(settingsFile(), JSON.stringify(clean, null, 2)); } catch (err) { log('No se pudieron guardar los ajustes', err.message); }
  e.returnValue = true;
});

// Registro mínimo para diagnosticar problemas (en la carpeta de datos de la app).
function log(...args) {
  try {
    const f = path.join(app.getPath('userData'), 'puente.log');
    try { if (fs.statSync(f).size > 200000) fs.unlinkSync(f); } catch {}
    fs.appendFileSync(f, `${new Date().toISOString()} ${args.join(' ')}\n`);
  } catch {}
}

// Crear el servidor propio en Cloudflare desde Ajustes (el token no se guarda).
ipcMain.handle('cf-deploy', async (event, { token, key }) => {
  if (app.isPackaged) { delete process.env.PUENTE_CF_API; delete process.env.PUENTE_CF_URL; }
  try {
    const res = await cloudflare.deployServer(token, key, (text) => event.sender.send('cf-progress', text));
    return { ok: true, url: res.url };
  } catch (e) {
    console.error('Cloudflare', e);
    return { ok: false, error: e instanceof cloudflare.CfError ? e.message : 'Error inesperado: ' + e.message };
  }
});

ipcMain.on('open-cf-tokens', () => shell.openExternal('https://dash.cloudflare.com/profile/api-tokens'));
ipcMain.on('open-cf-signup', () => shell.openExternal('https://dash.cloudflare.com/sign-up'));

ipcMain.on('input', (_event, msg) => {
  if (process.env.PUENTE_DEBUG) console.log('input', JSON.stringify(msg));
  input.handle(msg).catch((err) => console.error('Error de entrada', err));
});

ipcMain.on('window', (_event, action) => {
  if (!win) return;
  if (action === 'expand') {
    // Al ver otro equipo, la ventana crece para mostrar su pantalla.
    const { workArea } = electronScreen.getDisplayMatching(win.getBounds());
    const w = Math.round(workArea.width * 0.82);
    const h = Math.round(workArea.height * 0.85);
    // Al ver otro equipo sí se puede cambiar el tamaño y poner a pantalla completa.
    win.setResizable(true);
    win.setMaximizable(true);
    win.setFullScreenable(true);
    win.setMinimumSize(640, 420);
    win.setBounds({
      x: workArea.x + Math.round((workArea.width - w) / 2),
      y: workArea.y + Math.round((workArea.height - h) / 2),
      width: w,
      height: h,
    });
  } else if (action === 'compact') {
    if (win.isFullScreen()) win.setFullScreen(false);
    if (win.isMaximized()) win.unmaximize();
    win.setMinimumSize(480, 680);
    win.setSize(480, 680);
    win.setResizable(false);
    win.setMaximizable(false);
    win.setFullScreenable(false);
    win.center();
  } else if (action === 'minimize') {
    win.minimize();
  } else if (action === 'maximize') {
    if (win.isFullScreen()) win.setFullScreen(false);
    else if (win.isMaximized()) win.unmaximize();
    else if (win.isMaximizable()) win.maximize();
  } else if (action === 'close') {
    win.close();
  } else if (action === 'fullscreen') {
    win.setFullScreen(!win.isFullScreen());
  } else if (action === 'focus') {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
});

app.whenReady().then(() => {
  setupDisplayMedia();
  selectDisplay(null);
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  hideOverlay();
  try { input.releaseAll(); } catch (_) {}
  app.quit();
});
