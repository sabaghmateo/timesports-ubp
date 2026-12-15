const test = require('node:test');
const assert = require('node:assert');
const { iniciar } = require('./_helpers');

let t, gcal, db;
const esperar = (ms = 60) => new Promise((r) => setTimeout(r, ms));

// googleapis simulado: registra cada llamada a Calendar y reparte ids de evento.
const llamadas = [];
let seq = 0;
const falso = {
  auth: {
    OAuth2: class {
      generateAuthUrl(o) { return 'https://accounts.google.com/o/oauth2/v2/auth?state=' + encodeURIComponent(o.state) + '&scope=' + encodeURIComponent(o.scope.join(' ')); }
      async getToken(code) {
        if (code === 'sin-refresh') return { tokens: {} };
        const email = code.startsWith('adm:') ? code.slice(4) : 'cliente@gmail.com';
        return { tokens: { refresh_token: 'rt-secreto-' + code, access_token: 'at-' + code, expiry_date: Date.now() + 3600e3,
          id_token: 'h.' + Buffer.from(JSON.stringify({ email })).toString('base64url') + '.s' } };
      }
      on() {}
      setCredentials(c) { this.cred = c; }
    },
  },
  calendar: ({ auth }) => ({
    calendars: { insert: async (p) => { const id = 'cal' + ++seq + '@group.calendar.google.com'; llamadas.push(['calendars.insert', null, id, p.requestBody, auth]); return { data: { id } }; } },
    events: {
      insert: async (p) => { const id = 'ev' + ++seq; llamadas.push(['insert', p.calendarId, id, p.requestBody, auth]); return { data: { id } }; },
      update: async (p) => { llamadas.push(['update', p.calendarId, p.eventId, p.requestBody, auth]); return { data: { id: p.eventId } }; },
      patch: async (p) => { llamadas.push(['patch', p.calendarId, p.eventId, p.requestBody, auth]); return { data: { id: p.eventId } }; },
      delete: async (p) => { llamadas.push(['delete', p.calendarId, p.eventId, null, auth]); return {}; },
    },
  }),
};
const evento = (id) => db.prepare('SELECT google_event_id AS u, google_event_id_complejo AS a FROM reservas WHERE id = ?').get(id);
test.before(async () => {
  t = await iniciar({ BASE_URL: 'https://timesports-ubp.site', COMPLEJO_DIRECCION: 'Av. Siempre Viva 742, Córdoba' });
  gcal = require('../src/gcal'); db = require('../src/db').db;
  gcal._inyectar(falso);
});
test.after(() => t.cerrar());

