const router = require('express').Router();
const { db } = require('../db');
const R = require('../reservas');
const mp = require('../mp');
const { requerirLogin } = require('../auth');
const { wrap, HttpError } = require('../util');
const { limpiarCliente, limpiarContactoAlt } = require('../validar');

const publica = (r) => ({
  id: r.id, fecha: r.fecha, hora_inicio: r.hora_inicio, hora_fin: r.hora_fin, tipo: r.tipo, cancha: r.cancha,
  estado: r.estado, pasada: r.pasada,
  precio: r.precio, monto_total: r.monto_total, monto_senia: r.monto_senia, senia_abonada: r.senia_abonada,
  saldo_restante: r.saldo_restante, pagado_total: r.pagado_total,
  nombre: r.nombre, apellido: r.apellido, email: r.email, telefono: r.telefono,
  contacto_alt_nombre: r.contacto_alt_nombre, contacto_alt_telefono: r.contacto_alt_telefono,
});

/** Crea la reserva. Con Mercado Pago configurado queda pendiente_pago y devuelve la URL de pago. */
router.post('/', requerirLogin, wrap(async (req, res) => {
  const { tipo, fecha, id_horario, cancha_preferida } = req.body || {};
  const datos = limpiarCliente(req.body.cliente);
  const contactoAlt = limpiarContactoAlt(req.body.contacto_alt);

  // Integridad referencial: toda reserva pertenece a un usuario con sesión iniciada.
  const usuarioId = req.usuario.id;

  const pago = mp.habilitado();
  const r = R.crear({
    usuarioId, tipo: String(tipo), fecha: String(fecha), idHorario: Number(id_horario),
    canchaPreferida: cancha_preferida, pagoInmediato: !pago, contactoAlt,
  });
  // Los datos del formulario actualizan el perfil si cambiaron.
  db.prepare('UPDATE usuarios SET nombre=?, apellido=?, telefono=? WHERE id=?')
    .run(datos.nombre, datos.apellido, datos.telefono, usuarioId);

  if (!pago) return res.status(201).json({ reserva: publica(R.obtener(r.id)), pago: null });

  try {
    const pref = await mp.crearPreferencia({
      idReserva: r.id, concepto: 'senia', monto: r.monto_senia, cliente: datos, expiraEn: r.expira_en,
      titulo: `Seña ${R.PORCENTAJE_SENIA}% - Cancha ${r.cancha} - ${r.fecha} ${r.hora_inicio}`,
    });
    R.registrarPreferencia(r.id, 'senia', r.monto_senia, pref.id);
    res.status(201).json({ reserva: publica(R.obtener(r.id)), pago: { url: pref.url } });
  } catch (e) {
    console.error(e);
    R.cancelar(r.id);
    throw new HttpError(502, 'No se pudo iniciar el pago con Mercado Pago. Intentá nuevamente.');
  }
}));

router.get('/mias', requerirLogin, (req, res) => res.json({ reservas: R.deUsuario(req.usuario.id).map(publica) }));

function propia(req) {
  const r = R.obtener(Number(req.params.id));
  if (!r || r.id_usuario !== req.usuario.id) throw new HttpError(404, 'Reserva inexistente');
  return r;
}

// Cancelar: libera el turno. La seña abonada no se devuelve.
router.post('/:id/cancelar', requerirLogin, wrap((req, res) => {
  const r = propia(req);
  if (r.estado !== 'cancelada' && r.pasada) throw new HttpError(400, 'El turno ya comenzó o pasó; no se puede cancelar');
  res.json({ reserva: publica(R.cancelar(r.id)) });
}));

// Pagar el saldo restante (80%). Simulado en local; con Mercado Pago devuelve la URL de pago.
router.post('/:id/pagar-saldo', requerirLogin, wrap(async (req, res) => {
  const r = propia(req);
  if (r.estado !== 'confirmada') throw new HttpError(409, 'Solo se puede pagar el saldo de una reserva confirmada');
  if (r.pagado_total) throw new HttpError(409, 'La reserva ya está paga en su totalidad');

  if (!mp.habilitado()) {
    return res.json({ reserva: publica(R.registrarPago(r.id, 'saldo', { proveedor: 'simulado' })), pago: null });
  }
  try {
    const pref = await mp.crearPreferencia({
      idReserva: r.id, concepto: 'saldo', monto: r.saldo_restante, cliente: r,
      titulo: `Saldo ${100 - R.PORCENTAJE_SENIA}% - Cancha ${r.cancha} - ${r.fecha} ${r.hora_inicio}`,
    });
    R.registrarPreferencia(r.id, 'saldo', r.saldo_restante, pref.id);
    res.json({ reserva: publica(r), pago: { url: pref.url } });
  } catch (e) {
    console.error(e);
    throw new HttpError(502, 'No se pudo iniciar el pago con Mercado Pago. Intentá nuevamente.');
  }
}));

module.exports = router;
