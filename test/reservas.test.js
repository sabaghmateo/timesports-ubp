const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.PGLITE_DIR = 'memory://';   // PostgreSQL embebido en memoria
process.env.DATABASE_URL = '';          // nunca contra la base real aunque exista en .env
process.env.MP_ACCESS_TOKEN = '';
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'Admin1234!';

const app = require('../src/server');
let base, server;
test.before(async () => { await app.ready; await new Promise((ok) => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; ok(); }); }); });
test.after(() => server.close());

async function call(method, url, body, cookie) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}
const cli = (n) => ({ nombre: 'Juan', apellido: 'Perez' + n, email: `j${n}@x.com`, telefono: '3511234567' });
const fechaFutura = () => { const d = new Date(Date.now() + 5 * 864e5); return d.toISOString().slice(0, 10); };
const sesiones = new Map();
async function sesion(n) {
  if (!sesiones.has(n)) sesiones.set(n, call('POST', '/api/auth/registro', { ...cli(n), password: 'password123' }).then((r) => r.cookie));
  return sesiones.get(n);
}
const reservar = async (n, fecha, tipo = 'F5', h = 3) =>
  call('POST', '/api/reservas', { tipo, fecha, id_horario: h, cliente: cli(n) }, await sesion(n));

test('reservar sin sesión => 401', async () => {
  assert.equal((await call('POST', '/api/reservas', { tipo: 'F5', fecha: fechaFutura(), id_horario: 3, cliente: cli(999) })).status, 401);
});

test('fecha pasada rechazada', async () => {
  const r = await reservar(0, '2020-01-01');
  assert.equal(r.status, 400);
});

test('3 reservas ocupan A,B,C y la cuarta falla; horario pasa a rojo', async () => {
  const f = fechaFutura();
  const canchas = [];
  for (let i = 1; i <= 3; i++) { const r = await reservar(i, f); assert.equal(r.status, 201); canchas.push(r.body.reserva.cancha); }
  assert.deepEqual(canchas.sort(), ['5A', '5B', '5C']);
  assert.equal((await reservar(4, f)).status, 409);
  const d = await call('GET', `/api/disponibilidad?tipo=F5&fecha=${f}`);
  assert.equal(d.body.horarios.find((h) => h.id === 3).disponible, false);
  assert.equal(d.body.horarios.find((h) => h.id === 4).disponible, true);
  // otro tipo no se ve afectado
  assert.equal((await call('GET', `/api/disponibilidad?tipo=F7&fecha=${f}`)).body.horarios.find((h) => h.id === 3).disponible, true);
});

test('concurrencia: 10 pedidos simultáneos sobre un turno => solo 3 exitosos', async () => {
  const f = new Date(Date.now() + 9 * 864e5).toISOString().slice(0, 10);
  const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => reservar(100 + i, f, 'F9', 5)));
  assert.equal(rs.filter((r) => r.status === 201).length, 3);
  assert.equal(rs.filter((r) => r.status === 409).length, 7);
  assert.equal(new Set(rs.filter((r) => r.status === 201).map((r) => r.body.reserva.cancha)).size, 3);
});

