// Núcleo compartido entre la app de escritorio y la app Android.
// (La copia del móvil se genera con `npm run sync`; edita sólo src/renderer/core.js.)
//
// Cómo se conectan dos equipos:
//  1. El equipo controlado se conecta (saliente) al punto de encuentro de Puente
//     en Cloudflare con su código de 9 cifras y espera.
//  2. El que controla se conecta con el mismo código. El punto de encuentro sólo
//     les pasa los mensajes de negociación de WebRTC.
//  3. WebRTC abre un túnel directo entre los dos (o por el relé TURN si las redes
//     no lo permiten). La imagen y el control van cifrados (DTLS-SRTP).
// Como los dos sólo hacen conexiones salientes, no hace falta abrir puertos ni
// tocar el firewall.

/* global PUENTE_CONFIG */
(function (global) {
  const PROTOCOL = 3;
  // Servidor (punto de encuentro) y clave: los pone cada usuario en Ajustes.
  const CFG = global.PUENTE_CONFIG || {};
  const SIGNAL = String(CFG.signal || '').trim().replace(/\/+$/, '');
  const KEY = String(CFG.key || '').trim();
  const wsBase = SIGNAL.replace(/^http/, 'ws');
  const keyParam = KEY ? `key=${encodeURIComponent(KEY)}` : '';
  const configured = () => /^https?:\/\/[^\s/]+/.test(SIGNAL);

  // Comprueba un servidor antes de guardarlo: 'ok', 'key' (clave incorrecta) o 'down'.
  async function checkServer(url, key) {
    const base = String(url || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^\s/]+/.test(base)) return 'down';
    try {
      const res = await fetch(`${base}/ice${key ? `?key=${encodeURIComponent(key)}` : ''}`, { cache: 'no-store' });
      if (res.status === 401) return 'key';
      return res.ok ? 'ok' : 'down';
    } catch (_) { return 'down'; }
  }

  // ---------- Código de 9 cifras ----------
  function newCode(previous) {
    let code;
    do {
      const buf = new Uint32Array(9);
      crypto.getRandomValues(buf);
      code = Array.from(buf, (n) => n % 10).join('');
      if (code[0] === '0') code = String(1 + (buf[0] % 9)) + code.slice(1);
    } while (code === previous);
    return code;
  }
  const normalizeCode = (s) => String(s || '').replace(/\D/g, '').slice(0, 9);
  const formatCode = (s) => normalizeCode(s).replace(/(\d{3})(?=\d)/g, '$1 ');

  // ---------- STUN/TURN desde el punto de encuentro ----------
  let iceCache = null;
  async function rtcConfig() {
    if (!iceCache || iceCache.expires < Date.now()) {
      let iceServers = [{ urls: 'stun:stun.cloudflare.com:3478' }];
      try {
        const res = await fetch(`${SIGNAL}/ice${keyParam ? '?' + keyParam : ''}`, { cache: 'no-store' });
        if (res.ok) iceServers = (await res.json()).iceServers || iceServers;
      } catch (_) { /* sin red: sólo funcionará en la red local */ }
      iceCache = { iceServers, expires: Date.now() + 3600 * 1000 };
    }
    return { iceServers: iceCache.iceServers, bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' };
  }

  // Ordena los códecs en el propio transceptor (H.264 primero: hardware).
  function preferH264(transceiver) {
    if (!transceiver || !transceiver.setCodecPreferences || !global.RTCRtpReceiver) return;
    const caps = RTCRtpReceiver.getCapabilities('video');
    if (!caps) return;
    const rank = (c) => ({ 'video/H264': 0, 'video/VP8': 1, 'video/VP9': 2, 'video/AV1': 3 }[c.mimeType] ?? 4);
    try { transceiver.setCodecPreferences(caps.codecs.slice().sort((a, b) => rank(a) - rank(b))); } catch (_) {}
  }

  // WebSocket con el punto de encuentro, con latido para que no se cierre.
  function openSignal(path, code, timeout = 10000) {
    return new Promise((resolve, reject) => {
      let ws;
      try { ws = new WebSocket(`${wsBase}/${path}?code=${code}${keyParam ? '&' + keyParam : ''}`); } catch (err) { return reject(err); }
      const t = setTimeout(() => { try { ws.close(); } catch (_) {} reject(new Error('timeout')); }, timeout);
      ws.addEventListener('open', () => {
        clearTimeout(t);
        const beat = setInterval(() => { if (ws.readyState === 1) ws.send('ping'); }, 25000);
        ws.addEventListener('close', () => clearInterval(beat));
        resolve(ws);
      });
      ws.addEventListener('error', () => { clearTimeout(t); reject(new Error('error')); });
    });
  }
  const parse = (data) => { if (data === 'pong') return null; try { return JSON.parse(data); } catch (_) { return null; } };

  // ---------- Baja latencia ----------
  // El receptor no acumula imágenes: se muestran en cuanto llegan.
  function lowLatencyReceiver(pc) {
    if (!pc) return;
    pc.getReceivers().forEach((r) => {
      try { if ('jitterBufferTarget' in r) r.jitterBufferTarget = 0; } catch (_) {}
      try { if ('playoutDelayHint' in r) r.playoutDelayHint = 0; } catch (_) {}
    });
  }

  // Modos de calidad que el controlador puede pedir.
  const QUALITY = {
    fluid:    { degradationPreference: 'maintain-framerate', maxFramerate: 60, maxBitrate: 20e6, hint: 'motion' },
    balanced: { degradationPreference: 'balanced',           maxFramerate: 60, maxBitrate: 20e6, hint: 'detail' },
    sharp:    { degradationPreference: 'maintain-resolution', maxFramerate: 30, maxBitrate: 25e6, hint: 'text' },
  };

  async function tuneSender(pc, track, mode) {
    const q = QUALITY[mode] || QUALITY.fluid;
    if (track) try { track.contentHint = q.hint; } catch (_) {}
    if (!pc) return;
    for (const sender of pc.getSenders()) {
      if (!sender.track || sender.track.kind !== 'video') continue;
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = q.maxBitrate;
      p.encodings[0].maxFramerate = q.maxFramerate;
      p.encodings[0].priority = 'high';
      p.encodings[0].networkPriority = 'high';
      p.degradationPreference = q.degradationPreference;
      try { await sender.setParameters(p); } catch (_) {
        delete p.degradationPreference;
        try { await sender.setParameters(p); } catch (_) {}
      }
    }
  }

  async function sessionStats(pc, dir) {
    if (!pc) return null;
    const report = await pc.getStats();
    const out = { rtt: null, fps: null, route: null, codec: null, kbps: null };
    let pair = null;
    const codecs = {};
    report.forEach((s) => {
      if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s;
      if (s.type === 'codec') codecs[s.id] = s.mimeType;
      if (s.type === dir + '-rtp' && s.kind === 'video') {
        out.fps = s.framesPerSecond ?? null;
        out.codec = s.codecId;
        out.bytes = dir === 'inbound' ? s.bytesReceived : s.bytesSent;
      }
    });
    if (pair) {
      out.rtt = pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null;
      const local = report.get(pair.localCandidateId);
      const remote = report.get(pair.remoteCandidateId);
      const types = [local && local.candidateType, remote && remote.candidateType];
      out.route = types.includes('relay') ? 'relay' : types.every((t) => t === 'host') ? 'lan' : 'direct';
    }
    if (out.codec) out.codec = (codecs[out.codec] || '').replace('video/', '');
    return out;
  }

  class Emitter {
    constructor() { this._h = {}; }
    on(ev, fn) { (this._h[ev] = this._h[ev] || []).push(fn); return this; }
    emit(ev, ...a) { (this._h[ev] || []).forEach((fn) => fn(...a)); }
  }

  // Resumen de la negociación ICE (sin direcciones IP) para diagnosticar fallos.
  async function iceDiagnosis(pc) {
    if (!pc) return '';
    const stats = await pc.getStats();
    const local = new Set(), remote = new Set();
    let pairs = 0, answered = 0, reached = 0;
    stats.forEach((r) => {
      const kind = (c) => `${c.candidateType}${c.protocol === 'tcp' ? '/tcp' : ''}${c.address && c.address.includes(':') ? '/v6' : ''}`;
      if (r.type === 'local-candidate') local.add(kind(r));
      if (r.type === 'remote-candidate') remote.add(kind(r));
      if (r.type === 'candidate-pair') {
        pairs++;
        if (r.responsesReceived > 0) answered++;
        if (r.requestsReceived > 0) reached++;
      }
    });
    const list = (set) => (set.size ? [...set].join(', ') : 'ninguno');
    return `Diagnóstico: este equipo [${list(local)}] · el otro [${list(remote)}] · ` +
      `${pairs} pruebas, ${answered} con respuesta, ${reached} recibidas del otro.`;
  }

  // ---------- IP locales del móvil ----------
  // Android esconde la IP local de sus candidatos ICE tras un nombre aleatorio
  // "xxxx.local". El ordenador no puede llamar a ese nombre (el firewall de Windows
  // bloquea la respuesta mDNS), así que sólo podía entrar el móvil en el PC, y el
  // firewall también lo bloqueaba. La app Android nos da sus IP reales y aquí se
  // añaden copias de esos candidatos con la IP, para que el PC llame al móvil.
  let localAddressProvider = null;
  function setLocalAddressProvider(fn) { localAddressProvider = fn; }

  async function localAddresses() {
    if (!localAddressProvider) return [];
    try {
      const list = await localAddressProvider();
      return Array.isArray(list) ? list.filter((a) => typeof a === 'string' && a) : [];
    } catch (_) { return []; }
  }

  function expandMdns(c, addrs) {
    if (!c || !c.candidate || !addrs.length) return [];
    const parts = c.candidate.split(' ');
    if (parts.length < 8 || !/\.local$/i.test(parts[4])) return [];
    return addrs.map((ip) => {
      const p = parts.slice();
      p[4] = ip;
      return { ...c, candidate: p.join(' ') };
    });
  }

  // ---------- Plan B: vídeo por el punto de encuentro ----------
  // Si no hay camino directo (VPN, datos móviles, redes cerradas), el equipo
  // controlado comprime la pantalla con WebCodecs y la manda por el mismo
  // WebSocket del punto de encuentro. Va cifrado con TLS hasta Cloudflare.
  const RELAY_FPS = 30;
  const RELAY_QUALITY = { fluid: 0.06, balanced: 0.09, sharp: 0.14 }; // bits por píxel y fotograma
  const RELAY_CODECS = ['avc1.640033', 'avc1.4d0033', 'avc1.42e033', 'avc1.42e01f', 'vp8'];

  class RelaySender {
    constructor(ws, track) {
      this.ws = ws;
      this.mode = 'fluid';
      this.seq = 0;
      this.stopped = false;
      this.setTrack(track);
    }

    setTrack(track) {
      if (this.reader) { try { this.reader.cancel(); } catch (_) {} }
      this.track = track;
      this.needKey = true;
      this.size = null;
      this._loop(track);
    }

    setQuality(mode) {
      if (!RELAY_QUALITY[mode]) return;
      this.mode = mode;
      this.size = null; // se reconfigura con el nuevo caudal
    }

    requestKey() { this.needKey = true; }

    async _configure(w, h) {
      const bitrate = Math.round(Math.min(8e6, Math.max(1e6, w * h * RELAY_FPS * RELAY_QUALITY[this.mode])));
      for (const codec of RELAY_CODECS) {
        const cfg = { codec, width: w, height: h, bitrate, framerate: RELAY_FPS, latencyMode: 'realtime',
          hardwareAcceleration: 'no-preference' };
        if (codec.startsWith('avc1')) cfg.avc = { format: 'annexb' };
        try {
          const ok = await VideoEncoder.isConfigSupported(cfg);
          if (!ok.supported) continue;
          if (this.encoder) { try { this.encoder.close(); } catch (_) {} }
          this.encoder = new VideoEncoder({
            output: (chunk) => this._out(chunk),
            error: (err) => { console.error('Codificador', err); this.size = null; },
          });
          this.encoder.configure(cfg);
          this.size = { w, h };
          this.codec = codec;
          this.needKey = true;
          this.ws.send(JSON.stringify({ t: 'rcfg', codec, w, h }));
          return true;
        } catch (_) { /* siguiente códec */ }
      }
      return false;
    }

    async _loop(track) {
      const reader = this.reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
      let last = -Infinity;
      for (;;) {
        let r;
        try { r = await reader.read(); } catch (_) { break; }
        if (r.done || this.stopped || this.reader !== reader) { if (r.value) r.value.close(); break; }
        const frame = r.value;
        try {
          if (frame.timestamp - last < 1e6 / RELAY_FPS - 2000) continue; // máximo 30 fps
          const w = frame.displayWidth & ~1, h = frame.displayHeight & ~1;
          if (!this.size || this.size.w !== w || this.size.h !== h) {
            if (!(await this._configure(w, h))) { console.error('Sin códec para el plan B'); continue; }
          }
          // Si la red no da abasto, se descartan imágenes en vez de acumular retraso.
          if (this.ws.readyState !== 1) continue;
          if (this.ws.bufferedAmount > 600 * 1024 || this.encoder.encodeQueueSize > 2) { this.needKey = true; continue; }
          last = frame.timestamp;
          this.encoder.encode(frame, { keyFrame: this.needKey || this.seq % (RELAY_FPS * 10) === 0 });
          this.needKey = false;
        } catch (err) {
          console.error('Plan B', err);
        } finally {
          frame.close();
        }
      }
    }

    _out(chunk) {
      if (this.stopped || this.ws.readyState !== 1) return;
      const buf = new ArrayBuffer(13 + chunk.byteLength);
      const dv = new DataView(buf);
      dv.setUint8(0, chunk.type === 'key' ? 1 : 0);
      dv.setUint32(1, this.seq++);
      dv.setFloat64(5, chunk.timestamp);
      chunk.copyTo(new Uint8Array(buf, 13));
      if (buf.byteLength > 900 * 1024) { this.needKey = true; return; } // demasiado grande para el WebSocket
      this.ws.send(buf);
    }

    stop() {
      this.stopped = true;
      if (this.reader) { try { this.reader.cancel(); } catch (_) {} }
      if (this.encoder) { try { this.encoder.close(); } catch (_) {} }
    }
  }

  class RelayReceiver extends Emitter {
    constructor() {
      super();
      this.canvas = document.createElement('canvas');
      this.canvas.width = 16; this.canvas.height = 9;
      this.ctx = this.canvas.getContext('2d', { alpha: false, desynchronized: true });
      this.stream = this.canvas.captureStream();
      this.frames = 0;
      this.times = [];
    }

    config(cfg) {
      if (this.decoder) { try { this.decoder.close(); } catch (_) {} }
      this.codec = cfg.codec;
      this.waitKey = true;
      this.decoder = new VideoDecoder({
        output: (f) => {
          if (this.canvas.width !== f.displayWidth || this.canvas.height !== f.displayHeight) {
            this.canvas.width = f.displayWidth; this.canvas.height = f.displayHeight;
          }
          this.ctx.drawImage(f, 0, 0);
          f.close();
          this.times.push(performance.now());
          if (this.times.length > 60) this.times.shift();
          if (this.frames++ === 0) this.emit('first');
        },
        error: (err) => { console.error('Decodificador', err); this.emit('needkey'); this.config(cfg); },
      });
      this.decoder.configure({ codec: cfg.codec, optimizeForLatency: true, hardwareAcceleration: 'no-preference' });
    }

    chunk(buf) {
      if (!this.decoder || this.decoder.state !== 'configured') return;
      const dv = new DataView(buf);
      const key = dv.getUint8(0) === 1;
      if (this.waitKey && !key) return;
      this.waitKey = false;
      // Si se acumulan, se salta hasta la siguiente imagen completa: mejor saltar que ir con retraso.
      if (this.decoder.decodeQueueSize > 4 && !key) { this.waitKey = true; this.emit('needkey'); return; }
      try {
        this.decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: dv.getFloat64(5), data: new Uint8Array(buf, 13) }));
      } catch (err) { this.waitKey = true; this.emit('needkey'); }
    }

    fps() {
      const t = this.times;
      if (t.length < 2 || performance.now() - t[t.length - 1] > 1500) return 0;
      return ((t.length - 1) * 1000) / (t[t.length - 1] - t[0]);
    }

    stop() {
      if (this.decoder) { try { this.decoder.close(); } catch (_) {} }
      this.stream.getTracks().forEach((x) => x.stop());
    }
  }

  const canRelay = () => typeof VideoDecoder !== 'undefined' && !!HTMLCanvasElement.prototype.captureStream;

  // ---------- Equipo controlado: espera en el punto de encuentro ----------
  // Eventos: 'ready', 'taken', 'down' (se perdió la conexión), 'signal' (mensaje), 'left'.
  class HostLink extends Emitter {
    constructor(code) {
      super();
      this.code = code;
      this.ws = null;
      this.stopped = false;
    }

    async start() {
      try {
        this.ws = await openSignal('host', this.code);
      } catch (_) {
        if (!this.stopped) this.emit('down');
        return;
      }
      this.ws.addEventListener('message', (e) => {
        const msg = parse(e.data);
        if (!msg) return;
        if (msg.t === 'ready') this.emit('ready');
        else if (msg.t === 'taken') { this.stopped = true; this.emit('taken'); }
        else if (msg.t === 'denied') { this.stopped = true; this.emit('denied'); }
        else if (msg.t === 'peer-left') this.emit('left');
        else this.emit('signal', msg);
      });
      this.ws.addEventListener('close', () => { if (!this.stopped) this.emit('down'); });
    }

    send(msg) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg)); }

    stop() {
      this.stopped = true;
      try { this.ws && this.ws.close(); } catch (_) {}
    }
  }

  // ---------- Lado que controla ----------
  // Eventos: 'waiting', 'accepted' (nombre), 'connecting', 'stream', 'message' (del otro equipo),
  // 'closed' (motivo).
  class Controller extends Emitter {
    constructor(info) {
      super();
      this.info = info;
      this.ws = null;
      this.pc = null;
      this.channels = {};
      this.closed = false;
      this.leaving = false;
      this.queue = Promise.resolve();
      this.stream = null;
      this.shown = false;
    }

    async connect(code) {
      if (!configured()) return this._finish('Primero configura tu servidor en Ajustes.');
      this.iceConfig = rtcConfig(); // se pide ya, para no retrasar la conexión después
      this.addrs = localAddresses();
      try {
        this.ws = await openSignal('join', normalizeCode(code));
      } catch (_) {
        return this._finish('Sin conexión a internet.');
      }
      if (this.closed) { try { this.ws.close(); } catch (_) {} return; }
      this.ws.binaryType = 'arraybuffer';
      // Los mensajes se procesan en orden: los candidatos ICE no pueden adelantarse a la oferta.
      this.ws.addEventListener('message', (e) => {
        if (e.data instanceof ArrayBuffer) { if (this.relay) this.relay.chunk(e.data); return; }
        const m = parse(e.data);
        if (m) this.queue = this.queue.then(() => this._onSignal(m)).catch((err) => console.error('Señal', err));
      });
      this.ws.addEventListener('close', () => {
        // Con la sesión directa ya establecida, el vídeo sigue aunque se cierre el saludo.
        if (!(this.pc && this.pc.connectionState === 'connected')) this._finish(this.shown ? 'Se ha cortado la conexión con el otro equipo.' : 'Se perdió la conexión.');
      });
    }

    _signal(msg) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg)); }

    async _onSignal(msg) {
      switch (msg.t) {
        case 'joined':
          this._signal({ t: 'hello', protocol: PROTOCOL, ...this.info });
          this.emit('waiting');
          break;
        case 'denied': this._finish('El servidor ha rechazado la clave. Revísala en Ajustes.'); break;
        case 'offline': this._finish('No hay ningún equipo con ese código. Comprueba que Puente esté abierto en él.'); break;
        case 'busy': this._finish('Ese equipo ya está en otra sesión.'); break;
        case 'accepted': this.emit('accepted', msg.name); break;
        case 'rejected': this._finish('El otro equipo ha rechazado la conexión.'); break;
        // Si llega antes de tener imagen, el otro equipo no ha podido abrir el
        // camino directo: se explica con el diagnóstico en vez de "ha terminado".
        case 'bye':
          if (this.pc && !this.shown && !this.relay) await this._failDirect();
          else this._finish('El otro equipo ha terminado la sesión.');
          break;
        case 'offer': await this._answer(msg.sdp); break;
        case 'ice': if (this.pc && msg.c) await this.pc.addIceCandidate(msg.c).catch((err) => console.warn('ICE', err)); break;
        // Plan B
        case 'rcfg': if (this.relay) this.relay.config(msg); break;
        case 'peer': if (msg.m) this.emit('message', msg.m); break;
        case 'rpong': this.relayRtt = Math.round(performance.now() - msg.ts); break;
      }
    }

    async _answer(sdp) {
      if (localStorage.getItem('puente.forceRelay') === '1' && canRelay()) return this._startRelay();
      const pc = this.pc = new RTCPeerConnection(await this.iceConfig);
      const addrs = await this.addrs;
      pc.onicecandidate = (e) => {
        if (!e.candidate) return;
        const c = e.candidate.toJSON();
        this._signal({ t: 'ice', c });
        expandMdns(c, addrs).forEach((alt) => this._signal({ t: 'ice', c: alt }));
      };
      pc.ontrack = (e) => {
        lowLatencyReceiver(pc);
        this.stream = e.streams[0] || new MediaStream([e.track]);
        this._maybeShow();
      };
      pc.ondatachannel = (e) => {
        const ch = this.channels[e.channel.label] = e.channel;
        ch.onmessage = (ev) => { const m = parse(ev.data); if (m) this.emit('message', m); };
      };
      pc.onconnectionstatechange = () => {
        const st = pc.connectionState;
        if (st === 'connecting') this.emit('connecting');
        if (st === 'connected') this._maybeShow();
        if (st === 'failed') this._noDirect();
        if (st === 'closed' && !this.relay) this._finish('La sesión ha terminado.');
      };
      // Si en 8 s no hay camino directo, se pasa al plan B.
      this.connectTimer = setTimeout(() => { if (!this.shown) this._noDirect(); }, 8000);
      await pc.setRemoteDescription({ type: 'offer', sdp });
      pc.getTransceivers().forEach(preferH264);
      await pc.setLocalDescription(await pc.createAnswer());
      this._signal({ t: 'answer', sdp: pc.localDescription.sdp });
    }

    _noDirect() {
      if (this.closed || this.relay) return;
      if (canRelay()) this._startRelay();
      else this._failDirect();
    }

    // Plan B: el vídeo y el control pasan por el punto de encuentro.
    _startRelay() {
      clearTimeout(this.connectTimer);
      if (this.pc) { this.pc.onconnectionstatechange = null; try { this.pc.close(); } catch (_) {} this.pc = null; }
      this.channels = {};
      this.shown = false;
      const r = this.relay = new RelayReceiver();
      r.on('first', () => {
        clearTimeout(this.connectTimer);
        if (this.closed || this.shown) return;
        this.shown = true;
        this.emit('stream', r.stream);
      });
      r.on('needkey', () => this._signal({ t: 'rkey' }));
      this.emit('relay');
      this._signal({ t: 'relay' });
      this.pingTimer = setInterval(() => this._signal({ t: 'rping', ts: performance.now() }), 2000);
      this.connectTimer = setTimeout(() => {
        if (!this.shown) this._finish('No se pudo conectar con el otro equipo. Comprueba que los dos tengan internet.');
      }, 15000);
    }

    // Sin camino directo: se explica y se añade qué se ha probado, para saber dónde está el bloqueo.
    async _failDirect() {
      if (this.closed || this.failing) return;
      if (this.shown) return this._finish('Se ha cortado la conexión con el otro equipo.');
      this.failing = true;
      let diag = '';
      try { diag = await iceDiagnosis(this.pc); } catch (_) {}
      this._finish('No se pudo abrir un camino directo entre los dos equipos. Puede que una de las redes lo bloquee.' + (diag ? '\n\n' + diag : ''));
    }

    // La imagen se muestra sólo cuando ya hay conexión de verdad: nada de pantallas negras.
    _maybeShow() {
      if (this.shown || this.closed || !this.stream || !this.pc || this.pc.connectionState !== 'connected') return;
      this.shown = true;
      clearTimeout(this.connectTimer);
      this.emit('stream', this.stream);
    }

    // Los movimientos van por un canal que no espera a paquetes perdidos;
    // clics y teclas, por el canal fiable. El aviso de fin también va por aquí.
    send(msg) {
      if (this.relay) return this._signal({ t: 'in', m: msg });
      const fast = this.channels.move;
      const safe = this.channels.input;
      const ch = msg.t === 'move' && fast && fast.readyState === 'open' ? fast : safe;
      if (ch && ch.readyState === 'open') ch.send(JSON.stringify(msg));
    }

    async stats() {
      if (!this.relay) return sessionStats(this.pc, 'inbound');
      return { rtt: this.relayRtt ?? null, fps: this.relay.fps(), route: 'server', codec: (this.relay.codec || '').startsWith('avc1') ? 'H264' : 'VP8', kbps: null };
    }

    close() {
      this.leaving = true;
      this.send({ t: 'bye' });
      this._signal({ t: 'bye' });
      setTimeout(() => this._finish(null), 150);
    }

    _finish(reason) {
      if (this.closed) return;
      this.closed = true;
      clearTimeout(this.connectTimer);
      clearInterval(this.pingTimer);
      if (this.relay) this.relay.stop();
      if (this.leaving) reason = null;
      try { this.pc && this.pc.close(); } catch (_) {}
      try { this.ws && this.ws.close(); } catch (_) {}
      this.emit('closed', reason);
    }
  }

  global.Puente = {
    PROTOCOL, newCode, normalizeCode, formatCode, rtcConfig, preferH264, lowLatencyReceiver,
    tuneSender, sessionStats, QUALITY, HostLink, Controller, Emitter, configured, checkServer, setLocalAddressProvider, RelaySender,
  };
})(window);
