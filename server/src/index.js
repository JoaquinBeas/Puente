// Punto de encuentro de Puente (Cloudflare Worker + Durable Objects).
//
// Sólo presenta a los dos equipos: el equipo controlado se conecta aquí con su
// código y espera; el que controla se conecta con el mismo código y ambos se
// pasan los mensajes de negociación de WebRTC. La imagen y el control NUNCA pasan
// por aquí: van directos entre equipos, o por el relé TURN si no hay otra ruta.
//
// Rutas:
//   GET  /ice                      servidores STUN/TURN para WebRTC
//   WS   /host?code=123456789      el equipo controlado espera conexiones
//   WS   /join?code=123456789      el que controla llama a ese código
//
// Si se define el secreto ACCESS_KEY (wrangler secret put ACCESS_KEY), todas las
// rutas exigen ?key=<clave>: así nadie que no la tenga puede usar tu servidor.

const CODE = /^\d{9}$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
    const allowed = !env.ACCESS_KEY || await sameKey(url.searchParams.get('key') || '', env.ACCESS_KEY);

    if (url.pathname === '/ice') {
      if (!allowed) return new Response('Clave incorrecta', { status: 401, headers: cors });
      return Response.json({ iceServers: await iceServers(env) }, { headers: cors });
    }

    if (url.pathname === '/host' || url.pathname === '/join') {
      const code = url.searchParams.get('code') || '';
      if (!CODE.test(code)) return new Response('Código no válido', { status: 400 });
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Se esperaba WebSocket', { status: 426 });
      if (!allowed) {
        // Se acepta sólo para avisar a la app de que la clave no vale.
        const [client, server] = Object.values(new WebSocketPair());
        server.accept();
        server.send(JSON.stringify({ t: 'denied' }));
        server.close(4003, 'denied');
        return new Response(null, { status: 101, webSocket: client });
      }
      const room = env.ROOMS.get(env.ROOMS.idFromName(code));
      return room.fetch(request);
    }

    if (url.pathname === '/') return new Response('Puente: punto de encuentro activo.', { headers: cors });
    return new Response('No encontrado', { status: 404 });
  },
};

// Compara la clave sin filtrar información por el tiempo de respuesta.
async function sameKey(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

// STUN siempre; TURN sólo si se configuró una clave de Cloudflare Realtime.
let cached = null;
async function iceServers(env) {
  const stun = [{ urls: 'stun:stun.cloudflare.com:3478' }];
  if (!env.TURN_KEY_ID || !env.TURN_KEY_TOKEN) return stun;
  if (cached && cached.expires > Date.now()) return cached.servers;
  try {
    const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.TURN_KEY_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 86400 }),
    });
    if (!res.ok) return stun;
    const data = await res.json();
    // Los puertos 53 no funcionan en algunos navegadores: se quitan.
    const servers = (data.iceServers || []).map((s) => ({
      ...s,
      urls: [].concat(s.urls).filter((u) => !/:53\b/.test(u)),
    }));
    cached = { servers, expires: Date.now() + 6 * 3600 * 1000 };
    return servers;
  } catch (_) {
    return stun;
  }
}

// Una "sala" por código: como mucho un equipo controlado y un controlador.
export class Room {
  constructor(state) {
    this.state = state;
    // Respuesta automática a los latidos sin despertar al objeto (gratis).
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  sockets(tag) {
    return this.state.getWebSockets(tag);
  }

  async fetch(request) {
    const role = new URL(request.url).pathname === '/host' ? 'host' : 'ctl';
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server, [role]);

    const send = (ws, msg) => { try { ws.send(JSON.stringify(msg)); } catch (_) {} };
    const others = (tag) => this.sockets(tag).filter((ws) => ws !== server);

    if (role === 'host') {
      if (others('host').length) {
        send(server, { t: 'taken' });
        server.close(4001, 'taken');
      } else {
        send(server, { t: 'ready' });
      }
    } else {
      const host = this.sockets('host')[0];
      if (!host) {
        send(server, { t: 'offline' });
        server.close(4004, 'offline');
      } else if (others('ctl').length) {
        send(server, { t: 'busy' });
        server.close(4009, 'busy');
      } else {
        send(server, { t: 'joined' });
      }
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, data) {
    // Texto: negociación y control. Binario: imagen del plan B.
    const size = typeof data === 'string' ? data.length : data.byteLength;
    if (size > 1024 * 1024) return;
    const [role] = this.state.getTags(ws);
    const target = this.sockets(role === 'host' ? 'ctl' : 'host')[0];
    if (target) try { target.send(data); } catch (_) {}
  }

  async webSocketClose(ws) {
    const [role] = this.state.getTags(ws);
    if (role === 'host') {
      for (const c of this.sockets('ctl')) {
        try { c.send(JSON.stringify({ t: 'bye' })); c.close(1000, 'host-left'); } catch (_) {}
      }
    } else {
      for (const h of this.sockets('host')) {
        try { h.send(JSON.stringify({ t: 'peer-left' })); } catch (_) {}
      }
    }
    try { ws.close(); } catch (_) {}
  }

  async webSocketError(ws) {
    return this.webSocketClose(ws);
  }
}
