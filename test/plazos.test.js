const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { iniciar } = require('./_helpers');

let t, R, db;
test.before(async () => { t = await iniciar(); R = require('../src/reservas'); db = require('../src/db').db; });
test.after(() => { delete process.env.HORAS_LIMITE_SALDO; t.cerrar(); });

const usuarioId = async (n) => (await t.call('GET', '/api/auth/yo', null, await t.sesion(n))).body.usuario.id;

test('epochLocal: hora local del complejo (UTC-3) a instante UTC', () => {
  const { epochLocal } = require('../src/util');
  assert.equal(new Date(epochLocal('2026-12-20', '20:00')).toISOString(), '2026-12-20T23:00:00.000Z');
  assert.equal(new Date(epochLocal('2026-01-01', '00:30')).toISOString(), '2026-01-01T03:30:00.000Z');
});

test('vista previa informa los plazos: 15 min para la seña y saldo hasta 2 h antes del turno', async () => {
  const f = t.dias(6);
  const p = (await t.call('GET', `/api/previsualizar?tipo=F5&fecha=${f}&horario=3`)).body;   // horario 3 = 12:00
  const { epochLocal } = require('../src/util');
  assert.equal(p.minutos_retencion, 15);
  assert.equal(p.horas_limite_saldo, 2);
  assert.equal(p.limite_saldo, epochLocal(f, '12:00') - 2 * 3600000);
});

test('seña obligatoria: la reserva pendiente vence a los 15 min y el turno se libera solo', async () => {
  const f = t.dias(7), uid = await usuarioId(1);
  const antes = Date.now();
  const r = await R.crear({ usuarioId: uid, tipo: 'F7', fecha: f, idHorario: 4, pagoInmediato: false });
  assert.equal(r.estado, 'pendiente_pago');
  assert.ok(Math.abs(r.expira_en - (antes + 15 * 60000)) < 5000, 'expira a los 15 minutos');
  const ck = await t.sesion(1);
  const mia = (await t.call('GET', '/api/reservas/mias', null, ck)).body.reservas.find((x) => x.id === r.id);
  assert.equal(mia.estado, 'pendiente_pago');
  assert.equal(mia.expira_en, r.expira_en);
  assert.equal((await t.call('GET', `/api/disponibilidad?tipo=F7&fecha=${f}`)).body.horarios.find((h) => h.id === 4).libres, 2);

  // Pasan los 15 minutos sin pago: se cancela y libera automáticamente (sin intervención de nadie).
  await db.prepare('UPDATE reservas SET expira_en = ? WHERE id = ?').run(Date.now() - 1000, r.id);
  const vencida = (await t.call('GET', '/api/reservas/mias', null, ck)).body.reservas.find((x) => x.id === r.id);
  assert.equal(vencida.estado, 'cancelada');
  assert.equal(vencida.expira_en, null);
  assert.equal((await t.call('GET', `/api/disponibilidad?tipo=F7&fecha=${f}`)).body.horarios.find((h) => h.id === 4).libres, 3);

  // El barrido periódico también lo hace aunque nadie consulte.
  const r2 = await R.crear({ usuarioId: uid, tipo: 'F7', fecha: f, idHorario: 5, pagoInmediato: false });
  await db.prepare('UPDATE reservas SET expira_en = ? WHERE id = ?').run(Date.now() - 1, r2.id);
  await R.liberarVencidas();
  assert.equal((await R.obtener(r2.id)).estado, 'cancelada');
});

test('saldo: plazo de 2 h antes del turno, con fecha límite exacta en cada reserva', async () => {
  const f = t.dias(5), ck = await t.sesion(2);
  const { epochLocal } = require('../src/util');
  const id = (await t.reservar(2, f, 'F5', 6)).body.reserva.id;                       // horario 6 = 15:00
  const m = (await t.call('GET', '/api/reservas/mias', null, ck)).body.reservas.find((x) => x.id === id);
  assert.equal(m.limite_saldo, epochLocal(f, '15:00') - 2 * 3600000);
  assert.equal(m.saldo_vencido, false);

  // Si faltan menos de 2 h (aquí simulado agrandando la ventana) ya no se puede pagar online.
  process.env.HORAS_LIMITE_SALDO = '240';
  const venc = (await t.call('GET', '/api/reservas/mias', null, ck)).body.reservas.find((x) => x.id === id);
  assert.equal(venc.saldo_vencido, true);
  const rechazo = await t.call('POST', `/api/reservas/${id}/pagar-saldo`, null, ck);
  assert.equal(rechazo.status, 409);
  assert.match(rechazo.body.error, /plazo.*venci/i);
  delete process.env.HORAS_LIMITE_SALDO;

  // Dentro de plazo se paga normalmente.
  const ok = await t.call('POST', `/api/reservas/${id}/pagar-saldo`, null, ck);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.reserva.pagado_total, true);
});

