/* global Puente */
// Puente móvil: sólo controla (nunca puede ser controlado).
// Tocar = clic. Pellizcar / arrastrar con dos dedos = ampliar y mover la vista.
// Botón flotante = teclado del móvil.
(() => {
  const $ = (id) => document.getElementById(id);
  const state = { controller: null, view: 'home' };

  // IP reales del móvil (plugin nativo NetAddrs) para que el ordenador pueda llamarlo.
  Puente.setLocalAddressProvider(async () => {
    const C = window.Capacitor;
    if (!C || !C.nativePromise) return [];
    const r = await Promise.race([
      C.nativePromise('NetAddrs', 'list', {}),
      new Promise((res) => setTimeout(() => res(null), 1500)),
    ]);
    return (r && r.addresses) || [];
  });

  const defaultName = /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone'
    : /Android/.test(navigator.userAgent) ? 'Móvil Android' : 'Móvil';

  function show(view) {
    state.view = view;
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === view));
  }
  let toastTimer;
  function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 3000);
  }

  // ---------- Conectar ----------
  const codeInput = $('remoteCode');
  codeInput.value = Puente.formatCode(localStorage.getItem('puente.last') || '');
  codeInput.addEventListener('input', () => {
    codeInput.value = Puente.formatCode(codeInput.value);
    $('connectError').textContent = '';
  });

  $('connectForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = Puente.normalizeCode(codeInput.value);
    if (code.length !== 9) { $('connectError').textContent = 'El código tiene 9 cifras.'; return; }
    codeInput.blur();
    localStorage.setItem('puente.last', code);
    $('waitingTitle').textContent = 'Llamando a ' + Puente.formatCode(code);
    $('waitingText').textContent = 'Buscando el ordenador…';
    show('waiting');

    const name = defaultName;
    const ctl = new Puente.Controller({ name, kind: 'mobile' });
    state.controller = ctl;
    ctl.on('waiting', () => { $('waitingText').textContent = 'Acepta la conexión en el ordenador.'; });
    ctl.on('accepted', () => { $('waitingText').textContent = 'Aceptado. Abriendo conexión directa…'; });
    ctl.on('relay', () => { $('waitingText').textContent = 'No hay camino directo. Conectando por el servidor…'; });
    ctl.on('message', (m) => { if (m.t === 'screens') renderScreens(m); });
    ctl.on('stream', (stream) => {
      relayNotice(!!ctl.relay);
      const v = $('remoteVideo');
      v.srcObject = stream;
      v.play().catch(() => {});
      resetView();
      show('remote');
      setTimeout(() => ctl.send({ t: 'quality', mode: 'fluid' }), 500);
    });
    ctl.on('closed', (reason) => {
      relayNotice(false);
      const wasRemote = state.view === 'remote';
      state.controller = null;
      renderScreens(null);
      closeKeyboard();
      $('remoteVideo').srcObject = null;
      show('home');
      if (reason) wasRemote ? toast(reason) : ($('connectError').textContent = reason);
    });
    ctl.connect(code);
  });

  // Aviso cuando la sesión va por el plan B (por el servidor).
  let noticeTimer;
  function relayNotice(on) {
    clearTimeout(noticeTimer);
    $('relayNotice').hidden = !on;
    if (on) noticeTimer = setTimeout(() => { $('relayNotice').hidden = true; }, 15000);
  }
  $('relayNoticeClose').addEventListener('click', () => relayNotice(false));

  // Ajustes: servidor y clave (los mismos que en el ordenador).
  function openSettings() {
    $('setServer').value = localStorage.getItem('puente.signal') || '';
    $('setKey').value = localStorage.getItem('puente.key') || '';
    $('serverCheck').textContent = '';
    $('settings').classList.add('open');
  }
  $('settingsBtn').addEventListener('click', openSettings);
  $('closeSettings').addEventListener('click', () => $('settings').classList.remove('open'));
  $('saveSettings').addEventListener('click', async () => {
    const url = $('setServer').value.trim().replace(/\/+$/, '');
    const key = $('setKey').value.trim();
    $('serverCheck').textContent = 'Comprobando…';
    const res = await Puente.checkServer(url, key);
    if (res !== 'ok') {
      $('serverCheck').textContent = res === 'key'
        ? 'El servidor responde, pero la clave no es correcta.'
        : 'No se puede contactar con ese servidor. Revisa la dirección (empieza por https://).';
      return;
    }
    localStorage.setItem('puente.signal', url);
    if (key) localStorage.setItem('puente.key', key); else localStorage.removeItem('puente.key');
    location.reload();
  });
  if (!Puente.configured()) openSettings();

  $('cancelWait').addEventListener('click', () => state.controller && state.controller.close());
  $('endRemote').addEventListener('click', () => state.controller && state.controller.close());

  // Cambiar entre las pantallas del ordenador.
  let screens = null;
  function renderScreens(info) {
    screens = info && Array.isArray(info.list) && info.list.length > 1 ? info : null;
    $('screenBtn').hidden = !screens;
    if (!screens) return;
    const i = screens.list.findIndex((d) => d.id === screens.current);
    $('screenBtn').querySelector('b').textContent = `${i + 1}/${screens.list.length}`;
  }
  $('screenBtn').addEventListener('click', () => {
    if (!screens) return;
    const i = screens.list.findIndex((d) => d.id === screens.current);
    const next = screens.list[(i + 1) % screens.list.length];
    state.controller && state.controller.send({ t: 'screen', id: next.id });
    toast(next.name);
    setTimeout(resetView, 600);
  });
  const send = (msg) => state.controller && state.controller.send(msg);

  // ---------- Vista: zoom y desplazamiento ----------
  const layer = $('layer');
  const video = $('remoteVideo');
  const view = { s: 1, x: 0, y: 0 };

  function applyView() {
    const W = innerWidth, H = innerHeight;
    view.s = Math.min(Math.max(view.s, 1), 6);
    view.x = Math.min(0, Math.max(view.x, W - W * view.s));
    view.y = Math.min(0, Math.max(view.y, H - H * view.s));
    layer.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.s})`;
  }
  function resetView() { view.s = 1; view.x = 0; view.y = 0; applyView(); }
  addEventListener('resize', applyView);

  // Punto de la pantalla remota (0..1) bajo un toque, teniendo en cuenta el zoom.
  function point(cx, cy) {
    const r = video.getBoundingClientRect();
    const vw = video.videoWidth || 16, vh = video.videoHeight || 9;
    const scale = Math.min(r.width / vw, r.height / vh);
    const w = vw * scale, h = vh * scale;
    const x = (cx - r.left - (r.width - w) / 2) / w;
    const y = (cy - r.top - (r.height - h) / 2) / h;
    return { x, y, inside: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
  }

  const stage = $('stage');
  const pointers = new Map();
  let gesture = null;

  stage.addEventListener('pointerdown', (e) => {
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      gesture = { type: 'tap', sx: e.clientX, sy: e.clientY, t: Date.now(), lx: e.clientX, ly: e.clientY };
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      gesture = {
        type: 'pinch',
        d: Math.hypot(a.x - b.x, a.y - b.y),
        mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2,
        s: view.s, x: view.x, y: view.y,
      };
    }
  });

  stage.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId) || !gesture) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (gesture.type === 'pinch' && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const s = Math.min(Math.max(gesture.s * (d / gesture.d), 1), 6);
      // Mantener fijo el punto bajo los dedos.
      const cx = (gesture.mx - gesture.x) / gesture.s;
      const cy = (gesture.my - gesture.y) / gesture.s;
      view.s = s;
      view.x = mx - cx * s;
      view.y = my - cy * s;
      applyView();
    } else if (gesture.type === 'tap' || gesture.type === 'pan') {
      const moved = Math.hypot(e.clientX - gesture.sx, e.clientY - gesture.sy);
      if (gesture.type === 'tap' && moved > 12) gesture.type = view.s > 1 ? 'pan' : 'none';
      if (gesture.type === 'pan') {
        view.x += e.clientX - gesture.lx;
        view.y += e.clientY - gesture.ly;
        applyView();
      }
      gesture.lx = e.clientX; gesture.ly = e.clientY;
    }
  });

  function endPointer(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (gesture && gesture.type === 'tap' && e.type === 'pointerup' && Date.now() - gesture.t < 600) {
      const p = point(e.clientX, e.clientY);
      if (p.inside) {
        send({ t: 'click', b: 0, x: p.x, y: p.y });
        const r = $('ripple');
        r.style.left = e.clientX + 'px';
        r.style.top = e.clientY + 'px';
        r.classList.remove('go'); void r.offsetWidth; r.classList.add('go');
        if (navigator.vibrate) navigator.vibrate(8);
      }
    }
    if (pointers.size === 0) gesture = null;
    else if (gesture && gesture.type === 'pinch') gesture = { type: 'none' };
  }
  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);
  // Doble toque con dos dedos no hace falta: para volver al tamaño normal, pellizca hacia dentro.

  // ---------- Teclado ----------
  // Se comparan los cambios del campo oculto para enviar letras y borrados.
  // Funciona con los teclados predictivos (Gboard, iOS) que escriben palabra a palabra.
  const kb = $('kbInput');
  const kbBtn = $('kbBtn');
  const SENTINEL = '··';
  let last = SENTINEL;
  let composing = false;
  let kbOpen = false;

  function resetKb() { kb.value = SENTINEL; last = SENTINEL; kb.setSelectionRange(2, 2); }

  function openKeyboard() {
    resetKb();
    kb.focus({ preventScroll: true });
    kbOpen = true;
    kbBtn.classList.add('on');
  }
  function closeKeyboard() {
    kb.blur();
    kbOpen = false;
    kbBtn.classList.remove('on');
  }
  // pointerdown + preventDefault evita que el botón robe el foco antes de tiempo.
  kbBtn.addEventListener('pointerdown', (e) => e.preventDefault());
  kbBtn.addEventListener('click', () => (kbOpen ? closeKeyboard() : openKeyboard()));
  kb.addEventListener('blur', () => { kbOpen = false; kbBtn.classList.remove('on'); });

  kb.addEventListener('compositionstart', () => { composing = true; });
  kb.addEventListener('compositionend', () => { composing = false; syncKb(); });
  kb.addEventListener('input', syncKb);

  function syncKb() {
    const now = kb.value;
    let i = 0;
    while (i < last.length && i < now.length && last[i] === now[i]) i++;
    const removed = last.length - i;
    const added = now.slice(i);
    for (let k = 0; k < removed; k++) send({ t: 'key', code: 'Backspace', mods: [] });
    if (added) send({ t: 'text', s: added });
    last = now;
    if (!composing && (now.length < 2 || now.length > 60 || !now.startsWith(SENTINEL))) resetKb();
  }

  // Algunos teclados no generan "input" para Intro o Borrar con el campo vacío.
  kb.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); send({ t: 'key', code: 'Enter', mods: [] }); }
    else if (e.key === 'Tab') { e.preventDefault(); send({ t: 'key', code: 'Tab', mods: [] }); }
    else if (e.key === 'Escape') { send({ t: 'key', code: 'Escape', mods: [] }); }
    else if (e.key.startsWith('Arrow')) { e.preventDefault(); send({ t: 'key', code: e.key, mods: [] }); }
  });

  // Mantener el botón flotante por encima del teclado del móvil.
  if (window.visualViewport) {
    const vv = window.visualViewport;
    const place = () => {
      const covered = Math.max(0, innerHeight - vv.height - vv.offsetTop);
      kbBtn.style.bottom = covered > 40 ? covered + 16 + 'px' : '';
    };
    vv.addEventListener('resize', place);
    vv.addEventListener('scroll', place);
  }
})();
