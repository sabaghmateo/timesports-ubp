// Integración con Google Calendar (googleapis).
//  - Cliente: OAuth 2.0 (el evento se crea en SU calendario, con recordatorios).
//  - Administrador: Service Account que escribe en el calendario del complejo.
// Igual que Mercado Pago, degrada con elegancia: sin credenciales nada falla; el cliente
// sigue teniendo un enlace "Agregar a Google Calendar" que no requiere ninguna credencial.
const crypto = require('crypto');
const { db } = require('./db');
const { TZ, idValido } = require('./util');

const SCOPE_CLIENTE = 'https://www.googleapis.com/auth/calendar.events';
const SCOPE_ADMIN = 'https://www.googleapis.com/auth/calendar';
const NOMBRE_TIPO = { F5: 'Fútbol 5', F7: 'Fútbol 7', F9: 'Fútbol 9' };

/* ---------- Configuración (leída de las variables de entorno en cada uso) ---------- */
const base = () => (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const redirectUri = () => process.env.GOOGLE_REDIRECT_URI || `${base()}/api/google/callback`;
const nombreComplejo = () => process.env.COMPLEJO_NOMBRE || 'Timesports';

/** Dirección del complejo: la guardada por el administrador; si aún no se cargó, COMPLEJO_DIRECCION o 'Timesports'. */
async function direccion() {
  let guardada = '';
  try { const f = await db.prepare("SELECT valor FROM configuracion_complejo WHERE clave = 'direccion'").get(); guardada = f ? String(f.valor).trim() : ''; }
  catch (e) { console.error('[config]', e.message); }
  return guardada || process.env.COMPLEJO_DIRECCION || 'Timesports';
}
const complejo = async () => ({ nombre: nombreComplejo(), direccion: await direccion() });

/** Credenciales de la Service Account: JSON completo o (email + clave privada). */
function cuentaServicio() {
  const json = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (json) {
    try {
      const o = JSON.parse(json);
      if (o.client_email && o.private_key) return { email: o.client_email, key: String(o.private_key).replace(/\\n/g, '\n') };
    } catch { console.error('[gcal] GOOGLE_SERVICE_ACCOUNT_JSON no es un JSON válido'); }
    return null;
  }
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL, key = process.env.GOOGLE_PRIVATE_KEY;
  return email && key ? { email, key: key.replace(/\\n/g, '\n') } : null;
}

const usuarioHabilitado = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
const adminHabilitado = () => !!(process.env.GOOGLE_CALENDAR_ID && cuentaServicio());

/* ---------- Dependencia googleapis (carga perezosa; inyectable en tests) ---------- */
let inyectado = null;
const _inyectar = (g) => { inyectado = g; };
const google = () => inyectado || require('googleapis').google;

const clienteOAuth = () => new (google().auth.OAuth2)(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET, redirectUri());
const calendario = (auth) => google().calendar({ version: 'v3', auth });
function authAdmin() {
  const c = cuentaServicio();
  return new (google().auth.JWT)({ email: c.email, key: c.key, scopes: [SCOPE_ADMIN] });
}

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
const SELECT = `SELECT r.id, r.id_usuario, r.fecha, r.estado, r.precio, r.monto_senia, r.pagado_total,
    r.google_event_id, r.google_event_admin_id,
    c.codigo AS cancha, c.tipo, h.hora_inicio, h.hora_fin,
    u.nombre, u.apellido, u.email, u.telefono
  FROM reservas r JOIN canchas c ON c.id = r.id_cancha JOIN horarios h ON h.id = r.id_horario
  JOIN usuarios u ON u.id = r.id_usuario`;
const reserva = async (id) => (idValido(Number(id)) ? db.prepare(SELECT + ' WHERE r.id = ?').get(Number(id)) : undefined);

const inicio = (r) => `${r.fecha}T${r.hora_inicio}:00`;
const fin = (r) => `${r.fecha}T${r.hora_fin}:00`;
const titulo = (r) => `${nombreComplejo()} · ${NOMBRE_TIPO[r.tipo] || r.tipo} - Cancha ${r.cancha}`;

function eventoCliente(r, c) {
  return {
    summary: titulo(r),
    location: c.direccion || undefined,
    description: `Reserva #${r.id} en ${c.nombre}\nCancha ${r.cancha} (${NOMBRE_TIPO[r.tipo] || r.tipo})\n` +
      `Horario: ${r.hora_inicio} a ${r.hora_fin}\nSeña abonada: $${r.monto_senia}\nSaldo restante: $${r.precio - r.monto_senia}`,
    start: { dateTime: inicio(r), timeZone: TZ },
    end: { dateTime: fin(r), timeZone: TZ },
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 60 }, { method: 'popup', minutes: 1440 }] },
  };
}

