const test = require('node:test');
const assert = require('node:assert');
const { iniciar } = require('./_helpers');

let t;
test.before(async () => { t = await iniciar(); });
test.after(() => t.cerrar());

test('porcentaje de seña: por defecto 20, editable por el admin, validado y dinámico en las reservas', async () => {
  const { call, admin, sesion, dias, reservar } = t;
  const ad = await admin();
  const f = dias(40);

  assert.equal((await call('GET', '/api/configuracion')).body.porcentaje_senia, 20);

  // Validaciones y permisos
  for (const v of [0, 101, 12.5, 'abc', null, -5])
    assert.equal((await call('PUT', '/api/admin/configuracion', { porcentaje_senia: v }, ad)).status, 400, `rechaza ${v}`);
  assert.equal((await call('PUT', '/api/admin/configuracion', { porcentaje_senia: 30 }, await sesion(900))).status, 403);
  assert.equal((await call('PUT', '/api/admin/configuracion', { porcentaje_senia: 30 })).status, 401);
  assert.equal((await call('GET', '/api/configuracion')).body.porcentaje_senia, 20);

  // Reserva con el 20% (F5 = 25.000)
  const vieja = (await reservar(901, f, 'F5', 1)).body.reserva;
  assert.equal(vieja.monto_senia, 5000); assert.equal(vieja.porcentaje_senia, 20);

  // Cambio al 50%: la configuración pública, la vista previa y las reservas nuevas lo usan
  const put = await call('PUT', '/api/admin/configuracion', { porcentaje_senia: 50 }, ad);
  assert.equal(put.status, 200); assert.equal(put.body.porcentaje_senia, 50);
  assert.equal((await call('GET', '/api/configuracion')).body.porcentaje_senia, 50);
  const prev = await call('GET', `/api/previsualizar?tipo=F5&fecha=${f}&horario=2`);
  assert.equal(prev.body.porcentaje_senia, 50); assert.equal(prev.body.monto_senia, 12500); assert.equal(prev.body.saldo_restante, 12500);
  const nueva = (await reservar(902, f, 'F5', 2)).body.reserva;
  assert.equal(nueva.monto_senia, 12500); assert.equal(nueva.saldo_restante, 12500); assert.equal(nueva.porcentaje_senia, 50);

  // La reserva anterior conserva sus montos
  const mias = (await call('GET', '/api/reservas/mias', null, await sesion(901))).body.reservas;
  assert.equal(mias[0].monto_senia, 5000); assert.equal(mias[0].saldo_restante, 20000); assert.equal(mias[0].porcentaje_senia, 20);

  // Se puede guardar solo el porcentaje sin tocar la dirección (y viceversa)
  await call('PUT', '/api/admin/configuracion', { direccion: 'Calle 123' }, ad);
  const c = (await call('GET', '/api/configuracion')).body;
  assert.equal(c.direccion, 'Calle 123'); assert.equal(c.porcentaje_senia, 50);
  assert.equal((await call('PUT', '/api/admin/configuracion', { porcentaje_senia: '100' }, ad)).body.porcentaje_senia, 100);
});

test('páginas legales estáticas y enlaces en el footer del inicio', () => {
  const fs = require('fs'), path = require('path');
  const leer = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  assert.match(leer('privacidad.html'), /Google Calendar/);
  assert.match(leer('terminos.html'), /no es reembolsable/);
  assert.match(leer('terminos.html'), /data-senia/);
  const home = leer('index.html');
  assert.match(home, /href="\/privacidad\.html"/); assert.match(home, /href="\/terminos\.html"/);
});
