// Inyección de ratón y teclado en el equipo controlado (usa libnut, el módulo
// nativo de nut.js, sin el resto de la librería: así la app pesa mucho menos).
// Las coordenadas llegan normalizadas (0..1) respecto a la pantalla que se está viendo.

let nut = null;
function lib() {
  if (!nut) {
    nut = process.platform === 'win32'
      ? require('@nut-tree-fork/libnut-win32')
      : require('@nut-tree-fork/libnut-linux');
    nut.setMouseDelay(0);
    nut.setKeyboardDelay(0);
  }
  return nut;
}

// Zona de la pantalla compartida, en píxeles físicos del escritorio.
let area = null;
function setArea(rect) { area = rect; }

let screenSize = null;
function size() {
  if (area) return { x: area.x, y: area.y, w: area.width, h: area.height };
  if (!screenSize) {
    const s = lib().getScreenSize();
    screenSize = { x: 0, y: 0, w: s.width, h: s.height };
    setTimeout(() => (screenSize = null), 5000);
  }
  return screenSize;
}

const pressed = new Set();
const BUTTONS = { 0: 'left', 1: 'middle', 2: 'right' };

// KeyboardEvent.code -> nombre de tecla de libnut
const CODE_TO_KEY = {
  Escape: 'escape', Tab: 'tab', CapsLock: 'caps_lock', Space: 'space',
  Enter: 'enter', NumpadEnter: 'enter', Backspace: 'backspace', Delete: 'delete',
  Insert: 'insert', Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown',
  ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
  ShiftLeft: 'shift', ShiftRight: 'right_shift',
  ControlLeft: 'control', ControlRight: 'right_control',
  AltLeft: 'alt', AltRight: 'right_alt',
  MetaLeft: 'meta', MetaRight: 'right_meta', ContextMenu: 'menu',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
  Backslash: '\\', IntlBackslash: '\\', Semicolon: ';', Quote: "'",
  Backquote: '`', Comma: ',', Period: '.', Slash: '/',
  PrintScreen: 'printscreen', ScrollLock: 'scroll_lock', NumLock: 'num_lock',
  NumpadDivide: 'divide', NumpadMultiply: 'multiply', NumpadSubtract: 'subtract',
  NumpadAdd: 'add', NumpadDecimal: 'numpad_decimal', NumpadEqual: 'numpad_equal',
  AudioVolumeMute: 'audio_mute', AudioVolumeDown: 'audio_vol_down', AudioVolumeUp: 'audio_vol_up',
  MediaPlayPause: 'audio_play', MediaTrackNext: 'audio_next', MediaTrackPrevious: 'audio_prev',
};

function keyFromCode(code) {
  if (CODE_TO_KEY[code]) return CODE_TO_KEY[code];
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1].toLowerCase();
  if ((m = /^Digit(\d)$/.exec(code))) return m[1];
  if ((m = /^Numpad(\d)$/.exec(code))) return 'numpad_' + m[1];
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code.toLowerCase();
  return null;
}

const MODS = { ctrl: 'control', alt: 'alt', shift: 'shift', meta: 'meta' };

const wheelAcc = { x: 0, y: 0 };
function wheelUnits(px, py) {
  if (process.platform === 'win32') return [Math.round(px * 1.2), Math.round(py * 1.2)];
  wheelAcc.x += px / 100;
  wheelAcc.y += py / 100;
  const tx = Math.trunc(wheelAcc.x);
  const ty = Math.trunc(wheelAcc.y);
  wheelAcc.x -= tx;
  wheelAcc.y -= ty;
  return [tx, ty];
}

// Cola: los eventos se ejecutan en orden y los movimientos se fusionan.
let queue = Promise.resolve();
let pendingMove = null;

function enqueue(fn) {
  queue = queue.then(fn).catch((err) => console.error('Entrada', err));
  return queue;
}

function moveTo(x, y) {
  const { x: ox, y: oy, w, h } = size();
  const px = ox + Math.round(Math.min(Math.max(x, 0), 1) * (w - 1));
  const py = oy + Math.round(Math.min(Math.max(y, 0), 1) * (h - 1));
  lib().moveMouse(px, py);
}

async function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  const n = lib();

  switch (msg.t) {
    case 'move':
      // Sólo se ejecuta el último movimiento pendiente.
      if (pendingMove) { pendingMove.x = msg.x; pendingMove.y = msg.y; return; }
      pendingMove = { x: msg.x, y: msg.y };
      return enqueue(() => {
        const p = pendingMove; pendingMove = null;
        moveTo(p.x, p.y);
      });

    case 'down':
    case 'up': {
      const button = BUTTONS[msg.b] || 'left';
      return enqueue(() => {
        if (typeof msg.x === 'number') moveTo(msg.x, msg.y);
        if (msg.t === 'down') { n.mouseToggle('down', button); pressed.add(button); }
        else if (pressed.has(button)) { n.mouseToggle('up', button); pressed.delete(button); }
      });
    }

    case 'click': {
      const button = BUTTONS[msg.b] || 'left';
      return enqueue(() => {
        moveTo(msg.x, msg.y);
        n.mouseClick(button);
      });
    }

    case 'wheel':
      // dx/dy llegan en píxeles. Cada sistema interpreta la rueda distinto:
      // Windows en 1/120 de "muesca" y Linux en muescas.
      return enqueue(() => {
        const [dx, dy] = wheelUnits(msg.dx || 0, msg.dy || 0);
        if (dx || dy) n.scrollMouse(dx, -dy);
      });

    case 'text':
      return enqueue(() => {
        // Los saltos de línea se envían como Enter; el resto se teclea tal cual.
        const parts = String(msg.s || '').slice(0, 2000).split(/(\n)/);
        for (const part of parts) {
          if (part === '\n') n.keyTap('enter');
          else if (part) n.typeString(part);
        }
      });

    case 'release':
      return enqueue(releaseAll);

    case 'key': {
      const key = keyFromCode(msg.code);
      if (key === null) return;
      const mods = (msg.mods || []).map((m) => MODS[m]).filter(Boolean);
      return enqueue(() => (mods.length ? n.keyTap(key, mods) : n.keyTap(key)));
    }
  }
}

function releaseAll() {
  if (!nut) return;
  try {
    for (const b of pressed) nut.mouseToggle('up', b);
    pressed.clear();
  } catch (_) { /* nada que liberar */ }
}

module.exports = { handle, releaseAll, setArea };
