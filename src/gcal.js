// Integración con Google Calendar (googleapis).
//  - Cliente: OAuth 2.0 (el evento se crea en SU calendario, con recordatorios).
//  - Complejo: la cuenta de Google que el administrador conecta desde su panel (OAuth 2.0). Se crea el calendario
//    "Reservas Timesports" y se mantiene sincronizado solo; sin cuenta conectada simplemente se omite.
// Igual que Mercado Pago, degrada con elegancia: sin credenciales nada falla; el cliente
// sigue teniendo un enlace "Agregar a Google Calendar" que no requiere ninguna credencial.
const crypto = require('crypto');
const { db } = require('./db');
const { TZ, idValido } = require('./util');

const SCOPE_CLIENTE = 'https://www.googleapis.com/auth/calendar.events';
// Complejo: solo calendarios/eventos creados por la propia app (alcance mínimo) + email para mostrar la cuenta conectada.
const SCOPES_ADMIN = ['https://www.googleapis.com/auth/calendar.app.created', 'openid', 'email'];
const NOMBRE_CALENDARIO = 'Reservas Timesports';
const TZ_CALENDARIO = 'America/Argentina/Cordoba';
const NOMBRE_TIPO = { F5: 'Fútbol 5', F7: 'Fútbol 7', F9: 'Fútbol 9' };

