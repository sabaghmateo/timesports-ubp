const router = require('express').Router();
const { db } = require('../db');
const R = require('../reservas');
const { wrap, HttpError, ahoraLocal } = require('../util');

router.get('/tipos', (_req, res) => {
  res.json({ tipos: db.prepare('SELECT codigo, nombre, precio FROM tipos_cancha ORDER BY codigo').all(), hoy: ahoraLocal().fecha });
});

router.get('/disponibilidad', wrap((req, res) => {
  const tipo = String(req.query.tipo || '');
  if (!['F5', 'F7', 'F9'].includes(tipo)) throw new HttpError(400, 'Tipo de cancha inválido');
  res.json({ horarios: R.disponibilidad(tipo, String(req.query.fecha || '')) });
}));

router.get('/previsualizar', wrap((req, res) => {
  const { tipo, fecha, horario } = req.query;
  res.json(R.previsualizar(String(tipo), String(fecha), Number(horario)));
}));

module.exports = router;
