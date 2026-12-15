const router = require('express').Router();
const { db } = require('../db');
const R = require('../reservas');
const mp = require('../mp');
const { requerirLogin } = require('../auth');
const { wrap, HttpError } = require('../util');
const { limpiarCliente, limpiarContactoAlt } = require('../validar');
const gcal = require('../gcal');

const publica = async (r) => ({
  id: r.id, fecha: r.fecha, hora_inicio: r.hora_inicio, hora_fin: r.hora_fin, tipo: r.tipo, cancha: r.cancha,
  estado: r.estado, pasada: r.pasada,
  // Plazos: la seña vence en expira_en (solo pendiente_pago); el saldo online puede pagarse hasta limite_saldo.
  expira_en: r.estado === 'pendiente_pago' ? r.expira_en : null, limite_saldo: r.limite_saldo, saldo_vencido: r.saldo_vencido,
  porcentaje_senia: r.porcentaje_senia, precio: r.precio, monto_total: r.monto_total, monto_senia: r.monto_senia, senia_abonada: r.senia_abonada,
  saldo_restante: r.saldo_restante, pagado_total: r.pagado_total,
  nombre: r.nombre, apellido: r.apellido, email: r.email, telefono: r.telefono,
  contacto_alt_nombre: r.contacto_alt_nombre, contacto_alt_telefono: r.contacto_alt_telefono,
  // Google Calendar: enlace de respaldo (sin credenciales) y si ya está sincronizada con su calendario.
  calendar_link: r.estado === 'confirmada' && !r.pasada ? await gcal.enlaceCalendar(r) : null,
  en_google_calendar: !!r.google_event_id,
});

/** Crea la reserva. Con Mercado Pago configurado queda pendiente_pago y devuelve la URL de pago. */
router.post('/', requerirLogin, wrap(async (req, res) => {
  const { tipo, fecha, id_horario, cancha_preferida } = req.body || {};
  const datos = limpiarCliente(req.body.cliente);
  const contactoAlt = limpiarContactoAlt(req.body.contacto_alt);

  // Integridad referencial: toda reserva pertenece a un usuario con sesión iniciada.
  const usuarioId = req.usuario.id;

  const pago = mp.habilitado();
  const r = await R.crear({
    usuarioId, tipo: String(tipo), fecha: String(fecha), idHorario: Number(id_horario),
    canchaPreferida: cancha_preferida, pagoInmediato: !pago, contactoAlt,
  });
  // Los datos del formulario actualizan el perfil si cambiaron.
  await db.prepare('UPDATE usuarios SET nombre=?, apellido=?, telefono=? WHERE id=?')
    .run(datos.nombre, datos.apellido, datos.telefono, usuarioId);

  if (!pago) return res.status(201).json({ reserva: await publica(await R.obtener(r.id)), pago: null });

  try {
    const pref = await mp.crearPreferencia({
      idReserva: r.id, concepto: 'senia', monto: r.monto_senia, cliente: datos, expiraEn: r.expira_en,
      titulo: `Seña ${r.porcentaje_senia}% - Cancha ${r.cancha} - ${r.fecha} ${r.hora_inicio}`,
    });
    await R.registrarPreferencia(r.id, 'senia', r.monto_senia, pref.id);
    res.status(201).json({ reserva: await publica(await R.obtener(r.id)), pago: { url: pref.url } });
  } catch (e) {
    console.error(e);
    await R.cancelar(r.id, 'error_pago');
    throw new HttpError(502, 'No se pudo iniciar el pago con Mercado Pago. Intentá nuevamente.');
  }
}));

router.get('/mias', requerirLogin, wrap(async (req, res) => res.json({ reservas: await Promise.all((await R.deUsuario(req.usuario.id)).map(publica)) })));

async function propia(req) {
  const r = await R.obtener(Number(req.params.id));
  if (!r || r.id_usuario !== req.usuario.id) throw new HttpError(404, 'Reserva inexistente');
  return r;
}

// Cancelar: libera el turno. La seña abonada no se devuelve.
router.post('/:id/cancelar', requerirLogin, wrap(async (req, res) => {
  const r = await propia(req);
  if (r.estado !== 'cancelada' && r.pasada) throw new HttpError(400, 'El turno ya comenzó o pasó; no se puede cancelar');
  res.json({ reserva: await publica(await R.cancelar(r.id)) });
}));

// Agregar la reserva confirmada al Google Calendar del cliente.
//  - Con OAuth configurado y cuenta vinculada: crea el evento y guarda google_event_id.
//  - Con OAuth configurado y sin vincular: devuelve la URL para vincular la cuenta.
//  - Sin credenciales: devuelve solo el enlace de respaldo.
router.post('/:id/calendario', requerirLogin, wrap(async (req, res) => {
  const r = await propia(req);
  if (r.estado !== 'confirmada' || r.pasada) throw new HttpError(409, 'Solo se pueden agendar reservas confirmadas y futuras');
  const link = await gcal.enlaceCalendar(r);
  if (!gcal.usuarioHabilitado()) return res.json({ modo: 'enlace', link });
  if (!(await gcal.vinculado(req.usuario.id))) return res.json({ modo: 'vincular', url: `/api/google/conectar?reserva=${r.id}`, link });
  try {
    await gcal.crearEventoCliente(r.id);
    res.json({ modo: 'agendado', link, reserva: await publica(await R.obtener(r.id)) });
  } catch (e) {
    console.error('[gcal]', e.message);
    res.json({ modo: 'enlace', link, aviso: 'No pudimos usar tu cuenta de Google; usá el enlace para agregarla manualmente.' });
  }
}));

// Pagar el saldo restante. Simulado en local; con Mercado Pago devuelve la URL de pago.
router.post('/:id/pagar-saldo', requerirLogin, wrap(async (req, res) => {
  const r = await propia(req);
  if (r.estado !== 'confirmada') throw new HttpError(409, 'Solo se puede pagar el saldo de una reserva confirmada');
  if (r.pagado_total) throw new HttpError(409, 'La reserva ya está paga en su totalidad');
  // Regla de negocio: el saldo se abona online hasta 2 horas antes del turno.
  if (r.saldo_vencido)
    throw new HttpError(409, `El plazo para pagar el saldo online venció (${R.horasLimiteSaldo()} h antes del turno).`);

  if (!mp.habilitado()) {
    return res.json({ reserva: await publica(await R.registrarPago(r.id, 'saldo', { proveedor: 'simulado' })), pago: null });
  }
  try {
    const pref = await mp.crearPreferencia({
      idReserva: r.id, concepto: 'saldo', monto: r.saldo_restante, cliente: r,
      titulo: `Saldo ${100 - r.porcentaje_senia}% - Cancha ${r.cancha} - ${r.fecha} ${r.hora_inicio}`,
      expiraEn: r.limite_saldo,   // Mercado Pago tampoco acepta el pago pasado el límite
    });
    await R.registrarPreferencia(r.id, 'saldo', r.saldo_restante, pref.id);
    res.json({ reserva: await publica(r), pago: { url: pref.url } });
  } catch (e) {
    console.error(e);
    throw new HttpError(502, 'No se pudo iniciar el pago con Mercado Pago. Intentá nuevamente.');
  }
}));

module.exports = router;
