/* global Puente */
(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.puente;

  const state = {
    link: null,        // conexión con el punto de encuentro
    code: null,
    name: 'Este equipo',
    view: 'home',
    host: null,        // sesión en la que este equipo es controlado
    controller: null,  // sesión en la que este equipo controla a otro
    registering: false,
  };

  // ---------- Utilidades de interfaz ----------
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
    toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
  }

  function setStatus(kind, text) {
    const s = $('status');
    s.className = 'status ' + (kind || '');
    s.querySelector('b').textContent = text;
    document.body.classList.toggle('online', kind === 'ok');
  }

  // Animación tipo "tragaperras" al mostrar un código nuevo.
  function renderCode(code) {
    const tiles = [...document.querySelectorAll('#code i')];
    tiles.forEach((tile, i) => {
      let n = 0;
      const final = code ? code[i] : '·';
      const spin = setInterval(() => {
        tile.textContent = code ? String((Math.random() * 10) | 0) : '·';
        if (++n > 5 + i) {
          clearInterval(spin);
          tile.textContent = final;
          tile.classList.remove('spin');
          void tile.offsetWidth;
          tile.classList.add('spin');
        }
      }, 38);
    });
    $('code').setAttribute('aria-label', 'Tu código: ' + (code ? Puente.formatCode(code) : 'generando'));
  }

  // ---------- Registro del código en el punto de encuentro ----------
  const HINT = 'Comparte este código para que otro equipo pueda verte. Siempre te preguntaremos antes.';
  let retryTimer = null;

  // Sin servidor no hay código ni se puede conectar: todo queda desactivado.
  function serverReady(on) {
    $('home').classList.toggle('no-server', !on);
    ['copyBtn', 'code', 'remoteCode', 'connectBtn'].forEach((id) => { $(id).disabled = !on; });
  }

  function register(keepCode) {
    clearTimeout(retryTimer);
    if (state.link) state.link.stop();
    $('regen').disabled = true;
    if (!Puente.configured()) {
      state.code = null;
      renderCode(null);
    } else if (!keepCode || !state.code) {
      state.code = Puente.newCode(state.code);
      renderCode(state.code);
    }
    serverReady(Puente.configured());
    if (!Puente.configured()) {
      setStatus('err', 'Sin servidor');
      $('copyHint').textContent = 'Configura tu servidor en Ajustes (botón de arriba a la derecha) para poder conectar.';
      return;
    }
    setStatus('', 'Conectando…');
    const link = new Puente.HostLink(state.code);
    state.link = link;
    link.on('ready', () => {
      if (state.link !== link) return;
      $('regen').disabled = false;
      setStatus('ok', 'Listo');
      $('copyHint').textContent = HINT;
    });
    link.on('taken', () => { if (state.link === link) register(false); }); // código ocupado: otro
    link.on('denied', () => {
      if (state.link !== link) return;
      $('regen').disabled = false;
      setStatus('err', 'Clave incorrecta');
      $('copyHint').textContent = 'El servidor ha rechazado la clave. Revísala en Ajustes.';
    });
    link.on('down', () => {
      if (state.link !== link) return;
      $('regen').disabled = false;
      setStatus('err', 'Sin conexión');
      $('copyHint').textContent = 'Sin conexión a internet. Reintentando…';
      retryTimer = setTimeout(() => register(true), 4000);
    });
    link.on('signal', (msg) => onSignal(msg));
    link.on('left', () => {
      const s = state.host;
      if (!s) return;
      if (s.decided) { if (!s.pc || s.pc.connectionState !== 'connected') endHosting(); }
      else { $('incoming').classList.remove('open'); state.host = null; }
    });
    link.start();
  }

  $('regen').addEventListener('click', () => {
    if (state.host || state.controller) return;
    const r = $('regen');
    r.classList.remove('turn'); void r.offsetWidth; r.classList.add('turn');
    register(false);
  });

  $('copyBtn').addEventListener('click', async () => {
    if (!state.code) return;
    try {
      await navigator.clipboard.writeText(state.code);
      $('code').classList.add('copied');
      toast('Código copiado');
      setTimeout(() => $('code').classList.remove('copied'), 1200);
    } catch (_) { /* sin portapapeles */ }
  });

  // ---------- Ser controlado ----------
  const INPUT_TYPES = new Set(['move', 'down', 'up', 'click', 'wheel', 'text', 'key']);
  const sig = (msg) => state.link && state.link.send(msg);

  // Los mensajes se atienden en orden: un candidato ICE nunca se adelanta a la respuesta.
  let signalQueue = Promise.resolve();
  function onSignal(msg) {
    signalQueue = signalQueue.then(() => handleSignal(msg)).catch((err) => console.error('Señal', err));
  }

  async function handleSignal(msg) {
    if (msg.t === 'hello') {
      if (state.host || state.controller || state.view !== 'home') { sig({ t: 'busy' }); return; }
      return askPermission(msg);
    }
    const s = state.host;
    if (!s) return;
    if (s.ready) await s.ready; // la oferta tiene que estar hecha
    if (msg.t === 'answer' && s.pc) await s.pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp }).catch(() => endHosting());
    else if (msg.t === 'ice' && s.pc && msg.c) await s.pc.addIceCandidate(msg.c).catch((err) => console.warn('ICE', err));
    else if (msg.t === 'bye') endHosting();
    // Plan B: todo pasa por el punto de encuentro.
    else if (msg.t === 'relay') startRelay(s);
    else if (msg.t === 'in' && msg.m) handlePeer(s, msg.m);
    else if (msg.t === 'rping') sig({ t: 'rpong', ts: msg.ts });
    else if (msg.t === 'rkey' && s.relay) s.relay.requestKey();
  }

  // Mensajes del que controla (por el canal directo o por el plan B).
  function handlePeer(session, msg) {
    if (!msg || state.host !== session) return;
    if (msg.t === 'bye') return endHosting();
    if (msg.t === 'screen') return switchScreen(session, String(msg.id));
    if (msg.t === 'quality' && Puente.QUALITY[msg.mode]) {
      session.quality = msg.mode;
      if (session.relay) session.relay.setQuality(msg.mode);
      else Puente.tuneSender(session.pc, session.track, session.quality);
    } else if (INPUT_TYPES.has(msg.t)) api.input(msg);
  }

  function sendPeer(session, msg) {
    if (session.relay) return sig({ t: 'peer', m: msg });
    const ch = session.channel;
    if (ch && ch.readyState === 'open') ch.send(JSON.stringify(msg));
  }

  function startRelay(session) {
    if (session.relay || !state.link || !state.link.ws) return;
    clearTimeout(session.failTimer);
    if (session.pc) { session.pc.onconnectionstatechange = null; try { session.pc.close(); } catch (_) {} session.pc = null; }
    session.relay = new Puente.RelaySender(state.link.ws, session.track);
    session.relay.setQuality(session.quality);
    sendScreens(session);
  }

  const ICONS = {
    mobile: '<svg viewBox="0 0 24 24"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18h2"/></svg>',
    desktop: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
  };

  function askPermission(meta) {
    const who = String(meta.name || 'Un equipo').slice(0, 40);
    const session = { who, decided: false };
    state.host = session;
    $('incomingTitle').textContent = `${who} quiere controlar este equipo`;
    $('incomingIcon').innerHTML = meta.kind === 'mobile' ? ICONS.mobile : ICONS.desktop;
    $('incoming').classList.add('open');
    api.window('focus');

    const bar = $('countdownBar');
    bar.style.transition = 'none';
    bar.style.transform = 'scaleX(1)';
    requestAnimationFrame(() => requestAnimationFrame(() => {
      bar.style.transition = 'transform 30s linear';
      bar.style.transform = 'scaleX(0)';
    }));

    const decide = (ok) => {
      if (session.decided || state.host !== session) return;
      session.decided = true;
      clearTimeout(session.timeout);
      $('incoming').classList.remove('open');
      $('acceptBtn').onclick = $('rejectBtn').onclick = null;
      if (ok) session.ready = startHosting(session);
      else { sig({ t: 'rejected' }); state.host = null; }
    };
    session.timeout = setTimeout(() => decide(false), 30000);
    $('acceptBtn').onclick = () => decide(true);
    $('rejectBtn').onclick = () => decide(false);
  }

  const CAPTURE = { video: { frameRate: { ideal: 60, max: 60 }, width: { max: 2560 }, height: { max: 1440 } }, audio: false };

  // Lista de pantallas para el que controla (para que pueda cambiar entre ellas).
  async function sendScreens(session) {
    const { list, current } = await api.displays();
    sendPeer(session, { t: 'screens', list, current });
  }

  async function switchScreen(session, id) {
    if (session.switching) return;
    session.switching = true;
    try {
      const chosen = await api.selectDisplay(id);
      const stream = await navigator.mediaDevices.getDisplayMedia(CAPTURE);
      if (state.host !== session) { stream.getTracks().forEach((t) => t.stop()); return; }
      const track = stream.getVideoTracks()[0];
      if (session.relay) session.relay.setTrack(track);
      else if (session.pc) {
        const sender = session.pc.getSenders().find((x) => x.track && x.track.kind === 'video');
        if (sender) await sender.replaceTrack(track);
      }
      session.stream.getTracks().forEach((t) => t.stop());
      session.stream = stream;
      session.track = track;
      if (session.pc) Puente.tuneSender(session.pc, track, session.quality);
      session.screen = chosen;
      await sendScreens(session);
    } catch (err) {
      console.error('No se pudo cambiar de pantalla', err);
    } finally {
      session.switching = false;
    }
  }

  async function startHosting(session) {
    try {
      await api.selectDisplay(null); // se empieza siempre por la pantalla principal
      session.stream = await navigator.mediaDevices.getDisplayMedia(CAPTURE);
    } catch (err) {
      sig({ t: 'rejected' });
      state.host = null;
      toast('No se pudo capturar la pantalla.');
      return;
    }
    session.track = session.stream.getVideoTracks()[0];
    session.quality = 'fluid';
    sig({ t: 'accepted', name: state.name });

    const pc = session.pc = new RTCPeerConnection(await Puente.rtcConfig());
    const tr = pc.addTransceiver(session.track, { direction: 'sendonly', streams: [session.stream] });
    Puente.preferH264(tr);
    const input = session.channel = pc.createDataChannel('input', { ordered: true });
    input.onopen = () => sendScreens(session);
    const move = pc.createDataChannel('move', { ordered: false, maxRetransmits: 0 });
    const onData = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch (_) { return; }
      handlePeer(session, msg);
    };
    input.onmessage = onData;
    move.onmessage = onData;

    pc.onicecandidate = (e) => { if (e.candidate) sig({ t: 'ice', c: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') Puente.tuneSender(pc, session.track, session.quality);
      // Sin camino directo el que controla pide el plan B; si no lo pide, se termina.
      if (pc.connectionState === 'failed') {
        clearTimeout(session.failTimer);
        session.failTimer = setTimeout(() => { if (state.host === session && !session.relay) endHosting(); }, 15000);
      }
      if (pc.connectionState === 'closed' && !session.relay) endHosting();
    };
    Puente.tuneSender(pc, session.track, session.quality);
    await pc.setLocalDescription(await pc.createOffer());
    sig({ t: 'offer', sdp: pc.localDescription.sdp });

    $('controllerName').textContent = session.who;
    session.started = Date.now();
    session.ticker = setInterval(() => {
      const s = Math.floor((Date.now() - session.started) / 1000);
      $('sessionTimer').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }, 1000);
    $('sessionTimer').textContent = '00:00';
    show('controlled');
    api.overlay({ name: session.who, started: session.started });
  }

  function endHosting() {
    const s = state.host;
    if (!s) return;
    state.host = null;
    clearInterval(s.ticker);
    clearTimeout(s.failTimer);
    if (s.relay) s.relay.stop();
    api.overlay(null);
    sig({ t: 'bye' });
    try { s.pc && s.pc.close(); } catch (_) {}
    if (s.stream) s.stream.getTracks().forEach((t) => t.stop());
    api.input({ t: 'release' });
    show('home');
    toast('Sesión terminada');
  }

  $('endControlled').addEventListener('click', endHosting);
  api.onEndHosting(endHosting);

  // ---------- Controlar otro equipo ----------
  const remoteInput = $('remoteCode');
  remoteInput.addEventListener('input', () => {
    const atEnd = remoteInput.selectionStart === remoteInput.value.length;
    remoteInput.value = Puente.formatCode(remoteInput.value);
    if (atEnd) remoteInput.setSelectionRange(remoteInput.value.length, remoteInput.value.length);
    $('connectError').textContent = '';
  });

  $('connectForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = Puente.normalizeCode(remoteInput.value);
    if (code.length !== 9) { $('connectError').textContent = 'El código tiene 9 cifras.'; return; }
    if (code === state.code) { $('connectError').textContent = 'Ese es tu propio código.'; return; }
    startControlling(code);
  });

  // Aviso cuando la sesión va por el plan B (por el servidor).
  let noticeTimer;
  function relayNotice(on) {
    clearTimeout(noticeTimer);
    $('relayNotice').hidden = !on;
    if (on) noticeTimer = setTimeout(() => { $('relayNotice').hidden = true; }, 15000);
  }
  $('relayNoticeClose').addEventListener('click', () => relayNotice(false));

  function startControlling(code) {
    $('waitingTitle').textContent = `Llamando a ${Puente.formatCode(code)}`;
    $('waitingText').textContent = 'Buscando el equipo…';
    show('waiting');

    let remoteLabel = null;
    const ctl = new Puente.Controller({ name: state.name, kind: 'desktop' });
    state.controller = ctl;
    ctl.on('waiting', () => { $('waitingText').textContent = 'Esperando a que el otro equipo acepte…'; });
    ctl.on('accepted', (name) => {
      $('waitingText').textContent = 'Aceptado. Abriendo conexión directa…';
      if (name) remoteLabel = String(name).slice(0, 40);
    });
    ctl.on('connecting', () => { $('waitingText').textContent = 'Abriendo conexión directa…'; });
    ctl.on('relay', () => { $('waitingText').textContent = 'No hay camino directo. Conectando por el servidor…'; });
    ctl.on('message', (m) => { if (m.t === 'screens') renderScreens(m); });
    ctl.on('stream', (stream) => {
      relayNotice(!!ctl.relay);
      $('remoteVideo').srcObject = stream;
      $('remoteName').textContent = remoteLabel || Puente.formatCode(code);
      show('remote');
      api.window('expand');
      document.body.classList.add('in-remote');
      showToolbar();
      setTimeout(() => setQuality(localStorage.getItem('puente.quality') || 'fluid'), 500);
      startStats();
    });
    ctl.on('closed', (reason) => {
      relayNotice(false);
      const wasRemote = state.view === 'remote';
      state.controller = null;
      stopStats();
      renderScreens(null);
      $('remoteVideo').srcObject = null;
      show('home');
      document.body.classList.remove('in-remote');
      if (wasRemote) api.window('compact');
      if (reason) {
        if (wasRemote) toast(reason);
        else $('connectError').textContent = reason;
      }
    });
    ctl.connect(code);
  }

  // Indicador de latencia y modo de calidad.
  let statsTimer = null;
  const ROUTE = { lan: 'red local', direct: 'directo', relay: 'retransmitido', server: 'por el servidor (plan B)' };
  function startStats() {
    stopStats();
    statsTimer = setInterval(async () => {
      const st = state.controller && await state.controller.stats();
      if (!st) return;
      const rtt = st.rtt != null ? st.rtt + ' ms' : '— ms';
      const fps = st.fps != null ? Math.round(st.fps) + ' fps' : '— fps';
      $('tbStats').textContent = `${rtt} · ${fps}`;
      $('tbStats').title = `Ruta: ${ROUTE[st.route] || '—'} · Códec: ${st.codec || '—'}`;
      $('tbStats').dataset.level = st.rtt == null ? '' : st.rtt < 40 ? 'good' : st.rtt < 120 ? 'ok' : 'bad';
    }, 1000);
  }
  function stopStats() { clearInterval(statsTimer); statsTimer = null; $('tbStats').textContent = ''; }

  const QUALITY_LABEL = { fluid: 'Fluidez', balanced: 'Equilibrado', sharp: 'Nitidez' };
  function setQuality(mode) {
    localStorage.setItem('puente.quality', mode);
    api.saveSettings();
    $('qualityBtn').textContent = QUALITY_LABEL[mode];
    $('qualityBtn').dataset.mode = mode;
    send({ t: 'quality', mode });
  }
  $('qualityBtn').addEventListener('click', () => {
    const order = ['fluid', 'balanced', 'sharp'];
    const next = order[(order.indexOf($('qualityBtn').dataset.mode) + 1) % order.length];
    setQuality(next);
    toast('Modo: ' + QUALITY_LABEL[next]);
  });

  // Cambiar entre las pantallas del otro equipo.
  let screens = null;
  function renderScreens(info) {
    screens = info && Array.isArray(info.list) && info.list.length > 1 ? info : null;
    const btn = $('screenBtn');
    btn.hidden = !screens;
    if (!screens) return;
    const i = screens.list.findIndex((d) => d.id === screens.current);
    btn.querySelector('b').textContent = `${i + 1}/${screens.list.length}`;
    btn.title = `Viendo ${screens.list[i] ? screens.list[i].name : 'pantalla'}. Pulsa para pasar a la siguiente.`;
  }
  $('screenBtn').addEventListener('click', () => {
    if (!screens) return;
    const i = screens.list.findIndex((d) => d.id === screens.current);
    const next = screens.list[(i + 1) % screens.list.length];
    send({ t: 'screen', id: next.id });
    toast('Cambiando a ' + next.name);
  });

  $('cancelWait').addEventListener('click', () => state.controller && state.controller.close());
  $('endRemote').addEventListener('click', () => state.controller && state.controller.close());
  $('fullscreenBtn').addEventListener('click', () => api.window('fullscreen'));

  // Botones de la ventana (la ventana no tiene marco del sistema).
  $('minBtn').addEventListener('click', () => api.window('minimize'));
  $('maxBtn').addEventListener('click', () => api.window('maximize'));
  $('closeBtn').addEventListener('click', () => api.window('close'));

  // Barra flotante: se esconde sola y aparece al acercar el ratón arriba.
  let tbTimer;
  function showToolbar() {
    $('toolbar').classList.remove('hidden');
    $('winctl').classList.remove('faded');
    clearTimeout(tbTimer);
    tbTimer = setTimeout(() => { $('toolbar').classList.add('hidden'); $('winctl').classList.add('faded'); }, 2500);
  }
  $('toolbar').addEventListener('mouseenter', () => { clearTimeout(tbTimer); $('toolbar').classList.remove('hidden'); });
  $('toolbar').addEventListener('mouseleave', showToolbar);

  // Coordenadas normalizadas dentro de la imagen (respetando las bandas negras).
  const video = $('remoteVideo');
  function point(e) {
    const r = video.getBoundingClientRect();
    const vw = video.videoWidth || 16, vh = video.videoHeight || 9;
    const scale = Math.min(r.width / vw, r.height / vh);
    const w = vw * scale, h = vh * scale;
    const x = (e.clientX - r.left - (r.width - w) / 2) / w;
    const y = (e.clientY - r.top - (r.height - h) / 2) / h;
    return { x, y, inside: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
  }
  const send = (msg) => state.controller && state.controller.send(msg);

  let lastMove = null, moveQueued = false;
  video.addEventListener('mousemove', (e) => {
    if (e.clientY < 48) showToolbar();
    const p = point(e);
    if (!p.inside) return;
    lastMove = p;
    if (!moveQueued) {
      moveQueued = true;
      requestAnimationFrame(() => {
        moveQueued = false;
        if (lastMove) send({ t: 'move', x: lastMove.x, y: lastMove.y });
      });
    }
  });
  video.addEventListener('mousedown', (e) => {
    const p = point(e);
    if (!p.inside) return;
    e.preventDefault();
    send({ t: 'down', b: e.button, x: p.x, y: p.y });
  });
  window.addEventListener('mouseup', (e) => {
    if (state.view !== 'remote') return;
    const p = point(e);
    send({ t: 'up', b: e.button, x: Math.min(Math.max(p.x, 0), 1), y: Math.min(Math.max(p.y, 0), 1) });
  });
  video.addEventListener('contextmenu', (e) => e.preventDefault());
  video.addEventListener('wheel', (e) => {
    e.preventDefault();
    const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
    send({ t: 'wheel', dx: e.deltaX * k, dy: e.deltaY * k });
  }, { passive: false });

  // Teclado: los caracteres se envían como texto (respeta la distribución del
  // teclado) y los atajos / teclas especiales como combinaciones.
  const MODIFIERS = new Set(['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'CapsLock']);
  window.addEventListener('keydown', (e) => {
    if (state.view !== 'remote') return;
    e.preventDefault();
    if (MODIFIERS.has(e.code) || e.key === 'Dead' || e.isComposing) return;
    const printable = e.key.length === 1;
    const altGr = e.ctrlKey && e.altKey && api.platform === 'win32';
    if (printable && !e.metaKey && ((!e.ctrlKey && !e.altKey) || altGr)) {
      send({ t: 'text', s: e.key });
    } else {
      const mods = [];
      if (e.ctrlKey) mods.push('ctrl');
      if (e.altKey) mods.push('alt');
      if (e.shiftKey) mods.push('shift');
      if (e.metaKey) mods.push('meta');
      send({ t: 'key', code: e.code, mods });
    }
  });

  // ---------- Ajustes: servidor y clave ----------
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
    api.saveSettings();
    location.reload(); // se aplica con un código nuevo
  });

  // ---------- Crear el servidor en Cloudflare ----------
  function newKey() {
    const abc = 'abcdefghijkmnpqrstuvwxyz23456789';
    const b = crypto.getRandomValues(new Uint8Array(24));
    return Array.from(b, (x) => abc[x % abc.length]).join('').replace(/(.{6})(?!$)/g, '$1-');
  }
  function openCreate() {
    $('settings').classList.remove('open');
    $('createForm').hidden = false;
    $('createDone').hidden = true;
    $('cfToken').value = '';
    $('createStatus').textContent = '';
    $('doCreate').disabled = false;
    $('create').classList.add('open');
    setTimeout(() => $('cfToken').focus(), 50);
  }
  $('openCreate').addEventListener('click', openCreate);
  $('cfSignup').addEventListener('click', () => api.openCfSignup());
  $('cfTokens').addEventListener('click', () => api.openCfTokens());
  $('closeCreate').addEventListener('click', () => { $('create').classList.remove('open'); openSettings(); });
  api.onCfProgress((text) => { $('createStatus').textContent = text; });

  let created = null;
  $('doCreate').addEventListener('click', async () => {
    const token = $('cfToken').value.trim();
    if (!token) { $('createStatus').textContent = 'Pega primero el token de Cloudflare.'; return; }
    // Si este equipo ya tenía clave, se mantiene para no romper los demás equipos.
    const key = $('cfUseKey').checked ? (localStorage.getItem('puente.key') || newKey()) : '';
    $('doCreate').disabled = true;
    $('createStatus').textContent = 'Conectando con Cloudflare…';
    const res = await api.cfDeploy(token, key);
    $('cfToken').value = '';
    if (!res.ok) {
      $('createStatus').textContent = res.error;
      $('doCreate').disabled = false;
      return;
    }
    // Una dirección nueva puede tardar un poco en estar disponible.
    let ready = false;
    for (let i = 0; i < 30 && !ready; i++) {
      $('createStatus').textContent = 'Esperando a que la dirección esté disponible…';
      ready = (await Puente.checkServer(res.url, key)) === 'ok';
      if (!ready) await new Promise((r) => setTimeout(r, 3000));
    }
    localStorage.setItem('puente.signal', res.url);
    if (key) localStorage.setItem('puente.key', key); else localStorage.removeItem('puente.key');
    api.saveSettings();
    created = { url: res.url, key };
    $('doneUrl').value = res.url;
    $('doneKey').value = key;
    $('doneKeyRow').hidden = !key;
    $('doneKeyWarn').hidden = !key;
    $('doneNote').textContent = ready ? '' : 'La dirección es nueva y Cloudflare puede tardar unos minutos en activarla. Si al principio sale "Sin servidor", espera un poco.';
    $('createForm').hidden = true;
    $('createDone').hidden = false;
  });
  $('copyDone').addEventListener('click', async () => {
    if (!created) return;
    const text = `Servidor de Puente: ${created.url}` + (created.key ? `\nClave: ${created.key}` : '');
    try { await navigator.clipboard.writeText(text); toast('Datos copiados'); } catch {}
  });
  $('finishCreate').addEventListener('click', () => location.reload());

  // ---------- Arranque ----------
  (async () => {
    const info = await api.deviceInfo();
    state.name = info.name; // el nombre del equipo en Windows

    register();
    if (!Puente.configured()) openSettings();
  })();
})();
