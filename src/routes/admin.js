const router = require('express').Router();
const { db } = require('../db');
const R = require('../reservas');
const { requerirAdmin } = require('../auth');
const { wrap, HttpError, ahoraLocal } = require('../util');

router.use(requerirAdmin);

router.get('/grilla', wrap((req, res) => res.json(R.grilla(String(req.query.fecha || ahoraLocal().fecha)))));

router.get('/precios', (_req, res) =>
  res.json({ tipos: db.prepare('SELECT codigo, nombre, precio FROM tipos_cancha ORDER BY codigo').all() }));

// Solo afecta reservas futuras: las existentes conservan el precio histórico.
router.put('/precios', wrap((req, res) => {
  const upd = db.prepare('UPDATE tipos_cancha SET precio = ? WHERE codigo = ?');
  const entradas = Object.entries(req.body || {});
  if (!entradas.length) throw new HttpError(400, 'Sin datos');
  for (const [codigo, v] of entradas) {
    const precio = Number(v);
    if (!['F5', 'F7', 'F9'].includes(codigo) || !Number.isInteger(precio) || precio < 0 || precio > 10000000)
      throw new HttpError(400, `Precio inválido para ${codigo}`);
    upd.run(precio, codigo);
  }
  res.json({ tipos: db.prepare('SELECT codigo, nombre, precio FROM tipos_cancha ORDER BY codigo').all() });
}));

router.post('/reservas/:id/cancelar', wrap((req, res) => {
  const r = R.cancelar(Number(req.params.id));
  res.json({ ok: true, estado: r.estado });
}));

module.exports = router;
