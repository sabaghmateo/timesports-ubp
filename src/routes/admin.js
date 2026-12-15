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

// Google Calendar del complejo: el administrador conecta su cuenta (OAuth) desde el panel.
router.get('/google', wrap(async (_req, res) => res.json(await gcal.estadoAdmin())));
router.post('/google/sincronizar', wrap(async (req, res) => {
  const { desde, hasta } = req.body || {};
  for (const f of [desde, hasta]) if (f && !fechaValida(String(f))) throw new HttpError(400, 'Fecha inválida');
  if (desde && hasta && desde > hasta) throw new HttpError(400, 'El rango de fechas es inválido');
  if (!(await gcal.estadoAdmin()).conectado) throw new HttpError(409, 'Primero conectá la cuenta de Google del complejo');
  res.json(await gcal.sincronizarPeriodo(desde || null, hasta || null));
}));
router.post('/google/desconectar', wrap(async (_req, res) => { await gcal.desconectarAdmin(); res.json(await gcal.estadoAdmin()); }));

// Configuración del complejo (dirección y % de seña, cada uno opcional). La dirección se usa como ubicación de los eventos de Google Calendar (cliente y complejo).
router.put('/configuracion', wrap(async (req, res) => {
  const { direccion: d, porcentaje_senia: p } = req.body || {};
  if (d === undefined && p === undefined) throw new HttpError(400, 'Sin datos');
  let direccion, pct;
  if (d !== undefined) {
    if (typeof d !== 'string') throw new HttpError(400, 'Dirección inválida');
    direccion = d.replace(/\s+/g, ' ').trim();
    if (direccion.length > 200) throw new HttpError(400, 'La dirección no puede superar los 200 caracteres');
  }
  if (p !== undefined) {
    pct = typeof p === 'string' && /^\d+$/.test(p.trim()) ? Number(p) : p;
    if (!Number.isInteger(pct) || pct < 1 || pct > 100) throw new HttpError(400, 'El porcentaje de seña debe ser un número entero entre 1 y 100');
  }
  const guardar = db.prepare(`INSERT INTO configuracion_complejo (clave, valor) VALUES (?, ?)
                              ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor`);
  if (direccion !== undefined) await guardar.run('direccion', direccion);
  if (pct !== undefined) await guardar.run('porcentaje_senia', String(pct));   // solo rige para reservas nuevas
  res.json({ nombre: process.env.COMPLEJO_NOMBRE || 'Timesports', direccion: await gcal.direccion(), porcentaje_senia: await R.porcentajeSenia() });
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

// Las reservas solo las cancela el cliente (POST /api/reservas/:id/cancelar). El administrador únicamente las consulta.

module.exports = router;