const conGoogle = (on) => Object.assign(process.env, on
  ? { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec' }
  : { GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' });
const cfg = async (k) => ((await db.prepare('SELECT valor FROM configuracion_complejo WHERE clave = ?').get(k)) || {}).valor;
/** El admin conecta su cuenta de Gmail desde el panel (flujo OAuth completo). Devuelve el id del calendario creado. */
async function conectar(email) {
  const adm = await t.admin();
  const con = await t.call('GET', '/api/google/admin/conectar', null, adm);
  const cb = await t.call('GET', `/api/google/admin/callback?code=${encodeURIComponent('adm:' + email)}&state=${new URL(con.location).searchParams.get('state')}`, null, adm);
  assert.match(cb.location, /gcal=ok/);
  return cfg('google_calendar_id');
}
let CAL = null;

test('sin credenciales: degradación elegante con enlace de respaldo y sin llamadas a Google', async () => {
  conGoogle(false);
  const r = await t.reservar(1, t.dias(3));
  assert.equal(r.status, 201);
  assert.match(r.body.reserva.calendar_link, /^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE/);
  assert.equal(new URL(r.body.reserva.calendar_link).searchParams.get('location'), 'Av. Siempre Viva 742, Córdoba');
  const ck = await t.sesion(1);
  const c = await t.call('POST', `/api/reservas/${r.body.reserva.id}/calendario`, null, ck);
  assert.equal(c.body.modo, 'enlace');
  assert.equal((await t.call('GET', '/api/google/estado', null, ck)).body.habilitado, false);
  assert.match((await t.call('GET', '/api/google/conectar', null, ck)).location, /gcal=sin_config/);
  // Sin cuenta del complejo conectada todo opera igual y no se llama a Google
  const adm = await t.admin();
  assert.deepEqual((await t.call('GET', '/api/admin/google', null, adm)).body, { habilitado: false, conectado: false, email: null, calendario: null });
  assert.equal((await t.call('POST', '/api/admin/google/sincronizar', {}, adm)).status, 409);
  assert.match((await t.call('GET', '/api/google/admin/conectar', null, adm)).location, /gcal=sin_config/);
  await esperar();
  assert.equal(llamadas.length, 0);
});

test('el enlace de respaldo solo aparece en reservas confirmadas y es solo del dueño', async () => {
  const f = t.dias(3);
  const r = await t.reservar(2, f);
  assert.equal((await t.call('POST', `/api/reservas/${r.body.reserva.id}/calendario`, null, await t.sesion(3))).status, 404);
  await t.call('POST', `/api/reservas/${r.body.reserva.id}/cancelar`, null, await t.sesion(2));
  assert.equal((await t.call('POST', `/api/reservas/${r.body.reserva.id}/calendario`, null, await t.sesion(2))).status, 409);
  const mias = (await t.call('GET', '/api/reservas/mias', null, await t.sesion(2))).body.reservas;
  assert.equal(mias[0].calendar_link, null);
});

test('admin: conectar la cuenta del complejo por OAuth crea el calendario "Reservas Timesports" y guarda los tokens cifrados', async () => {
  conGoogle(true); llamadas.length = 0;
  const adm = await t.admin(), ck = await t.sesion(30);
  // Sin cuenta conectada el sistema sigue operando (se omite solo el calendario del complejo)
  const sin = await t.reservar(30, t.dias(4), 'F5', 1);
  assert.equal(sin.status, 201);
  await esperar();
  assert.equal(llamadas.length, 0);
  assert.deepEqual((await t.call('GET', '/api/admin/google', null, adm)).body, { habilitado: true, conectado: false, email: null, calendario: null });

  // Solo el administrador, con estado firmado propio
  assert.match((await t.call('GET', '/api/google/admin/conectar', null, ck)).location, /login\.html/);
  assert.equal((await t.call('GET', '/api/admin/google', null, ck)).status, 403);
  const con = await t.call('GET', '/api/google/admin/conectar', null, adm);
  const u = new URL(con.location);
  assert.equal(u.host, 'accounts.google.com');
  assert.match(u.searchParams.get('scope'), /calendar\.app\.created/);
  const state = u.searchParams.get('state');
  assert.match((await t.call('GET', `/api/google/admin/callback?code=adm:x@gmail.com&state=${state}`, null, ck)).location, /login\.html/);
  assert.match((await t.call('GET', '/api/google/admin/callback?code=x&state=basura', null, adm)).location, /gcal=error/);
  assert.match((await t.call('GET', `/api/google/admin/callback?error=access_denied&state=${state}`, null, adm)).location, /gcal=cancelado/);
  assert.match((await t.call('GET', `/api/google/admin/callback?code=sin-refresh&state=${state}`, null, adm)).location, /gcal=error/);
  assert.equal((await t.call('GET', '/api/admin/google', null, adm)).body.conectado, false);

  CAL = await conectar('admin1@gmail.com');
  const cal = llamadas.find((l) => l[0] === 'calendars.insert');
  assert.equal(cal[3].summary, 'Reservas Timesports');
  assert.equal(cal[3].timeZone, 'America/Argentina/Cordoba');
  assert.equal(CAL, cal[2]);
  assert.deepEqual((await t.call('GET', '/api/admin/google', null, adm)).body,
    { habilitado: true, conectado: true, email: 'admin1@gmail.com', calendario: 'Reservas Timesports' });
  assert.equal(await cfg('gcal_email'), 'admin1@gmail.com');
  assert.ok(Number(await cfg('gcal_expiry_date')) > Date.now());
  for (const k of ['gcal_refresh_token', 'gcal_access_token']) {
    assert.ok(!(await cfg(k)).includes('rt-secreto') && !(await cfg(k)).includes('at-adm'), `${k} cifrado`);
  }
  assert.equal(gcal.descifrar(await cfg('gcal_refresh_token')), 'rt-secreto-adm:admin1@gmail.com');

  // Al vincular se vuelca en segundo plano la reserva que ya existía
  await esperar(300);
  assert.ok((await evento(sin.body.reserva.id)).a);
  assert.ok(llamadas.some((l) => l[0] === 'insert' && l[1] === CAL));
});


test('complejo: la reserva crea el evento con datos financieros y el pago del saldo lo actualiza (patch)', async () => {
  conGoogle(true); llamadas.length = 0;
  const r = await t.reservar(4, t.dias(5), 'F7', 4);
  const id = r.body.reserva.id, ck = await t.sesion(4);
  await esperar();
  const ins = llamadas.find((l) => l[0] === 'insert' && l[1] === CAL);
  assert.ok(ins, 'se creó el evento al reservar');
  assert.match(ins[3].summary, /^Timesports · Fútbol 7 - Cancha 7[ABC] \(Ana Gomez4\)$/);
  assert.equal(ins[3].start.timeZone, 'America/Argentina/Buenos_Aires');
  assert.equal(ins[4].cred.refresh_token, 'rt-secreto-adm:admin1@gmail.com');   // OAuth de la cuenta del complejo (sin Service Account)
  for (const txt of [`Reserva #${id}`, 'Cancha 7', 'Cliente: Ana Gomez4', 'g4@x.com', '3511234567', 'Seña abonada', 'Seña abonada: $7000', 'Saldo restante pendiente: $28000'])
    assert.ok(ins[3].description.includes(txt), `la descripción incluye "${txt}"`);
  assert.equal((await evento(id)).a, ins[2]);

  llamadas.length = 0;
  assert.equal((await t.call('POST', `/api/reservas/${id}/pagar-saldo`, null, ck)).status, 200);
  await esperar();
  const pat = llamadas.find((l) => l[0] === 'patch' && l[1] === CAL && l[2] === ins[2]);
  assert.ok(pat, 'el mismo evento se actualiza con patch');
  assert.ok(pat[3].description.includes('Pago completo (100%)'));
  assert.ok(pat[3].description.includes('Total abonado: $35000 (Saldo pendiente: $0)'));
  assert.equal(llamadas.filter((l) => l[0] === 'insert').length, 0, 'no se duplica');
});

test('complejo: al cancelar el evento NO se borra; queda como CANCELADA con la seña retenida', async () => {
  conGoogle(true); llamadas.length = 0;
  const r = await t.reservar(20, t.dias(5), 'F5', 9);
  const id = r.body.reserva.id;
  await esperar();
  const evId = (await evento(id)).a;
  assert.ok(evId);
  llamadas.length = 0;
  await t.call('POST', `/api/reservas/${id}/cancelar`, null, await t.sesion(20));
  await esperar();
  assert.ok(!llamadas.some((l) => l[0] === 'delete' && l[1] === CAL), 'no se elimina del calendario del complejo');
  const pat = llamadas.find((l) => l[0] === 'patch' && l[1] === CAL && l[2] === evId);
  assert.ok(pat);
  assert.match(pat[3].summary, /^\[CANCELADA - CANCHA LIBERADA\] Fútbol 5 - Cancha 5[ABC] \(Ana Gomez20\)$/);
  assert.equal(pat[3].colorId, '8');
  for (const txt of ['CANCELADA (Horario disponible nuevamente)', 'Cancelada por el cliente', 'Seña abonada/retenida: $5000'])
    assert.ok(pat[3].description.includes(txt), `incluye "${txt}"`);
  assert.equal((await evento(id)).a, evId, 'se conserva la referencia al evento');
});

test('complejo: reserva sin pago que vence queda registrada como cancelada por vencimiento ($0)', async () => {
  conGoogle(true); llamadas.length = 0;
  const { liberarVencidas } = require('../src/reservas');
  // Reserva pendiente de pago (como con Mercado Pago): se inserta sin pago y con plazo ya vencido.
  const f = t.dias(7);
  const u = (await db.prepare("SELECT id FROM usuarios WHERE email = 'g4@x.com'").get()).id;
  const cancha = await db.prepare("SELECT id FROM canchas WHERE codigo = '5C'").get();
  const row = await db.prepare(`INSERT INTO reservas (id_usuario, id_cancha, id_horario, fecha, precio, monto_senia, pagado_total, estado, expira_en)
    VALUES (?,?,?,?,25000,5000,0,'pendiente_pago',?) RETURNING id`).get(u, cancha.id, 5, f, Date.now() + 600000);
  await gcal.sincronizar(row.id);
  const ins = llamadas.find((l) => l[0] === 'insert' && l[1] === CAL);
  assert.ok(ins[3].description.includes('Pendiente de seña'));
  await db.prepare('UPDATE reservas SET expira_en = ? WHERE id = ?').run(Date.now() - 1000, row.id);
  llamadas.length = 0;
  await liberarVencidas();
  await esperar();
  const pat = llamadas.find((l) => l[0] === 'patch' && l[1] === CAL);
  assert.match(pat[3].summary, /^\[CANCELADA - CANCHA LIBERADA\]/);
  assert.ok(pat[3].description.includes('Cancelada por vencimiento de plazo de pago'));
  assert.ok(pat[3].description.includes('Sin pago registrado: $0'));
  assert.ok(!llamadas.some((l) => l[0] === 'delete'));
});

test('complejo: reconciliar sube las reservas vigentes que faltaban por una caída de Google (idempotente)', async () => {
  conGoogle(true);
  const roto = { ...falso, calendar: (o) => { const c = falso.calendar(o); return { ...c, events: { ...c.events, insert: async () => { throw new Error('caído'); } } }; } };
  gcal._inyectar(roto);
  const log = console.error; console.error = () => {};
  const f = t.dias(8);
  let a, b;
  try { a = await t.reservar(5, f); b = await t.reservar(6, f); await esperar(); } finally { console.error = log; gcal._inyectar(falso); }
  assert.equal((await evento(a.body.reserva.id)).a, null);
  llamadas.length = 0;
  assert.ok(await gcal.reconciliar() >= 2);
  assert.ok((await evento(a.body.reserva.id)).a && (await evento(b.body.reserva.id)).a);
  llamadas.length = 0;
  assert.equal(await gcal.reconciliar(), 0);   // idempotente
  assert.equal(llamadas.filter((l) => l[0] === 'insert').length, 0);
});

const insertarReserva = async ({ fecha, hora, cancha, estado, pagos = [], pagadoTotal = 0, motivo = null, usuario }) => {
  const c = await db.prepare('SELECT id FROM canchas WHERE codigo = ?').get(cancha);
  const u = (await db.prepare('SELECT id FROM usuarios WHERE email = ?').get(usuario)).id;
  const r = await db.prepare(`INSERT INTO reservas (id_usuario, id_cancha, id_horario, fecha, precio, monto_senia, pagado_total, estado, motivo_cancelacion)
    VALUES (?,?,?,?,25000,5000,?,?,?) RETURNING id`).get(u, c.id, hora, fecha, pagadoTotal, estado, motivo);
  for (const [concepto, monto] of pagos) await db.prepare(`INSERT INTO pagos (id_reserva, concepto, monto, estado, proveedor) VALUES (?,?,?,'aprobado','simulado')`).run(r.id, concepto, monto);
  return r.id;
};

test('historial completo: al conectar o cambiar de cuenta se transfieren reservas pasadas, futuras y canceladas', async () => {
  conGoogle(true);
  const adm = await t.admin();
  const ids = {
    pasadaPaga: await insertarReserva({ fecha: '2020-01-15', hora: 2, cancha: '5A', estado: 'confirmada', pagadoTotal: 1, pagos: [['senia', 5000], ['saldo', 20000]], usuario: 'g4@x.com' }),
    futuraSenia: await insertarReserva({ fecha: '2031-06-10', hora: 3, cancha: '5A', estado: 'confirmada', pagos: [['senia', 5000]], usuario: 'g4@x.com' }),
    cancelConSenia: await insertarReserva({ fecha: '2020-01-16', hora: 4, cancha: '5A', estado: 'cancelada', motivo: 'cliente', pagos: [['senia', 5000]], usuario: 'g4@x.com' }),
    cancelVencida: await insertarReserva({ fecha: '2020-01-17', hora: 5, cancha: '5A', estado: 'cancelada', motivo: 'vencimiento', usuario: 'g4@x.com' }),
  };
  const todos = (await db.prepare('SELECT id FROM reservas').all()).map((r) => r.id);

  // Desconectar limpia cuenta, calendario y los ids de eventos
  const d = await t.call('POST', '/api/admin/google/desconectar', null, adm);
  assert.equal(d.body.conectado, false);
  assert.equal(await cfg('google_calendar_id'), undefined);
  assert.equal(await cfg('gcal_refresh_token'), undefined);
  assert.equal((await db.prepare('SELECT COUNT(*)::int AS n FROM reservas WHERE google_event_id_complejo IS NOT NULL').get()).n, 0);

  // Conectar OTRO Gmail: calendario nuevo y TODO el historial va al nuevo calendario
  llamadas.length = 0;
  const CAL2 = await conectar('admin2@gmail.com');
  assert.notEqual(CAL2, CAL);
  await esperar(1500);
  const ins = llamadas.filter((l) => l[0] === 'insert' && l[1] === CAL2);
  assert.equal(ins.length, todos.length, 'una entrada por cada reserva de la base');
  for (const id of todos) assert.ok((await evento(id)).a, `reserva ${id} con evento en el nuevo calendario`);
  assert.ok(!llamadas.some((l) => l[1] === CAL), 'no se toca el calendario de la cuenta anterior');
  CAL = CAL2;

  const de = (id) => ins.find((l) => l[3].description.startsWith(`Reserva #${id}\n`))[3];
  assert.equal(de(ids.pasadaPaga).colorId, '10');
  assert.ok(de(ids.pasadaPaga).description.includes('Pago completo (100%)'));
  assert.equal(de(ids.futuraSenia).colorId, '9');
  assert.ok(de(ids.futuraSenia).description.includes('Saldo restante pendiente: $20000'));
  const c1 = de(ids.cancelConSenia);
  assert.match(c1.summary, /^\[CANCELADA - CANCHA LIBERADA\] Fútbol 5 - Cancha 5A \(Ana Gomez4\)$/);
  assert.equal(c1.colorId, '8');
  for (const txt of ['CANCELADA (Horario disponible nuevamente)', 'Cancelada por el cliente', 'Seña abonada/retenida: $5000']) assert.ok(c1.description.includes(txt), txt);
  const c2 = de(ids.cancelVencida);
  assert.ok(c2.description.includes('Cancelada por vencimiento de plazo de pago') && c2.description.includes('Sin pago registrado: $0'));
});

test('sincronizar período: rango elegido por el admin, vacío = todo, y validaciones', async () => {
  conGoogle(true);
  const adm = await t.admin();
  const a = await insertarReserva({ fecha: '2032-03-01', hora: 6, cancha: '5B', estado: 'confirmada', pagos: [['senia', 5000]], usuario: 'g4@x.com' });
  const b = await insertarReserva({ fecha: '2032-03-02', hora: 6, cancha: '5B', estado: 'confirmada', pagos: [['senia', 5000]], usuario: 'g4@x.com' });
  const c = await insertarReserva({ fecha: '2032-03-09', hora: 6, cancha: '5B', estado: 'cancelada', motivo: 'cliente', pagos: [['senia', 5000]], usuario: 'g4@x.com' });

  assert.equal((await t.call('POST', '/api/admin/google/sincronizar', {})).status, 401);
  assert.equal((await t.call('POST', '/api/admin/google/sincronizar', {}, await t.sesion(30))).status, 403);
  assert.equal((await t.call('POST', '/api/admin/google/sincronizar', { desde: 'x' }, adm)).status, 400);
  assert.equal((await t.call('POST', '/api/admin/google/sincronizar', { desde: '2032-03-05', hasta: '2032-03-01' }, adm)).status, 400);

  llamadas.length = 0;
  const r = await t.call('POST', '/api/admin/google/sincronizar', { desde: '2032-03-01', hasta: '2032-03-02' }, adm);
  assert.deepEqual([r.body.total, r.body.sincronizadas, r.body.errores], [2, 2, 0]);
    assert.equal(llamadas.filter((l) => l[0] === 'insert' && l[1] === CAL).length, 2);
  assert.ok(!llamadas.some((l) => l[3] && l[3].description && l[3].description.startsWith(`Reserva #${c}\n`)), 'la fuera de rango no se toca');
  llamadas.length = 0;
  await t.call('POST', '/api/admin/google/sincronizar', { desde: '2032-03-01', hasta: '2032-03-02' }, adm);
  assert.equal(llamadas.filter((l) => l[0] === 'patch').length, 2, 'ya tenían evento: se actualizan (idempotente)');
  assert.equal(llamadas.filter((l) => l[0] === 'insert').length, 0);

  // Reenviar un período con una reserva que perdió su evento: se vuelve a crear
  await db.prepare('UPDATE reservas SET google_event_id_complejo = NULL WHERE id = ?').run(c);
  llamadas.length = 0;
  const todo = await t.call('POST', '/api/admin/google/sincronizar', {}, adm);   // sin fechas = todo
  assert.equal(todo.body.total, (await db.prepare('SELECT COUNT(*)::int AS n FROM reservas').get()).n);
  assert.equal(todo.body.errores, 0);
  assert.ok(llamadas.some((l) => l[0] === 'insert' && l[3].description.startsWith(`Reserva #${c}\n`) && /^\[CANCELADA/.test(l[3].summary)));
  assert.ok((await evento(a)).a && (await evento(b)).a);
});

test('cliente: OAuth vincula la cuenta, crea el evento con recordatorios y lo borra al cancelar', async () => {
  conGoogle(true); llamadas.length = 0;
  const f = t.dias(10);
  const r = await t.reservar(7, f, 'F9', 6);
  const id = r.body.reserva.id, ck = await t.sesion(7);
  await esperar(); llamadas.length = 0;

  // Sin vincular: pide vincular.
  const c1 = await t.call('POST', `/api/reservas/${id}/calendario`, null, ck);
  assert.equal(c1.body.modo, 'vincular');
  assert.equal(c1.body.url, `/api/google/conectar?reserva=${id}`);

  // Inicio del flujo OAuth: redirige a Google con estado firmado y alcance mínimo.
  const con = await t.call('GET', c1.body.url, null, ck);
  assert.equal(con.status, 302);
  const u = new URL(con.location);
  assert.equal(u.host, 'accounts.google.com');
  assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/calendar.events');
  const state = u.searchParams.get('state');

  // Estado de otro usuario o manipulado => rechazado.
  assert.match((await t.call('GET', `/api/google/callback?code=x&state=${state}`, null, await t.sesion(8))).location, /gcal=cancelado/);
  assert.match((await t.call('GET', '/api/google/callback?code=x&state=basura', null, ck)).location, /gcal=error/);
  assert.match((await t.call('GET', `/api/google/callback?error=access_denied&state=${state}`, null, ck)).location, /gcal=cancelado/);
  assert.match((await t.call('GET', `/api/google/callback?code=sin-refresh&state=${state}`, null, ck)).location, /gcal=error/);

  // Callback correcto.
  const cb = await t.call('GET', `/api/google/callback?code=abc&state=${state}`, null, ck);
  assert.match(cb.location, /gcal=ok/);
  const tok = (await db.prepare('SELECT refresh_token FROM google_tokens').get()).refresh_token;
  assert.ok(!tok.includes('rt-secreto-abc'), 'el refresh token se guarda cifrado');
  assert.equal(gcal.descifrar(tok), 'rt-secreto-abc');
  assert.equal((await t.call('GET', '/api/google/estado', null, ck)).body.vinculado, true);

  const ins = llamadas.find((l) => l[0] === 'insert' && l[1] === 'primary');
  assert.ok(ins);
  assert.match(ins[3].summary, /Fútbol 9 - Cancha 9[ABC]/);
  assert.equal(ins[3].location, 'Av. Siempre Viva 742, Córdoba');
  assert.equal(ins[3].start.dateTime, `${f}T15:00:00`);
  assert.deepEqual(ins[3].reminders.overrides.map((o) => o.minutes), [120]);   // un único recordatorio, 2 h antes
  assert.equal(ins[3].reminders.useDefault, false);
  assert.equal(ins[4].cred.refresh_token, 'rt-secreto-abc');
  assert.equal((await evento(id)).u, ins[2]);
  assert.equal((await t.call('GET', '/api/reservas/mias', null, ck)).body.reservas[0].en_google_calendar, true);

  // Pedir de nuevo actualiza el mismo evento (no duplica).
  const c2 = await t.call('POST', `/api/reservas/${id}/calendario`, null, ck);
  assert.equal(c2.body.modo, 'agendado');
  assert.ok(llamadas.some((l) => l[0] === 'update' && l[2] === ins[2]));
  assert.equal(llamadas.filter((l) => l[0] === 'insert' && l[1] === 'primary').length, 1);

  // Pagar el saldo actualiza (patch) el evento del cliente.
  llamadas.length = 0;
  await t.call('POST', `/api/reservas/${id}/pagar-saldo`, null, ck);
  await esperar();
  const pc = llamadas.find((l) => l[0] === 'patch' && l[1] === 'primary' && l[2] === ins[2]);
  assert.ok(pc && pc[3].description.includes('Pago completo (100%)'));

  // Cancelar: se elimina del calendario del cliente; el del complejo se conserva como cancelado.
  llamadas.length = 0;
  await t.call('POST', `/api/reservas/${id}/cancelar`, null, ck);
  await esperar();
  assert.ok(llamadas.some((l) => l[0] === 'delete' && l[1] === 'primary' && l[2] === ins[2]));
  assert.ok(!llamadas.some((l) => l[0] === 'delete' && l[1] === CAL));
  assert.ok(llamadas.some((l) => l[0] === 'patch' && l[1] === CAL && /^\[CANCELADA/.test(l[3].summary)));
  const fin = await evento(id);
  assert.equal(fin.u, null); assert.ok(fin.a);

  assert.equal((await t.call('POST', '/api/google/desvincular', null, ck)).status, 200);
  assert.equal((await t.call('GET', '/api/google/estado', null, ck)).body.vinculado, false);
});

test('un fallo de Google nunca bloquea reservar ni cancelar', async () => {
  conGoogle(true);
  const roto = { ...falso, calendar: () => ({ events: { insert: async () => { throw new Error('boom'); }, patch: async () => { throw new Error('boom'); }, delete: async () => { throw new Error('boom'); }, update: async () => { throw new Error('boom'); } } }) };
  gcal._inyectar(roto);
  const log = console.error; console.error = () => {};
  try {
    const r = await t.reservar(9, t.dias(12), 'F5', 8);
    assert.equal(r.status, 201);
    await esperar();
    assert.equal((await evento(r.body.reserva.id)).a, null);
    assert.equal((await t.call('POST', `/api/reservas/${r.body.reserva.id}/cancelar`, null, await t.sesion(9))).status, 200);
  } finally { console.error = log; gcal._inyectar(falso); }
});

test('cifrado de tokens: ida y vuelta y detección de manipulación', () => {
  const c = gcal.cifrar('1//token');
  assert.notEqual(c, '1//token');
  assert.equal(gcal.descifrar(c), '1//token');
  assert.notEqual(gcal.cifrar('1//token'), c);   // IV aleatorio
  assert.throws(() => gcal.descifrar(c.slice(0, -4) + 'AAAA'));
});

test('el admin edita la dirección del complejo y los eventos de Google la usan', async () => {
  conGoogle(true);
  const adm = await t.admin(), ck = await t.sesion(1);
  // Sin dirección guardada: respaldo = COMPLEJO_DIRECCION
  assert.equal((await t.call('GET', '/api/configuracion')).body.direccion, 'Av. Siempre Viva 742, Córdoba');

  // Solo el admin puede editar
  assert.equal((await t.call('PUT', '/api/admin/configuracion', { direccion: 'X' })).status, 401);
  assert.equal((await t.call('PUT', '/api/admin/configuracion', { direccion: 'X' }, ck)).status, 403);
  assert.equal((await t.call('PUT', '/api/admin/configuracion', { direccion: 123 }, adm)).status, 400);
  assert.equal((await t.call('PUT', '/api/admin/configuracion', { direccion: 'x'.repeat(201) }, adm)).status, 400);

  const put = await t.call('PUT', '/api/admin/configuracion', { direccion: '  Bv. San Juan   1234,  Córdoba ' }, adm);
  assert.equal(put.status, 200);
  assert.equal(put.body.direccion, 'Bv. San Juan 1234, Córdoba');
  assert.equal((await t.call('GET', '/api/configuracion')).body.direccion, 'Bv. San Juan 1234, Córdoba');

  // Evento del cliente y del complejo (tiempo real, sin reiniciar)
  llamadas.length = 0;
  await t.call('POST', '/api/auth/login', { email: 'g1@x.com', password: 'password123' });
  const r = await t.reservar(5, t.dias(6), 'F5', 4);
  assert.equal(r.status, 201);
  assert.equal(new URL(r.body.reserva.calendar_link).searchParams.get('location'), 'Bv. San Juan 1234, Córdoba');
  await esperar();
  const ins = llamadas.find((l) => l[0] === 'insert' && l[1] === CAL);
  assert.equal(ins[3].location, 'Bv. San Juan 1234, Córdoba');

  // Vacía → vuelve al respaldo
  await t.call('PUT', '/api/admin/configuracion', { direccion: '' }, adm);
  assert.equal((await t.call('GET', '/api/configuracion')).body.direccion, 'Av. Siempre Viva 742, Córdoba');
  conGoogle(false);
});
