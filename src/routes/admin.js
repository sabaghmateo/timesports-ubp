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

// Dirección del complejo: se usa como ubicación de los eventos de Google Calendar (cliente y complejo).
router.put('/configuracion', wrap(async (req, res) => {
  const d = (req.body || {}).direccion;
  if (typeof d !== 'string') throw new HttpError(400, 'Dirección inválida');
  const direccion = d.replace(/\s+/g, ' ').trim();
  if (direccion.length > 200) throw new HttpError(400, 'La dirección no puede superar los 200 caracteres');
  await db.prepare(`INSERT INTO configuracion_complejo (clave, valor) VALUES ('direccion', ?)
                    ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor`).run(direccion);
  res.json({ nombre: process.env.COMPLEJO_NOMBRE || 'Timesports', direccion: await gcal.direccion() });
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