/* ---------- Configuración (leída de las variables de entorno en cada uso) ---------- */
const base = () => (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const redirectUri = () => process.env.GOOGLE_REDIRECT_URI || `${base()}/api/google/callback`;
const redirectUriAdmin = () => process.env.GOOGLE_ADMIN_REDIRECT_URI || `${base()}/api/google/admin/callback`;
const nombreComplejo = () => process.env.COMPLEJO_NOMBRE || 'Timesports';

/** Dirección del complejo: la guardada por el administrador; si aún no se cargó, COMPLEJO_DIRECCION o 'Timesports'. */
async function direccion() {
  let guardada = '';
  try { const f = await db.prepare("SELECT valor FROM configuracion_complejo WHERE clave = 'direccion'").get(); guardada = f ? String(f.valor).trim() : ''; }
  catch (e) { console.error('[config]', e.message); }
  return guardada || process.env.COMPLEJO_DIRECCION || 'Timesports';
}
const complejo = async () => ({ nombre: nombreComplejo(), direccion: await direccion() });

const usuarioHabilitado = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

/* ---------- Dependencia googleapis (carga perezosa; inyectable en tests) ---------- */
let inyectado = null;
const _inyectar = (g) => { inyectado = g; };
const google = () => inyectado || require('googleapis').google;

const clienteOAuth = (redirect = redirectUri()) => new (google().auth.OAuth2)(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET, redirect);
const calendario = (auth) => google().calendar({ version: 'v3', auth });

/* ---------- Cifrado de refresh tokens (AES-256-GCM) ---------- */
const clave = () => crypto.createHash('sha256').update(process.env.GOOGLE_TOKEN_KEY || process.env.JWT_SECRET || 'dev-secret-cambiar').digest();
function cifrar(txt) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', clave(), iv);
  const data = Buffer.concat([c.update(txt, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}
function descifrar(txt) {
  const [iv, tag, data] = String(txt).split('.').map((x) => Buffer.from(x, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', clave(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}

/* ---------- Datos y eventos ---------- */
const SELECT = `SELECT r.id, r.id_usuario, r.fecha, r.estado, r.precio, r.monto_senia, r.pagado_total, r.motivo_cancelacion,
    r.google_event_id, r.google_event_id_complejo,
    COALESCE((SELECT SUM(p.monto) FROM pagos p WHERE p.id_reserva = r.id AND p.estado = 'aprobado'), 0) AS cobrado,
    c.codigo AS cancha, c.tipo, h.hora_inicio, h.hora_fin,
    u.nombre, u.apellido, u.email, u.telefono
  FROM reservas r JOIN canchas c ON c.id = r.id_cancha JOIN horarios h ON h.id = r.id_horario
  JOIN usuarios u ON u.id = r.id_usuario`;
const reserva = async (id) => (idValido(Number(id)) ? db.prepare(SELECT + ' WHERE r.id = ?').get(Number(id)) : undefined);

const inicio = (r) => `${r.fecha}T${r.hora_inicio}:00`;
const fin = (r) => `${r.fecha}T${r.hora_fin}:00`;
const deporte = (r) => NOMBRE_TIPO[r.tipo] || r.tipo;
const titulo = (r) => `${nombreComplejo()} · ${deporte(r)} - Cancha ${r.cancha}`;
const MOTIVOS = {
  cliente: 'Cancelada por el cliente',
  vencimiento: 'Cancelada por vencimiento de plazo de pago',
  pago_rechazado: 'Cancelada por pago de seña rechazado',
  error_pago: 'Cancelada: no se pudo iniciar el pago',
};
const REMINDERS = { useDefault: false, overrides: [{ method: 'popup', minutes: 120 }] };   // 2 h antes = límite para pagar el saldo

/** Estado financiero legible de una reserva (montos reales de la tabla pagos). */
function resumenPago(r) {
  const cobrado = Number(r.cobrado) || 0;
  if (r.estado === 'cancelada')
    return cobrado > 0 ? `Seña abonada/retenida: $${cobrado}` : 'Sin pago registrado: $0';
  if (r.estado === 'pendiente_pago') return `Estado de pago: Pendiente de seña\nSeña abonada: $0\nSaldo restante pendiente: $${r.precio}`;
  if (r.pagado_total) return `Estado de pago: Pago completo (100%)\nTotal abonado: $${r.precio} (Saldo pendiente: $0)`;
  return `Estado de pago: Seña abonada\nSeña abonada: $${cobrado}\nSaldo restante pendiente: $${r.precio - cobrado}`;
}

function eventoCliente(r, c) {
  return {
    summary: titulo(r),
    location: c.direccion || undefined,
    description: `Reserva #${r.id} en ${c.nombre}\nCancha ${r.cancha} (${deporte(r)})\n` +
      `Horario: ${r.hora_inicio} a ${r.hora_fin}\n${resumenPago(r)}`,
    start: { dateTime: inicio(r), timeZone: TZ },
    end: { dateTime: fin(r), timeZone: TZ },
    reminders: REMINDERS,
  };
}

// colorId de Google Calendar: 5 amarillo (pendiente), 9 azul (señado), 10 verde (pagado), 8 gris (cancelado)
function eventoAdmin(r, c) {
  const cliente = `${r.nombre} ${r.apellido}`;
  const cancelada = r.estado === 'cancelada';
  const cabecera = `Reserva #${r.id}\n${deporte(r)} - Cancha ${r.cancha}\nHorario: ${r.hora_inicio} a ${r.hora_fin}\n` +
    `Cliente: ${cliente}\nEmail: ${r.email}\nTel: ${r.telefono}\n`;
  return {
    summary: cancelada ? `[CANCELADA - CANCHA LIBERADA] ${deporte(r)} - Cancha ${r.cancha} (${cliente})` : `${titulo(r)} (${cliente})`,
    location: c.direccion || undefined,
    description: cancelada
      ? `${cabecera}Estado: CANCELADA (Horario disponible nuevamente)\nMotivo: ${MOTIVOS[r.motivo_cancelacion] || MOTIVOS.cliente}\n` +
        `Historial financiero: ${resumenPago(r)}\nPrecio total del turno: $${r.precio}`
      : `${cabecera}${resumenPago(r)}\nPrecio total del turno: $${r.precio}`,
    colorId: cancelada ? '8' : r.estado === 'pendiente_pago' ? '5' : r.pagado_total ? '10' : '9',
    start: { dateTime: inicio(r), timeZone: TZ },
    end: { dateTime: fin(r), timeZone: TZ },
  };
}

/** Enlace de respaldo (no requiere credenciales): abre Google Calendar con el evento precargado. */
async function enlaceCalendar(r) {
  const f = (fecha, hora) => `${fecha.replace(/-/g, '')}T${hora.replace(':', '')}00`;
  const c = await complejo();
  const q = new URLSearchParams({
    action: 'TEMPLATE', text: titulo(r),
    dates: `${f(r.fecha, r.hora_inicio)}/${f(r.fecha, r.hora_fin)}`, ctz: TZ,
    details: `Reserva #${r.id} · Cancha ${r.cancha} · ${r.hora_inicio} a ${r.hora_fin}`,
  });
  if (c.direccion) q.set('location', c.direccion);
  return 'https://calendar.google.com/calendar/render?' + q.toString();
}

const sinEvento = (e) => [404, 410].includes(Number(e && (e.code || (e.response && e.response.status))));

/* ---------- Cliente (OAuth 2.0) ---------- */
function urlAutorizacion(state) {
  return clienteOAuth().generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: [SCOPE_CLIENTE], state });
}

const tokenDe = async (uid) => {
  const t = await db.prepare('SELECT refresh_token FROM google_tokens WHERE id_usuario = ?').get(uid);
  return t ? descifrar(t.refresh_token) : null;
};
const vinculado = async (uid) => !!(await db.prepare('SELECT 1 FROM google_tokens WHERE id_usuario = ?').get(uid));
const desvincular = (uid) => db.prepare('DELETE FROM google_tokens WHERE id_usuario = ?').run(uid);

/** Canjea el código de OAuth y guarda el refresh token cifrado. */
async function vincular(uid, code) {
  const cli = clienteOAuth();
  const { tokens } = await cli.getToken(code);
  if (!tokens.refresh_token) throw new Error('Google no devolvió refresh_token');
  await db.prepare(`INSERT INTO google_tokens (id_usuario, refresh_token) VALUES (?,?)
              ON CONFLICT(id_usuario) DO UPDATE SET refresh_token = excluded.refresh_token`)
    .run(uid, cifrar(tokens.refresh_token));
}

async function calendarioUsuario(uid) {
  const rt = await tokenDe(uid);
  if (!rt) return null;
  const cli = clienteOAuth();
  cli.setCredentials({ refresh_token: rt });
  return calendario(cli);
}

/** Crea (o actualiza) el evento de la reserva en el Google Calendar del cliente. */
async function crearEventoCliente(idReserva) {
  const r = await reserva(idReserva);
  if (!r || r.estado !== 'confirmada') throw new Error('La reserva no está confirmada');
  const cal = await calendarioUsuario(r.id_usuario);
  if (!cal) throw new Error('El usuario no vinculó su cuenta de Google');
  const c = await complejo();
  if (r.google_event_id) {
    try {
      await cal.events.update({ calendarId: 'primary', eventId: r.google_event_id, requestBody: eventoCliente(r, c) });
      return r.google_event_id;
    } catch (e) { if (!sinEvento(e)) throw e; }   // el cliente lo borró a mano: se vuelve a crear
  }
  const { data } = await cal.events.insert({ calendarId: 'primary', requestBody: eventoCliente(r, c) });
  await db.prepare('UPDATE reservas SET google_event_id = ? WHERE id = ?').run(data.id, idReserva);
  return data.id;
}

/* ---------- Cuenta de Google del complejo (se conecta desde el panel de administración) ---------- */
// Se guarda en configuracion_complejo (clave/valor): gcal_refresh_token, gcal_access_token (ambos cifrados),
// gcal_expiry_date, gcal_email y google_calendar_id.
const CFG = ['gcal_refresh_token', 'gcal_access_token', 'gcal_expiry_date', 'gcal_email', 'google_calendar_id'];
const cfgGet = async (k) => { const f = await db.prepare('SELECT valor FROM configuracion_complejo WHERE clave = ?').get(k); return f ? String(f.valor) : ''; };
const cfgSet = (k, v) => db.prepare(`INSERT INTO configuracion_complejo (clave, valor) VALUES (?, ?)
                                     ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor`).run(k, String(v));

async function estadoAdmin() {
  const [email, cal, rt] = await Promise.all([cfgGet('gcal_email'), cfgGet('google_calendar_id'), cfgGet('gcal_refresh_token')]);
  return { habilitado: usuarioHabilitado(), conectado: !!(rt && cal), email: email || null, calendario: cal ? NOMBRE_CALENDARIO : null };
}

function urlAutorizacionAdmin(state) {
  return clienteOAuth(redirectUriAdmin()).generateAuthUrl({ access_type: 'offline', prompt: 'select_account consent', scope: SCOPES_ADMIN, state });
}

/** Cliente autorizado con la cuenta del complejo (renueva el access token solo y lo guarda). null si no hay cuenta conectada. */
async function calendarioComplejo() {
  const [rt, cal] = await Promise.all([cfgGet('gcal_refresh_token'), cfgGet('google_calendar_id')]);
  if (!rt || !cal || !usuarioHabilitado()) return null;
  const cli = clienteOAuth(redirectUriAdmin());
  const at = await cfgGet('gcal_access_token'), exp = Number(await cfgGet('gcal_expiry_date')) || 0;
  cli.setCredentials({ refresh_token: descifrar(rt), ...(at ? { access_token: descifrar(at), expiry_date: exp } : {}) });
  if (typeof cli.on === 'function') cli.on('tokens', (t) => {
    if (t.access_token) cfgSet('gcal_access_token', cifrar(t.access_token)).catch(() => {});
    if (t.expiry_date) cfgSet('gcal_expiry_date', t.expiry_date).catch(() => {});
    if (t.refresh_token) cfgSet('gcal_refresh_token', cifrar(t.refresh_token)).catch(() => {});
  });
  return { api: calendario(cli), calendarId: cal };
}

const emailDeIdToken = (idToken) => {
  try { return JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8')).email || ''; } catch { return ''; }
};

/** Quita la cuenta conectada y los ids de eventos del complejo (para volcar todo a otra cuenta sin conflictos). */
async function desconectarAdmin() {
  for (const k of CFG) await db.prepare('DELETE FROM configuracion_complejo WHERE clave = ?').run(k);
  await db.prepare('UPDATE reservas SET google_event_id_complejo = NULL').run();
}

/** Canjea el código OAuth, crea el calendario "Reservas Timesports" y vuelca TODO el historial en segundo plano. */
async function vincularAdmin(code) {
  const cli = clienteOAuth(redirectUriAdmin());
  const { tokens } = await cli.getToken(code);
  if (!tokens.refresh_token) throw new Error('Google no devolvió refresh_token');
  cli.setCredentials(tokens);
  const { data } = await calendario(cli).calendars.insert({ requestBody: { summary: NOMBRE_CALENDARIO, timeZone: TZ_CALENDARIO } });
  await desconectarAdmin();   // cuenta nueva (o la misma): los eventos viejos no existen en este calendario
  await cfgSet('gcal_refresh_token', cifrar(tokens.refresh_token));
  if (tokens.access_token) await cfgSet('gcal_access_token', cifrar(tokens.access_token));
  if (tokens.expiry_date) await cfgSet('gcal_expiry_date', tokens.expiry_date);
  await cfgSet('gcal_email', emailDeIdToken(tokens.id_token));
  await cfgSet('google_calendar_id', data.id);
  sincronizarPeriodo().then((r) => console.log('[gcal] historial volcado al calendario del complejo:', JSON.stringify(r)))
    .catch((e) => console.error('[gcal] volcado de historial:', e.message));
  return estadoAdmin();
}

/* ---------- Sincronización automática ---------- */
// Un único punto de entrada, guiado por el estado actual de la reserva (idempotente):
//  - Calendario del complejo: crea el evento si no existe y lo actualiza (patch) en cada cambio. Una reserva
//    cancelada NO se borra: queda como "[CANCELADA - CANCHA LIBERADA]" con el historial de lo abonado.
//  - Calendario del cliente (OAuth, solo si lo vinculó): se actualiza al pagar y se elimina al cancelar.
// Las operaciones de una misma reserva se encolan para que nunca se pisen entre sí.
const colas = new Map();
function enCola(id, fn) {
  const previa = colas.get(id) || Promise.resolve();
  const p = previa.then(fn, fn);
  const cola = p.catch(() => {});
  colas.set(id, cola);
  cola.then(() => { if (colas.get(id) === cola) colas.delete(id); });
  return p;
}

async function sincronizarComplejo(r) {
  const cx = await calendarioComplejo();
  if (!cx) return null;   // sin cuenta conectada: se omite sin error
  const body = eventoAdmin(r, await complejo());
  if (r.google_event_id_complejo) {
    try { await cx.api.events.patch({ calendarId: cx.calendarId, eventId: r.google_event_id_complejo, requestBody: body }); return r.google_event_id_complejo; }
    catch (e) { if (!sinEvento(e)) throw e; }   // lo borraron a mano: se vuelve a crear
  }
  const { data } = await cx.api.events.insert({ calendarId: cx.calendarId, requestBody: body });
  await db.prepare('UPDATE reservas SET google_event_id_complejo = ? WHERE id = ?').run(data.id, r.id);
  return data.id;
}

async function sincronizarCliente(r) {
  if (!r.google_event_id) return;
  const cal = await calendarioUsuario(r.id_usuario);
  if (r.estado === 'cancelada') {
    try { if (cal) await cal.events.delete({ calendarId: 'primary', eventId: r.google_event_id }); }
    catch (e) { if (!sinEvento(e)) throw e; }
    await db.prepare('UPDATE reservas SET google_event_id = NULL WHERE id = ?').run(r.id);
  } else if (cal) {
    try { await cal.events.patch({ calendarId: 'primary', eventId: r.google_event_id, requestBody: eventoCliente(r, await complejo()) }); }
    catch (e) { if (!sinEvento(e)) throw e; }
  }
}

/** Como `sincronizar` pero propaga los errores (lo usa el volcado de historial para contarlos). */
const sincronizarEstricto = (idReserva) => enCola(Number(idReserva), async () => {
  const r = await reserva(Number(idReserva));
  if (!r) return;
  let fallo = null;
  await sincronizarComplejo(r).catch((e) => { fallo = e; console.error('[gcal] calendario del complejo:', e.message); });
  await sincronizarCliente(r).catch((e) => console.error('[gcal] calendario del cliente:', e.message));
  if (fallo) throw fallo;
});

/** Refleja el estado actual de la reserva en ambos calendarios. Nunca lanza. */
const sincronizar = (idReserva) => sincronizarEstricto(idReserva).catch(() => {});

/**
 * Vuelca al calendario del complejo todas las reservas (pasadas, futuras y canceladas) de un período.
 * Sin fechas = historial completo. Idempotente: las que ya tienen evento se actualizan.
 */
async function sincronizarPeriodo(desde, hasta) {
  if (!(await calendarioComplejo())) return { total: 0, sincronizadas: 0, errores: 0, conectado: false };
  const ids = await db.prepare('SELECT id FROM reservas WHERE fecha >= ? AND fecha <= ? ORDER BY fecha, id')
    .all(desde || '0000-01-01', hasta || '9999-12-31');
  let ok = 0, errores = 0;
  for (const { id } of ids) { try { await sincronizarEstricto(id); ok++; } catch { errores++; } }
  return { total: ids.length, sincronizadas: ok, errores, conectado: true };
}

/** Respaldo ante caídas de Google: sube al calendario del complejo las reservas vigentes que aún no figuran. */
async function reconciliar() {
  if (!(await calendarioComplejo())) return 0;
  const ids = await db.prepare(`SELECT id FROM reservas WHERE estado IN ('pendiente_pago','confirmada')
                                AND google_event_id_complejo IS NULL AND fecha >= ? ORDER BY id LIMIT 50`).all(new Date().toISOString().slice(0, 10));
  for (const { id } of ids) await sincronizar(id);
  return ids.length;
}

module.exports = {
  usuarioHabilitado, enlaceCalendar, direccion, urlAutorizacion, vincular, vinculado, desvincular,
  crearEventoCliente, sincronizar, sincronizarPeriodo, reconciliar,
  estadoAdmin, urlAutorizacionAdmin, vincularAdmin, desconectarAdmin,
  cifrar, descifrar, redirectUri, redirectUriAdmin, _inyectar,
};