test('admin: grilla, totales, precio histórico, cancelación', async () => {
  const f = new Date(Date.now() + 12 * 864e5).toISOString().slice(0, 10);
  assert.equal((await call('GET', '/api/admin/grilla?fecha=' + f)).status, 401);
  const login = await call('POST', '/api/auth/login', { email: 'admin@test.local', password: 'Admin1234!' });
  assert.equal(login.body.rol, 'admin'); assert.equal(login.body.redirect, '/');
  const ck = login.cookie;

  const cl = await call('POST', '/api/auth/registro', { ...cli(77), password: 'password123' });
  assert.equal(cl.body.redirect, '/');
  assert.equal((await call('GET', '/api/admin/grilla?fecha=' + f, null, cl.cookie)).status, 403);

  const r1 = await reservar(50, f, 'F7', 2);
  assert.equal(r1.body.reserva.precio, 35000);
  await call('PUT', '/api/admin/precios', { F7: 40000 }, ck);
  const r2 = await reservar(51, f, 'F7', 2);
  assert.equal(r2.body.reserva.precio, 40000);

  // "Recaudado" = lo efectivamente cobrado: seña 20% (7.000 y 8.000)
  let g = (await call('GET', '/api/admin/grilla?fecha=' + f, null, ck)).body;
  assert.equal(g.totales['7A'], 7000); assert.equal(g.totales['7B'], 8000); assert.equal(g.total_general, 15000);
  assert.match(g.celdas['7A|11:00'].cliente, /Juan Perez50/);

  // Si el cliente paga el saldo, el recaudado de esa cancha sube al total
  await call('POST', `/api/reservas/${r1.body.reserva.id}/pagar-saldo`, null, await sesion(50));
  g = (await call('GET', '/api/admin/grilla?fecha=' + f, null, ck)).body;
  assert.equal(g.totales['7A'], 35000); assert.equal(g.total_general, 43000);

  // El administrador NO cancela reservas (solo el cliente desde Mis Reservas).
  assert.equal((await call('POST', `/api/admin/reservas/${r1.body.reserva.id}/cancelar`, null, ck)).status, 404);
  assert.equal((await call('GET', '/api/admin/grilla?fecha=' + f, null, ck)).body.celdas['7A|11:00'].id, r1.body.reserva.id);
  assert.equal((await call('POST', `/api/reservas/${r1.body.reserva.id}/cancelar`, null, await sesion(50))).status, 200);
  g = (await call('GET', '/api/admin/grilla?fecha=' + f, null, ck)).body;
  assert.equal(g.celdas['7A|11:00'], null); assert.equal(g.total_general, 8000);
});

test('cliente solo ve/cancela lo suyo', async () => {
  const f = new Date(Date.now() + 15 * 864e5).toISOString().slice(0, 10);
  const a = await call('POST', '/api/auth/registro', { ...cli(80), password: 'password123' });
  const b = await call('POST', '/api/auth/registro', { ...cli(81), password: 'password123' });
  const r = await call('POST', '/api/reservas', { tipo: 'F5', fecha: f, id_horario: 1, cliente: cli(80) }, a.cookie);
  assert.equal(r.status, 201);
  assert.equal((await call('POST', `/api/reservas/${r.body.reserva.id}/cancelar`, null, b.cookie)).status, 404);
  assert.equal((await call('GET', '/api/reservas/mias', null, a.cookie)).body.reservas.length, 1);
  assert.equal((await call('POST', `/api/reservas/${r.body.reserva.id}/cancelar`, null, a.cookie)).status, 200);
});

test('contacto alternativo: se guarda, vacío => NULL, inválido => 400', async () => {
  const f = new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10);
  const ck = await sesion(300);
  const post = (h, alt) => call('POST', '/api/reservas', { tipo: 'F5', fecha: f, id_horario: h, cliente: cli(300), contacto_alt: alt }, ck);

  const a = await post(1, { nombre: 'María Gómez', telefono: '351 555-1234' });
  assert.equal(a.status, 201);
  assert.equal(a.body.reserva.contacto_alt_nombre, 'María Gómez');
  assert.equal(a.body.reserva.contacto_alt_telefono, '351 555-1234');

  const b = await post(2, { nombre: '  ', telefono: '' });   // vacíos
  assert.equal(b.status, 201);
  assert.equal(b.body.reserva.contacto_alt_nombre, null);
  assert.equal(b.body.reserva.contacto_alt_telefono, null);

  const c = await call('POST', '/api/reservas', { tipo: 'F5', fecha: f, id_horario: 3, cliente: cli(300) }, ck); // sin el campo
  assert.equal(c.status, 201);
  assert.equal(c.body.reserva.contacto_alt_nombre, null);

  assert.equal((await post(4, { nombre: 'Ana', telefono: 'abc' })).status, 400);
  const mias = (await call('GET', '/api/reservas/mias', null, ck)).body.reservas;
  assert.equal(mias.length, 3);   // la inválida no creó nada
});

