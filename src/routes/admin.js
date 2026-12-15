const router = require('express').Router();
const { db } = require('../db');
const R = require('../reservas');
const { requerirAdmin } = require('../auth');
const { wrap, HttpError, ahoraLocal, fechaValida } = require('../util');
const gcal = require('../gcal');
const { estadisticas } = require('../estadisticas');

router.use(requerirAdmin);

router.get('/grilla', wrap(async (req, res) => res.json(await R.grilla(String(req.query.fecha || ahoraLocal().fecha)))));

router.get('/estadisticas', wrap(async (_req, res) => res.json(await estadisticas())));

// Google Calendar del complejo (Service Account). Sin credenciales: habilitado = false.
router.get('/google', (_req, res) => res.json({ habilitado: gcal.adminHabilitado() }));
router.post('/google/sincronizar', wrap(async (req, res) => {
  if (!gcal.adminHabilitado()) throw new HttpError(503, 'Google Calendar no está configurado');
  const fecha = String((req.body && req.body.fecha) || ahoraLocal().fecha);
  if (!fechaValida(fecha)) throw new HttpError(400, 'Fecha inválida');
  res.json(await gcal.sincronizarDia(fecha));
}));

router.get('/precios', wrap(async (_req, res) =>
  res.json({ tipos: await db.prepare('SELECT codigo, nombre, precio FROM tipos_cancha ORDER BY codigo').all() })));

// Solo afecta reservas futuras: las existentes conservan el precio histórico.
router.put('/precios', wrap(async (req, res) => {
  const upd = db.prepare('UPDATE tipos_cancha SET precio = ? WHERE codigo = ?');
  const entradas = Object.entries(req.body || {});
  if (!entradas.length) throw new HttpError(400, 'Sin datos');
  for (const [codigo, v] of entradas) {
    const precio = Number(v);
    if (!['F5', 'F7', 'F9'].includes(codigo) || !Number.isInteger(precio) || precio < 0 || precio > 10000000)
      throw new HttpError(400, `Precio inválido para ${codigo}`);
    await upd.run(precio, codigo);
  }
  res.json({ tipos: await db.prepare('SELECT codigo, nombre, precio FROM tipos_cancha ORDER BY codigo').all() });
}));

router.post('/reservas/:id/cancelar', wrap(async (req, res) => {
  const r = await R.cancelar(Number(req.params.id));
  res.json({ ok: true, estado: r.estado });
}));

module.exports = router;
