const router = require('express').Router();
const R = require('../reservas');
const mp = require('../mp');
const { wrap, HttpError } = require('../util');

/** Consulta el pago en Mercado Pago (fuente de verdad) y actualiza la reserva. */
async function procesarPago(paymentId) {
  const p = await mp.obtenerPago(paymentId);
  const idReserva = Number(p.external_reference);
  const r = R.obtener(idReserva);
  if (!r) throw new HttpError(404, 'Reserva inexistente');
  if (p.status === 'approved') {
    if (Number(p.transaction_amount) < r.precio) throw new HttpError(400, 'Monto del pago inconsistente');
    return R.confirmarPago(idReserva, p.id);
  }
  if (['rejected', 'cancelled'].includes(p.status) && r.estado === 'pendiente_pago') return R.cancelar(idReserva);
  return r;
}

// Webhook (IPN / notificaciones): MP envía el id del pago; se verifica contra su API.
router.post('/webhook', wrap(async (req, res) => {
  const id = (req.body && req.body.data && req.body.data.id) || req.query['data.id'] || req.query.id;
  const tipo = (req.body && req.body.type) || req.query.type || req.query.topic;
  if (id && tipo === 'payment' && mp.habilitado()) {
    try { await procesarPago(id); } catch (e) { console.error('[MP webhook]', e.message); }
  }
  res.sendStatus(200);
}));

// Retorno del usuario desde Checkout Pro.
router.get('/verificar', wrap(async (req, res) => {
  const { payment_id, reserva } = req.query;
  let r = R.obtener(Number(reserva));
  if (!r) throw new HttpError(404, 'Reserva inexistente');
  if (payment_id && payment_id !== 'null' && mp.habilitado()) {
    const p = await mp.obtenerPago(String(payment_id));
    if (String(p.external_reference) !== String(r.id)) throw new HttpError(400, 'El pago no corresponde a la reserva');
    r = await procesarPago(payment_id);
  }
  res.json({ estado: r.estado, cancha: r.cancha, fecha: r.fecha, hora_inicio: r.hora_inicio, precio: r.precio });
}));

module.exports = router;
