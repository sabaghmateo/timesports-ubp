const router = require('express').Router();
const { db } = require('../db');
const R = require('../reservas');
const { wrap, HttpError, ahoraLocal } = require('../util');

router.get('/tipos', wrap(async (_req, res) => {
  res.json({ tipos: await db.prepare('SELECT codigo, nombre, precio FROM tipos_cancha ORDER BY codigo').all(), hoy: ahoraLocal().fecha });
}));

router.get('/disponibilidad', wrap(async (req, res) => {
  const tipo = String(req.query.tipo || '');
  if (!['F5', 'F7', 'F9'].includes(tipo)) throw new HttpError(400, 'Tipo de cancha inválido');
  res.json({ horarios: await R.disponibilidad(tipo, String(req.query.fecha || '')) });
}));

router.get('/previsualizar', wrap(async (req, res) => {
  const { tipo, fecha, horario } = req.query;
  res.json(await R.previsualizar(String(tipo), String(fecha), Number(horario)));
}));

// Datos públicos del complejo (dirección y % de seña los edita el administrador desde su panel).
router.get('/configuracion', wrap(async (_req, res) =>
  res.json({ nombre: process.env.COMPLEJO_NOMBRE || 'Timesports', direccion: await require('../gcal').direccion(), porcentaje_senia: await R.porcentajeSenia() })));

module.exports = router;