test('un pago de saldo iniciado a tiempo en Mercado Pago se acredita aunque el webhook llegue tarde', async () => {
  const f = t.dias(5), uid = await usuarioId(3);
  const r = await R.crear({ usuarioId: uid, tipo: 'F9', fecha: f, idHorario: 7, pagoInmediato: true });
  process.env.HORAS_LIMITE_SALDO = '240';
  try {
    const pagada = await R.registrarPago(r.id, 'saldo', { proveedor: 'mercadopago', mpPaymentId: '123' });
    assert.equal(pagada.pagado_total, true);
  } finally { delete process.env.HORAS_LIMITE_SALDO; }
});

test('ids inválidos no rompen (400/404 en vez de error de base de datos)', async () => {
  const ck = await t.sesion(4);
  assert.equal((await t.call('POST', '/api/reservas/abc/cancelar', null, ck)).status, 404);
  assert.equal((await t.call('POST', '/api/reservas/99999999999/cancelar', null, ck)).status, 404);
  assert.equal((await t.call('GET', `/api/previsualizar?tipo=F5&fecha=${t.dias(3)}&horario=zzz`)).status, 400);
  assert.equal((await t.call('GET', `/api/previsualizar?tipo=F5&fecha=${t.dias(3)}&horario=99999999999`)).status, 400);
});

test('el cartel de condiciones está en el paso de confirmación de /reservar.html', () => {
  const pub = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  assert.match(pub('reservar.html'), /id="aviso-pago"/);
  const js = pub('js/reservar.js');
  assert.match(js, /Confirmación \(Seña \$\{estado\.pct\}%\):/);
  assert.match(js, /dentro de los \$\{estado\.minutos\} minutos para confirmar el turno; de lo contrario, se liberará automáticamente/);
  assert.match(js, /Saldo restante \(\$\{100 - estado\.pct\}%\):/);
  assert.match(js, /desde <em>Mis Reservas<\/em> hasta \$\{estado\.horasSaldo\} horas antes del partido \(límite:/);
  assert.match(js, /Política de cancelación:<\/strong> La seña abonada no es reembolsable\./);
  assert.match(js, /⏱️/); assert.match(js, /💳/); assert.match(js, /🚫/);
  assert.match(pub('js/mis-reservas.js'), /data-hasta/);   // cuenta regresiva en cada reserva
});

test('la base se inicializa sola y la app arranca sin DATABASE_URL (PGlite) o con ella (pg)', () => {
  const { descripcion } = require('../src/db');
  assert.match(descripcion(), /PGlite/);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'db.js'), 'utf8');
  assert.match(src, /driverPg\(process\.env\.DATABASE_URL\)/);
});

test('en producción sin DATABASE_URL la app se niega a usar almacenamiento local (evita perder reservas en Render)', () => {
  const { execFileSync } = require('child_process');
  const out = execFileSync(process.execPath, ['-e', "require('./src/db').init().catch((e) => console.log(e.message))"],
    { cwd: path.join(__dirname, '..'), env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: '', PGLITE_DIR: '' }, encoding: 'utf8' });
  assert.match(out, /DATABASE_URL es obligatoria en producción/);
});

test('ningún aviso ofrece pagar "en el complejo" (cartel, Mis Reservas ni mensajes del servidor)', () => {
  const leer = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  for (const f of [['public', 'js', 'reservar.js'], ['public', 'js', 'mis-reservas.js'], ['src', 'routes', 'reservas.js']])
    assert.doesNotMatch(leer(...f), /en el complejo|según corresponda/i, f.join('/'));
});

test('portada: "Haga su reserva" entra al flujo sin sesión (no depende del usuario)', async () => {
  const vm = require('vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const ids = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  const el = (id) => { const cls = new Set(html.match(new RegExp(`id="${id}"[^>]*class="([^"]*)"`)) ? RegExp.$1.split(' ') : []);
    return { id, textContent: '', innerHTML: '', classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) }, focus() {}, click() { this.onclick && this.onclick(); } }; };
  const els = Object.fromEntries(ids.map((i) => [i, el(i)]));
  let destino = null;
  const ctx = {
    document: { getElementById: (i) => els[i], addEventListener() {}, querySelector: () => null },
    history: { replaceState() {} }, window: { scrollTo() {} },
    location: { hash: '', pathname: '/', set href(v) { destino = v; } },
    // visitante: sin sesión, y hasta si la API de sesión fallara el botón debe seguir funcionando
    cargarNav: async () => null, api: async () => ({ tipos: [{ codigo: 'F5', nombre: 'Fútbol 5', precio: 25000 }] }),
    esc: (s) => String(s), money: (n) => String(n),
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'home.js'), 'utf8').replace(/\nconst \$ = /, '\nvar $ = ').replace(/^const /, 'var '), ctx);
  await new Promise((r) => setTimeout(r, 20));
  els['btn-iniciar'].onclick();
  assert.equal(destino, null, 'no redirige al login');
  assert.equal(els['vista-tipos'].classList.contains('d-none'), false, 'se abre la selección de categoría');
  assert.equal(els['home'].classList.contains('d-none'), true);
  assert.match(els['tipo-grid'].innerHTML, /\/reservar\.html\?tipo=F5/);
});