function eventoAdmin(r, c) {
  return {
    summary: `${r.cancha} · ${r.apellido} ${r.nombre}`,
    location: c.direccion || undefined,
    description: `Reserva #${r.id}\n${NOMBRE_TIPO[r.tipo] || r.tipo} - Cancha ${r.cancha}\n` +
      `Cliente: ${r.nombre} ${r.apellido}\nTel: ${r.telefono}\nEmail: ${r.email}\n` +
      `Total $${r.precio} · ${r.pagado_total ? 'Pagada al 100%' : `Señada ($${r.monto_senia})`}`,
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

/* ---------- Administrador (Service Account) ---------- */
const enCurso = new Set();

async function sincronizarAdmin(idReserva) {
  if (!adminHabilitado()) return null;
  const r = await reserva(idReserva);
  if (!r || r.estado !== 'confirmada' || r.google_event_admin_id || enCurso.has(idReserva)) return r && r.google_event_admin_id;
  enCurso.add(idReserva);
  try {
    const { data } = await calendario(authAdmin()).events.insert({ calendarId: process.env.GOOGLE_CALENDAR_ID, requestBody: eventoAdmin(r, await complejo()) });
    await db.prepare('UPDATE reservas SET google_event_admin_id = ? WHERE id = ?').run(data.id, idReserva);
    return data.id;
  } finally { enCurso.delete(idReserva); }
}

/** Sube al calendario del complejo las reservas confirmadas del día que aún no están. */
async function sincronizarDia(fecha) {
  const ids = await db.prepare(`SELECT id FROM reservas WHERE fecha = ? AND estado = 'confirmada' AND google_event_admin_id IS NULL`).all(fecha);
  let ok = 0, errores = 0;
  for (const { id } of ids) {
    try { if (await sincronizarAdmin(id)) ok++; } catch (e) { errores++; console.error('[gcal] sync día:', e.message); }
  }
  return { pendientes: ids.length, sincronizadas: ok, errores };
}

/* ---------- Eliminación al cancelar ---------- */
async function eliminarEventos(idReserva) {
  const r = await reserva(idReserva);
  if (!r) return;
  if (r.google_event_id) {
    try {
      const cal = await calendarioUsuario(r.id_usuario);
      if (cal) await cal.events.delete({ calendarId: 'primary', eventId: r.google_event_id });
    } catch (e) { if (!sinEvento(e)) console.error('[gcal] borrar evento del cliente:', e.message); }
    await db.prepare('UPDATE reservas SET google_event_id = NULL WHERE id = ?').run(idReserva);
  }
  if (r.google_event_admin_id) {
    try {
      if (adminHabilitado())
        await calendario(authAdmin()).events.delete({ calendarId: process.env.GOOGLE_CALENDAR_ID, eventId: r.google_event_admin_id });
    } catch (e) { if (!sinEvento(e)) console.error('[gcal] borrar evento del admin:', e.message); }
    await db.prepare('UPDATE reservas SET google_event_admin_id = NULL WHERE id = ?').run(idReserva);
  }
}

/* ---------- Ganchos usados por reservas.js (nunca lanzan ni bloquean) ---------- */
const alConfirmar = (id) => (adminHabilitado() ? sincronizarAdmin(id).catch((e) => console.error('[gcal]', e.message)) : Promise.resolve());
const alCancelar = (id) => eliminarEventos(id).catch((e) => console.error('[gcal]', e.message));

module.exports = {
  usuarioHabilitado, adminHabilitado, enlaceCalendar, direccion, urlAutorizacion, vincular, vinculado, desvincular,
  crearEventoCliente, sincronizarAdmin, sincronizarDia, eliminarEventos, alConfirmar, alCancelar,
  cifrar, descifrar, redirectUri, _inyectar,
};
