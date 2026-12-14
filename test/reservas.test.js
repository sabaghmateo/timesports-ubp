const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'canchas-')), 't.db');
process.env.MP_ACCESS_TOKEN = '';
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'Admin1234!';

const app = require('../src/server');
let base, server;
test.before(() => new Promise((ok) => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; ok(); }); }));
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

  let g = (await call('GET', '/api/admin/grilla?fecha=' + f, null, ck)).body;
  assert.equal(g.totales['7A'], 35000); assert.equal(g.totales['7B'], 40000); assert.equal(g.total_general, 75000);
  assert.match(g.celdas['7A|11:00'].cliente, /Juan Perez50/);

  await call('POST', `/api/admin/reservas/${r1.body.reserva.id}/cancelar`, null, ck);
  g = (await call('GET', '/api/admin/grilla?fecha=' + f, null, ck)).body;
  assert.equal(g.celdas['7A|11:00'], null); assert.equal(g.total_general, 40000);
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
