// Sube el punto de encuentro (server/src/index.js) a la cuenta de Cloudflare
// del usuario con un token de API. El token sólo se usa durante la subida:
// no se guarda en ningún sitio.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { net } = require('electron');

const API = process.env.PUENTE_CF_API || 'https://api.cloudflare.com/client/v4';
const SCRIPT = 'puente';
const COMPAT = '2026-11-01'; // igual que server/wrangler.toml

class CfError extends Error {}

async function cf(token, method, url, body, isForm) {
  let res;
  try {
    res = await net.fetch(API + url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
  } catch {
    throw new CfError('No se puede llegar a Cloudflare. Revisa la conexión a internet.');
  }
  let data = null;
  try { data = await res.json(); } catch {}
  if (!data || !data.success) {
    const msg = data && data.errors && data.errors[0] ? data.errors[0].message : `HTTP ${res.status}`;
    const err = new CfError(msg);
    err.status = res.status;
    err.code = data && data.errors && data.errors[0] && data.errors[0].code;
    throw err;
  }
  return data.result;
}

function scriptSource() {
  return fs.readFileSync(path.join(__dirname, '..', 'server', 'src', 'index.js'), 'utf8');
}

// progress(texto) informa de cada paso a la interfaz.
async function deployServer(token, key, progress = () => {}) {
  token = String(token || '').trim();
  if (!token) throw new CfError('Falta el token de Cloudflare.');

  progress('Comprobando el token…');
  try {
    await cf(token, 'GET', '/user/tokens/verify');
  } catch (e) {
    if (e instanceof CfError && (e.status === 401 || e.status === 403 || e.status === 400)) {
      throw new CfError('Cloudflare no acepta ese token. Cópialo de nuevo (sólo se muestra una vez al crearlo).');
    }
    throw e;
  }

  const accounts = await cf(token, 'GET', '/accounts?per_page=50');
  if (!accounts || !accounts.length) {
    throw new CfError('El token no tiene acceso a ninguna cuenta. Usa la plantilla "Edit Cloudflare Workers".');
  }
  const acc = accounts[0].id;

  // Subdominio workers.dev de la cuenta (las cuentas nuevas no tienen).
  progress('Preparando la dirección…');
  let sub = null;
  try {
    sub = (await cf(token, 'GET', `/accounts/${acc}/workers/subdomain`)).subdomain;
  } catch (e) {
    if (e.status !== 404 && e.code !== 10007) throw permissionHint(e);
  }
  if (!sub) {
    const wanted = 'puente-' + crypto.randomBytes(4).toString('hex');
    sub = (await cf(token, 'PUT', `/accounts/${acc}/workers/subdomain`, { subdomain: wanted })).subdomain || wanted;
  }

  // Si el servidor ya existía, su sala (Durable Object) ya está creada.
  let tag = null;
  try {
    const list = await cf(token, 'GET', `/accounts/${acc}/workers/scripts`);
    const existing = (list || []).find((s) => s.id === SCRIPT);
    if (existing) tag = existing.migration_tag || null;
  } catch (e) { throw permissionHint(e); }

  progress('Subiendo el servidor…');
  const bindings = [{ type: 'durable_object_namespace', name: 'ROOMS', class_name: 'Room' }];
  if (key) bindings.push({ type: 'secret_text', name: 'ACCESS_KEY', text: key });
  const metadata = { main_module: 'index.js', compatibility_date: COMPAT, bindings };
  if (!tag) metadata.migrations = { new_tag: 'v1', new_sqlite_classes: ['Room'] };

  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('index.js', new Blob([scriptSource()], { type: 'application/javascript+module' }), 'index.js');
  try {
    await cf(token, 'PUT', `/accounts/${acc}/workers/scripts/${SCRIPT}`, form, true);
  } catch (e) { throw permissionHint(e); }

  progress('Activando la dirección pública…');
  await cf(token, 'POST', `/accounts/${acc}/workers/scripts/${SCRIPT}/subdomain`, { enabled: true, previews_enabled: false });

  return { url: process.env.PUENTE_CF_URL || `https://${SCRIPT}.${sub}.workers.dev` };
}

function permissionHint(e) {
  if (e instanceof CfError && (e.status === 403 || e.code === 10000)) {
    return new CfError('El token no tiene permiso para crear Workers. Créalo con la plantilla "Edit Cloudflare Workers".');
  }
  return e;
}

module.exports = { deployServer, CfError };
