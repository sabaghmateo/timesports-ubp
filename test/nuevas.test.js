const test = require('node:test');
const assert = require('node:assert');
const { iniciar } = require('./_helpers');

let t;
test.before(async () => { t = await iniciar(); });
test.after(() => t.cerrar());

/* ---- 1. Flujo abierto: la disponibilidad y la vista previa no requieren sesión ---- */
test('visitante sin sesión ve disponibilidad y vista previa; solo reservar exige login', async () => {
  const f = t.dias(4);
  const d = await t.call('GET', `/api/disponibilidad?tipo=F7&fecha=${f}`);
  assert.equal(d.status, 200);
  assert.ok(d.body.horarios.length > 0);
  assert.equal((await t.call('GET', '/api/tipos')).status, 200);
  assert.equal((await t.call('GET', `/api/previsualizar?tipo=F7&fecha=${f}&horario=3`)).status, 200);
  assert.equal((await t.call('POST', '/api/reservas', { tipo: 'F7', fecha: f, id_horario: 3, cliente: t.cli(1) })).status, 401);
});

test('las páginas de reserva se sirven sin sesión y conservan la selección en sessionStorage', async () => {
  const fs = require('fs'), path = require('path');
  const pub = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  const reservar = pub('js/reservar.js');
  assert.ok(!/location\.replace\('\/login\.html'\)/.test(reservar.split('async function init')[1].split('irA(1)')[0]), 'reservar.js no debe redirigir al login al entrar');
  assert.match(pub('js/common.js'), /sessionStorage/);
  assert.match(pub('login.html'), /retomar=1/);
  assert.ok(!pub('js/home.js').includes('dlg.showModal'), 'la portada ya no bloquea el acceso');
});

/* ---- 2. Grilla admin: encabezados agrupados por categoría ---- */
test('grilla admin: encabezado agrupado por categoría y una columna por cancha física', async () => {
  const fs = require('fs'), path = require('path');
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin.js'), 'utf8');
  assert.match(js, /Canchas \$\{NOMBRE_TIPO/);
  assert.match(js, /<small>Cancha<\/small>/);
  const g = await t.call('GET', `/api/admin/grilla?fecha=${t.dias(1)}`, null, await t.admin());
  assert.deepEqual(g.body.canchas.map((c) => c.codigo), ['5A', '5B', '5C', '7A', '7B', '7C', '9A', '9B', '9C']);
});

/* ---- 3. Estadísticas ---- */
test('estadisticas: protegido por rol', async () => {
  assert.equal((await t.call('GET', '/api/admin/estadisticas')).status, 401);
  assert.equal((await t.call('GET', '/api/admin/estadisticas', null, await t.sesion(10))).status, 403);
});

test('estadisticas: KPIs, canchas, días de la semana e ingresos con datos reales', async () => {
  const ck = await t.admin();
  const vacio = (await t.call('GET', '/api/admin/estadisticas', null, ck)).body;
  assert.equal(vacio.kpis.total_confirmadas, 0);
  assert.deepEqual(vacio.kpis.dias_pico, []);
  assert.equal(vacio.por_cancha.length, 9);
  assert.equal(vacio.por_dia_semana.valores.length, 7);
  assert.equal(vacio.ingresos_mensuales.valores.length, 6);

  // 2 reservas el mismo día (F5) + 1 en F9 otro día; una cancelada no cuenta como reserva pero su seña sí es ingreso.
  const f = t.dias(6), f2 = t.dias(7);
  const a = await t.reservar(21, f), b = await t.reservar(22, f), c = await t.reservar(23, f2, 'F9', 4);
  const x = await t.reservar(24, f2, 'F5', 5);
  assert.ok([a, b, c, x].every((r) => r.status === 201));
  await t.call('POST', `/api/reservas/${x.body.reserva.id}/cancelar`, null, await t.sesion(24));
  await t.call('POST', `/api/reservas/${a.body.reserva.id}/pagar-saldo`, null, await t.sesion(21));

  const e = (await t.call('GET', '/api/admin/estadisticas', null, ck)).body;
  assert.equal(e.kpis.total_confirmadas, 3);
  assert.equal(e.por_categoria.find((x) => x.tipo === 'F5').reservas, 2);
  assert.equal(e.por_categoria.find((x) => x.tipo === 'F9').reservas, 1);
  assert.equal(e.por_cancha.reduce((s, x) => s + x.reservas, 0), 3);
  assert.equal(e.por_dia_semana.valores.reduce((s, v) => s + v, 0), 3);
  assert.equal(e.kpis.reservas_dia_pico, 2);
  assert.equal(e.kpis.dias_pico.length, 1);
  // ingresos: seña de a, b, c, x (20%) + saldo de a (80%) = 25000*0.2*3 (a,b,x) + 45000*0.2 + 25000*0.8
  const total = 5000 * 3 + 9000 + 20000;
  assert.equal(e.ingresos_mensuales.valores.reduce((s, v) => s + v, 0), total);
  assert.equal(e.kpis.recaudado_hoy, total);
  assert.equal(e.ingresos_mensuales.valores[5], total);   // último elemento = mes actual
});

test('estadisticas: helpers de meses y zona horaria', () => {
  const { ultimosMeses, fechaLocal } = require('../src/estadisticas');
  assert.deepEqual(ultimosMeses('2026-02-10').map((m) => m.clave), ['2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02']);
  assert.equal(fechaLocal('2026-03-01 01:30:00'), '2026-02-28');   // 01:30 UTC = 22:30 del día anterior en Argentina (UTC-3)
});

/* ---- 4. Migración idempotente (Google Calendar) ---- */
test('migración: columnas de Google Calendar y tabla de tokens, idempotente', async () => {
  const { db, init } = require('../src/db');
  await init(); await init();
  const cols = (await db.prepare(`SELECT column_name FROM information_schema.columns WHERE table_name = 'reservas'`).all()).map((c) => c.column_name);
  assert.ok(cols.includes('google_event_id') && cols.includes('google_event_id_complejo'));
  assert.ok(await db.prepare(`SELECT 1 FROM information_schema.tables WHERE table_name = 'google_tokens'`).get());
});