test('migración: base previa sin columnas nuevas (idempotente, conserva reservas)', async () => {
  const { PGlite } = require('@electric-sql/pglite');
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mig-')), 'pgdata');
  const old = new PGlite(dir);
  await old.exec(`
    CREATE TABLE usuarios (id SERIAL PRIMARY KEY, nombre TEXT NOT NULL, apellido TEXT NOT NULL, email TEXT NOT NULL UNIQUE, telefono TEXT NOT NULL,
      password_hash TEXT, rol TEXT NOT NULL DEFAULT 'cliente', creado_en TEXT NOT NULL DEFAULT 'x');
    CREATE TABLE tipos_cancha (codigo TEXT PRIMARY KEY, nombre TEXT NOT NULL, precio INTEGER NOT NULL);
    CREATE TABLE canchas (id SERIAL PRIMARY KEY, tipo TEXT NOT NULL REFERENCES tipos_cancha(codigo), letra TEXT NOT NULL, codigo TEXT NOT NULL UNIQUE, UNIQUE (tipo, letra));
    CREATE TABLE horarios (id SERIAL PRIMARY KEY, hora_inicio TEXT NOT NULL UNIQUE, hora_fin TEXT NOT NULL);
    CREATE TABLE reservas (id SERIAL PRIMARY KEY, id_usuario INTEGER NOT NULL REFERENCES usuarios(id), id_cancha INTEGER NOT NULL REFERENCES canchas(id),
      id_horario INTEGER NOT NULL REFERENCES horarios(id), fecha TEXT NOT NULL, precio INTEGER NOT NULL, estado TEXT NOT NULL, expira_en BIGINT,
      creado_en TEXT NOT NULL DEFAULT 'x');
    INSERT INTO tipos_cancha VALUES ('F5','Fútbol 5',25000);
    INSERT INTO canchas (tipo, letra, codigo) VALUES ('F5','A','5A');
    INSERT INTO horarios (hora_inicio, hora_fin) VALUES ('10:00','11:00');
    INSERT INTO usuarios (nombre, apellido, email, telefono) VALUES ('A','B','a@b.com','123456');
    INSERT INTO reservas (id_usuario, id_cancha, id_horario, fecha, precio, estado) VALUES (1,1,1,'2030-01-01',25000,'confirmada');`);
  await old.close();
  const { execFileSync } = require('child_process');
  const env = { ...process.env, PGLITE_DIR: dir, DATABASE_URL: '' };
  execFileSync(process.execPath, ['db/init.js'], { cwd: path.join(__dirname, '..'), env });
  execFileSync(process.execPath, ['db/init.js'], { cwd: path.join(__dirname, '..'), env });   // 2da vez: idempotente
  const chk = new PGlite(dir);
  const names = (await chk.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'reservas'`)).rows.map((c) => c.column_name);
  for (const c of ['contacto_alt_nombre', 'contacto_alt_telefono', 'monto_senia', 'pagado_total', 'google_event_id', 'google_event_id_complejo'])
    assert.ok(names.includes(c), 'falta la columna ' + c);
  // la reserva confirmada previa sigue ahí, con la seña del 20% abonada (una sola vez)
  const r = (await chk.query('SELECT monto_senia, pagado_total FROM reservas')).rows;
  assert.deepEqual(r, [{ monto_senia: 5000, pagado_total: 0 }]);
  const p = (await chk.query('SELECT concepto, monto, estado FROM pagos')).rows;
  assert.deepEqual(p.map((x) => [x.concepto, x.monto, x.estado]), [['senia', 5000, 'aprobado']]);
  assert.equal((await chk.query('SELECT COUNT(*)::int AS n FROM canchas')).rows[0].n, 9);
  assert.equal((await chk.query('SELECT COUNT(*)::int AS n FROM usuarios WHERE rol = \'admin\'')).rows[0].n, 1);
  await chk.close();
});

test('seña 20% / saldo 80%: se calcula, se registra y el saldo se paga una sola vez', async () => {
  const f = new Date(Date.now() + 25 * 864e5).toISOString().slice(0, 10);
  const ck = await sesion(400);
  const prev = await call('GET', `/api/previsualizar?tipo=F9&fecha=${f}&horario=6`, null, ck);
  assert.equal(prev.body.monto_senia, 9000); assert.equal(prev.body.saldo_restante, 36000); assert.equal(prev.body.porcentaje_senia, 20);

  const r = (await reservar(400, f, 'F9', 6)).body.reserva;
  assert.equal(r.estado, 'confirmada');                 // pago simulado aprobado
  assert.equal(r.monto_total, 45000);
  assert.equal(r.monto_senia, 9000);
  assert.equal(r.senia_abonada, 9000);
  assert.equal(r.saldo_restante, 36000);
  assert.equal(r.pagado_total, false);

  const p = await call('POST', `/api/reservas/${r.id}/pagar-saldo`, null, ck);
  assert.equal(p.status, 200);
  assert.equal(p.body.reserva.pagado_total, true);
  assert.equal(p.body.reserva.saldo_restante, 0);
  assert.equal(p.body.reserva.estado, 'confirmada');
  assert.equal((await call('POST', `/api/reservas/${r.id}/pagar-saldo`, null, ck)).status, 409);   // no se cobra dos veces
  assert.equal((await call('POST', `/api/reservas/${r.id}/pagar-saldo`, null, await sesion(401))).status, 404); // ajena
  assert.equal((await call('POST', `/api/reservas/${r.id}/pagar-saldo`)).status, 401);

  // Pagos registrados: una seña y un saldo, sin duplicados
  const { db } = require('../src/db');
  const pagos = await db.prepare('SELECT concepto, monto, estado FROM pagos WHERE id_reserva = ? ORDER BY id').all(r.id);
  assert.deepEqual(pagos.map((x) => [x.concepto, x.monto, x.estado]), [['senia', 9000, 'aprobado'], ['saldo', 36000, 'aprobado']]);
});

test('cancelar: libera el turno, conserva la seña registrada y no permite pagar saldo', async () => {
  const f = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const ck = await sesion(500);
  const r = (await reservar(500, f, 'F5', 7)).body.reserva;
  for (let i = 501; i <= 502; i++) await reservar(i, f, 'F5', 7);
  assert.equal((await call('GET', `/api/disponibilidad?tipo=F5&fecha=${f}`)).body.horarios.find((h) => h.id === 7).disponible, false);

  const c = await call('POST', `/api/reservas/${r.id}/cancelar`, null, ck);
  assert.equal(c.body.reserva.estado, 'cancelada');
  assert.equal(c.body.reserva.senia_abonada, 2 * 2500); // la seña (5.000) queda registrada: sin devolución
  assert.equal((await call('GET', `/api/disponibilidad?tipo=F5&fecha=${f}`)).body.horarios.find((h) => h.id === 7).disponible, true);
  assert.equal((await call('POST', `/api/reservas/${r.id}/pagar-saldo`, null, ck)).status, 409);
});

test('no se puede cancelar un turno que ya pasó', async () => {
  const { db } = require('../src/db');
  const ck = await sesion(600);
  const uid = (await call('GET', '/api/auth/yo', null, ck)).body.usuario.id;
  const id = (await db.prepare(`INSERT INTO reservas (id_usuario, id_cancha, id_horario, fecha, precio, monto_senia, estado)
    VALUES (?, 1, 1, '2020-01-01', 25000, 5000, 'confirmada') RETURNING id`).get(uid)).id;
  assert.equal((await call('POST', `/api/reservas/${id}/cancelar`, null, ck)).status, 400);
});

test('panel: ficha completa de la reserva y caja = dinero realmente cobrado', async () => {
  const { db } = require('../src/db');
  const f = new Date(Date.now() + 40 * 864e5).toISOString().slice(0, 10);
  const login = await call('POST', '/api/auth/login', { email: 'admin@test.local', password: 'Admin1234!' });
  const ck = login.cookie;
  const post = async (n, tipo, h, alt) => (await call('POST', '/api/reservas', { tipo, fecha: f, id_horario: h,
    cliente: cli(n), contacto_alt: alt }, await sesion(n))).body.reserva;

  const señada = await post(700, 'F5', 1, { nombre: 'Rosa Paz', telefono: '351 000-1111' });   // 20%
  const total = await post(701, 'F5', 2);                                                     // 100%
  const cancelada = await post(702, 'F9', 1);                                                 // se cancela
  const otra = await post(703, 'F7', 1);                                                      // 20%
  await call('POST', `/api/reservas/${total.id}/pagar-saldo`, null, await sesion(701));
  await call('POST', `/api/reservas/${cancelada.id}/cancelar`, null, await sesion(702));

  const g = (await call('GET', '/api/admin/grilla?fecha=' + f, null, ck)).body;
  const a = g.celdas['5A|10:00'];
  assert.equal(a.estado_pago, 'senia');
  assert.deepEqual([a.nombre, a.apellido, a.email, a.telefono], ['Juan', 'Perez700', 'j700@x.com', '3511234567']);
  assert.deepEqual([a.contacto_alt_nombre, a.contacto_alt_telefono], ['Rosa Paz', '351 000-1111']);
  assert.deepEqual([a.monto_total, a.senia_abonada, a.saldo_restante], [25000, 5000, 20000]);
  const b = g.celdas['5A|11:00'];
  assert.equal(b.estado_pago, 'total');
  assert.deepEqual([b.monto_total, b.senia_abonada, b.saldo_restante, b.cobrado], [25000, 5000, 0, 25000]);
  assert.equal(b.contacto_alt_nombre, null);
  assert.equal(g.celdas['9A|10:00'], null);                       // cancelada: libre

  // Totales por cancha: 5A = 5.000 (señada 10:00) + 25.000 (pagada 11:00); 7A = seña de la F7 (20% de su precio vigente)
  assert.equal(g.totales['5A'], 30000); assert.equal(g.totales['5B'], 0); assert.equal(g.totales['7A'], otra.monto_senia);
  assert.equal(g.total_general, 30000 + otra.monto_senia);

  // Contraste independiente contra la tabla de pagos (reservas no canceladas de ese día)
  const caja = (await db.prepare(`SELECT COALESCE(SUM(p.monto),0) AS t FROM pagos p JOIN reservas r ON r.id = p.id_reserva
    WHERE r.fecha = ? AND r.estado != 'cancelada' AND p.estado = 'aprobado'`).get(f)).t;
  assert.equal(g.total_general, caja);
  assert.equal(Object.values(g.totales).reduce((x, y) => x + y, 0), g.total_general);
  assert.ok(señada && otra);
});

test('panel: precio histórico intacto tras cambiar precios; solo estados señado/pagado en la grilla', async () => {
  const { db } = require('../src/db');
  const f = new Date(Date.now() + 50 * 864e5).toISOString().slice(0, 10);
  const ck = (await call('POST', '/api/auth/login', { email: 'admin@test.local', password: 'Admin1234!' })).cookie;
  const r = (await reservar(800, f, 'F9', 4)).body.reserva;

  const antes = (await call('PUT', '/api/admin/precios', { F9: 99000 }, ck)).status;
  assert.equal(antes, 200);
  const celda = (await call('GET', '/api/admin/grilla?fecha=' + f, null, ck)).body.celdas['9A|13:00'];
  assert.equal(celda.monto_total, 45000);          // precio al que se reservó, no el nuevo
  assert.equal(celda.precio, 45000);
  assert.equal(celda.monto_senia, 9000);
  assert.equal(celda.cobrado, 9000);
  assert.equal(celda.estado_pago, 'senia');
  const nueva = (await reservar(801, f, 'F9', 5)).body.reserva;
  assert.equal(nueva.monto_total, 99000);          // la nueva sí toma el precio actualizado
  await call('PUT', '/api/admin/precios', { F9: 45000 }, ck);

  // Una reserva pendiente de pago (solo con Mercado Pago) no es un estado de la grilla
  const uid = (await call('GET', '/api/auth/yo', null, await sesion(802))).body.usuario.id;
  await db.prepare(`INSERT INTO reservas (id_usuario, id_cancha, id_horario, fecha, precio, monto_senia, estado, expira_en)
    VALUES (?, (SELECT id FROM canchas WHERE codigo='5C'), 1, ?, 25000, 5000, 'pendiente_pago', ?)`).run(uid, f, Date.now() + 600000);
  const g = (await call('GET', '/api/admin/grilla?fecha=' + f, null, ck)).body;
  assert.equal(g.celdas['5C|10:00'], null);
  for (const c of Object.values(g.celdas).filter(Boolean)) assert.ok(['senia', 'total'].includes(c.estado_pago));
  assert.ok(r.id);
});
