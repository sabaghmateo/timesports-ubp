const router = require('express').Router();
const R = require('../reservas');
const mp = require('../mp');
const { wrap, HttpError } = require('../util');

/**
 * Consulta el pago en Mercado Pago (fuente de verdad), valida referencia y monto y
 * lo registra como seña o saldo según el external_reference.
 */
async function procesarPago(paymentId) {
  const p = await mp.obtenerPago(paymentId);
  const ref = mp.parsearReferencia(p.external_reference);
  if (!ref) throw new HttpError(400, 'Referencia de pago inválida');
  const r = await R.obtener(ref.idReserva);
  if (!r) throw new HttpError(404, 'Reserva inexistente');
  const esperado = ref.concepto === 'senia' ? r.monto_senia : r.precio - r.monto_senia;

  if (p.status === 'approved') {
    if (Number(p.transaction_amount) < esperado) throw new HttpError(400, 'Monto del pago inconsistente');
    return R.registrarPago(ref.idReserva, ref.concepto, { proveedor: 'mercadopago', mpPaymentId: String(p.id), monto: esperado });
  }
  // Seña rechazada/cancelada: se libera el turno retenido. Un saldo rechazado no cambia nada.
  if (['rejected', 'cancelled'].includes(p.status) && ref.concepto === 'senia' && r.estado === 'pendiente_pago')
    return await R.cancelar(ref.idReserva, 'pago_rechazado');
  return r;
}

// Webhook (notificaciones): MP envía el id del pago; se verifica contra su API.
router.post('/webhook', wrap(async (req, res) => {
  const id = (req.body && req.body.data && req.body.data.id) || req.query['data.id'] || req.query.id;
  const tipo = (req.body && req.body.type) || req.query.type || req.query.topic;
  if (id && tipo === 'payment' && mp.habilitado()) {
    try { await procesarPago(id); } catch (e) { console.error('[MP webhook]', e.message); }
  }
  res.sendStatus(200);
}));

// Retorno del usuario desde Checkout Pro. `reserva` llega como external_reference ("12:senia").
router.get('/verificar', wrap(async (req, res) => {
  const { payment_id } = req.query;
  const ref = mp.parsearReferencia(req.query.reserva);
  if (!ref) throw new HttpError(400, 'Referencia inválida');
  let r = await R.obtener(ref.idReserva);
  if (!r) throw new HttpError(404, 'Reserva inexistente');
  if (payment_id && payment_id !== 'null' && mp.habilitado()) {
    const p = await mp.obtenerPago(String(payment_id));
    if (String(p.external_reference) !== String(req.query.reserva)) throw new HttpError(400, 'El pago no corresponde a la reserva');
    r = await procesarPago(payment_id);
  }
  res.json({
    id: r.id, concepto: ref.concepto, estado: r.estado, pagado_total: r.pagado_total, cancha: r.cancha, fecha: r.fecha,
    hora_inicio: r.hora_inicio, monto_total: r.monto_total, monto_senia: r.monto_senia, saldo_restante: r.saldo_restante,
  });
}));

module.exports = router;
