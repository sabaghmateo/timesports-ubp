const { db, tx, fueraDeTx } = require('./db');
const { ahoraLocal, fechaValida, turnoPasado, epochLocal, idValido, HttpError } = require('./util');
const gcal = require('./gcal');

const PORCENTAJE_SENIA_DEFECTO = 20;
/** % de seña vigente (configuracion_complejo.porcentaje_senia, editable por el administrador). */
async function porcentajeSenia() {
  const f = await db.prepare("SELECT valor FROM configuracion_complejo WHERE clave = 'porcentaje_senia'").get();
  const n = f ? Number(f.valor) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 100 ? n : PORCENTAJE_SENIA_DEFECTO;
}
const calcSenia = (total, pct) => Math.round((total * pct) / 100);
/** % con el que se creó una reserva (derivado de sus montos guardados: no cambia si el administrador lo modifica después). */
const porcentajeDe = (r) => (r.precio > 0 ? Math.round((r.monto_senia * 100) / r.precio) : PORCENTAJE_SENIA_DEFECTO);

// Reglas de pago (configurables por entorno):
//  - La seña debe acreditarse dentro de MINUTOS_RETENCION (15) desde que se inicia la reserva; si no, el turno se libera.
//  - El saldo restante puede abonarse online hasta HORAS_LIMITE_SALDO (2) horas antes del inicio del turno.
const minutosRetencion = () => Number(process.env.MINUTOS_RETENCION) || 15;
const horasLimiteSaldo = () => Number(process.env.HORAS_LIMITE_SALDO) || 2;
/** Instante límite (epoch ms) para pagar el saldo de un turno. */
const limiteSaldo = (fecha, horaInicio) => epochLocal(fecha, horaInicio) - horasLimiteSaldo() * 3600000;

const ACTIVA = `(r.estado = 'confirmada' OR (r.estado = 'pendiente_pago' AND r.expira_en > ?))`;

/** Cancela las reservas pendientes cuyo plazo de pago venció (libera el turno). */
async function liberarVencidas() {
  const { rows } = await db.prepare(`UPDATE reservas SET estado = 'cancelada', motivo_cancelacion = 'vencimiento'
              WHERE estado = 'pendiente_pago' AND expira_en <= ? RETURNING id`).run(Date.now());
  // Google Calendar del complejo: el evento queda como "cancelado" (sin tocar la transacción en curso, si la hay).
  for (const { id } of rows) fueraDeTx(() => gcal.sincronizar(id));
}

async function precioDe(tipo) {
  const t = await db.prepare('SELECT precio FROM tipos_cancha WHERE codigo = ?').get(tipo);
  if (!t) throw new HttpError(400, 'Tipo de cancha inválido');
  return t.precio;
}

/** Horarios de un tipo/fecha con cantidad de canchas libres. */
async function disponibilidad(tipo, fecha) {
  if (!fechaValida(fecha)) throw new HttpError(400, 'Fecha inválida');
  await liberarVencidas();
  const rows = await db.prepare(`
    SELECT h.id, h.hora_inicio, h.hora_fin,
      (SELECT COUNT(*) FROM canchas c WHERE c.tipo = ? AND NOT EXISTS (
         SELECT 1 FROM reservas r WHERE r.id_cancha = c.id AND r.fecha = ? AND r.id_horario = h.id AND ${ACTIVA}
      )) AS libres
    FROM horarios h ORDER BY h.hora_inicio`).all(tipo, fecha, Date.now());
  return rows.map((h) => ({
    id: h.id, hora_inicio: h.hora_inicio, hora_fin: h.hora_fin, libres: h.libres,
    disponible: h.libres > 0 && !turnoPasado(fecha, h.hora_inicio),
  }));
}

function canchasLibres(tipo, fecha, idHorario) {
  return db.prepare(`
    SELECT c.id, c.codigo FROM canchas c
    WHERE c.tipo = ? AND NOT EXISTS (
      SELECT 1 FROM reservas r WHERE r.id_cancha = c.id AND r.fecha = ? AND r.id_horario = ? AND ${ACTIVA})
    ORDER BY c.letra`).all(tipo, fecha, idHorario, Date.now());
}

async function validarTurno(tipo, fecha, idHorario) {
  if (!['F5', 'F7', 'F9'].includes(tipo)) throw new HttpError(400, 'Tipo de cancha inválido');
  if (!fechaValida(fecha)) throw new HttpError(400, 'Fecha inválida');
  const h = idValido(idHorario) && await db.prepare('SELECT * FROM horarios WHERE id = ?').get(idHorario);
  if (!h) throw new HttpError(400, 'Horario inválido');
  if (turnoPasado(fecha, h.hora_inicio)) throw new HttpError(400, 'No se puede reservar un turno pasado');
  return h;
}

/** Vista previa: qué cancha se asignaría hoy, cómo se divide el pago y los plazos que rigen la reserva. */
async function previsualizar(tipo, fecha, idHorario) {
  const h = await validarTurno(tipo, fecha, idHorario);
  await liberarVencidas();
  const libres = await canchasLibres(tipo, fecha, h.id);
  if (!libres.length) throw new HttpError(409, 'Ese horario ya no está disponible');
  const precio = await precioDe(tipo);
  const pct = await porcentajeSenia();
  const senia = calcSenia(precio, pct);
  return {
    cancha: libres[0].codigo, precio, horario: h,
    porcentaje_senia: pct, monto_senia: senia, saldo_restante: precio - senia,
    minutos_retencion: minutosRetencion(), horas_limite_saldo: horasLimiteSaldo(), limite_saldo: limiteSaldo(fecha, h.hora_inicio),
  };
}

function registrarPagoTx(idReserva, concepto, monto, { estado, proveedor, mpPaymentId = null, mpPreferenceId = null }) {
  return db.prepare(`INSERT INTO pagos (id_reserva, concepto, monto, estado, proveedor, mp_payment_id, mp_preference_id)
                     VALUES (?,?,?,?,?,?,?)`).run(idReserva, concepto, monto, estado, proveedor, mpPaymentId, mpPreferenceId);
}

/**
 * Crea la reserva de forma atómica.
 * pagoInmediato (modo simulado): la seña se da por aprobada y la reserva queda confirmada.
 * Si no, queda pendiente_pago hasta que Mercado Pago apruebe la seña (plazo: MINUTOS_RETENCION).
 */
async function crear({ usuarioId, tipo, fecha, idHorario, canchaPreferida, pagoInmediato, contactoAlt = {} }) {
  const h = await validarTurno(tipo, fecha, idHorario);
  const minutos = minutosRetencion();
  await liberarVencidas();   // fuera de la transacción: así los eventos de Google se actualizan con datos ya confirmados
  const reserva = await tx(async () => {
    await liberarVencidas();
    const libres = await canchasLibres(tipo, fecha, h.id);
    if (!libres.length) throw new HttpError(409, 'Ese horario se acaba de ocupar. Elegí otro.');
    const cancha = libres.find((c) => c.codigo === canchaPreferida) || libres[0];
    const precio = await precioDe(tipo);
    const senia = calcSenia(precio, await porcentajeSenia());
    const estado = pagoInmediato ? 'confirmada' : 'pendiente_pago';
    const expira = pagoInmediato ? null : Date.now() + minutos * 60000;
    const info = await db.prepare(`INSERT INTO reservas (id_usuario, id_cancha, id_horario, fecha, precio, monto_senia, pagado_total,
                               estado, expira_en, contacto_alt_nombre, contacto_alt_telefono)
                             VALUES (?,?,?,?,?,?,0,?,?,?,?) RETURNING id`)
      .get(usuarioId, cancha.id, h.id, fecha, precio, senia, estado, expira, contactoAlt.nombre || null, contactoAlt.telefono || null);
    if (pagoInmediato) await registrarPagoTx(info.id, 'senia', senia, { estado: 'aprobado', proveedor: 'simulado' });
    return obtener(info.id);
  });
  gcal.sincronizar(reserva.id);   // Google Calendar del complejo (sin bloquear)
  return reserva;
}

const SELECT_RESERVA = `
  SELECT r.id, r.fecha, r.precio, r.monto_senia, r.pagado_total, r.estado, r.expira_en, r.id_usuario, r.google_event_id,
         r.contacto_alt_nombre, r.contacto_alt_telefono,
         COALESCE((SELECT SUM(p.monto) FROM pagos p WHERE p.id_reserva = r.id AND p.concepto = 'senia' AND p.estado = 'aprobado'), 0) AS senia_abonada,
         COALESCE((SELECT SUM(p.monto) FROM pagos p WHERE p.id_reserva = r.id AND p.estado = 'aprobado'), 0) AS total_cobrado,
         c.codigo AS cancha, c.tipo, h.hora_inicio, h.hora_fin,
         u.nombre, u.apellido, u.email, u.telefono
  FROM reservas r
  JOIN canchas c ON c.id = r.id_cancha
  JOIN horarios h ON h.id = r.id_horario
  JOIN usuarios u ON u.id = r.id_usuario`;

/** Agrega los campos derivados de pago y los plazos a una fila de reserva. */
function conPago(r) {
  if (!r) return r;
  const pagadoTotal = !!r.pagado_total;
  const limite = limiteSaldo(r.fecha, r.hora_inicio);
  return {
    ...r,
    pagado_total: pagadoTotal,
    porcentaje_senia: porcentajeDe(r),
    monto_total: r.precio,
    saldo_restante: pagadoTotal ? 0 : r.precio - r.monto_senia,
    pasada: turnoPasado(r.fecha, r.hora_inicio),
    limite_saldo: limite,                                  // epoch ms: hasta cuándo se puede pagar el saldo online
    saldo_vencido: !pagadoTotal && Date.now() > limite,
  };
}

async function obtener(id) {
  if (!idValido(Number(id))) return undefined;
  return conPago(await db.prepare(SELECT_RESERVA + ' WHERE r.id = ?').get(Number(id)));
}
async function deUsuario(uid) {
  await liberarVencidas();   // una seña vencida deja de verse como "pendiente"
  return (await db.prepare(SELECT_RESERVA + ' WHERE r.id_usuario = ? ORDER BY r.fecha DESC, h.hora_inicio DESC').all(uid)).map(conPago);
}

/** Cancela la reserva. La seña abonada NO se devuelve (queda registrada en pagos). */
async function cancelar(id, motivo = 'cliente') {
  const antes = await obtener(id);
  const r = await tx(async () => {
    const r = await obtener(id);
    if (!r) throw new HttpError(404, 'Reserva inexistente');
    if (r.estado === 'cancelada') return r;
    await db.prepare(`UPDATE reservas SET estado = 'cancelada', expira_en = NULL, motivo_cancelacion = ? WHERE id = ?`).run(motivo, id);
    return obtener(id);
  });
  if (antes && antes.estado !== 'cancelada') gcal.sincronizar(id);   // cliente: se elimina el evento; complejo: queda como cancelado
  return r;
}

/**
 * Registra un pago aprobado (seña o saldo). Idempotente: si el concepto ya estaba
 * cobrado devuelve la reserva sin cambios (los webhooks pueden repetirse).
 * No aplica el límite de 2 h del saldo: un pago iniciado a tiempo en Mercado Pago debe acreditarse igual.
 */
async function registrarPago(idReserva, concepto, { proveedor = 'simulado', mpPaymentId = null, monto } = {}) {
  const antes = await obtener(idReserva);
  const r = await tx(async () => {
    const r = await obtener(idReserva);
    if (!r) throw new HttpError(404, 'Reserva inexistente');
    if (concepto === 'senia') {
      if (r.senia_abonada > 0) return r;
      // Si venció la retención y el turno ya lo tomó otro, el índice único rechaza la reactivación.
      try {
        await db.prepare(`UPDATE reservas SET estado = 'confirmada', expira_en = NULL WHERE id = ?`).run(idReserva);
      } catch {
        console.error(`[pagos] Seña aprobada pero el turno de la reserva ${idReserva} ya está ocupado. Requiere reembolso manual.`);
        throw new HttpError(409, 'El turno ya no está disponible; se requiere reembolso');
      }
      await registrarPagoTx(idReserva, 'senia', monto ?? r.monto_senia, { estado: 'aprobado', proveedor, mpPaymentId });
    } else if (concepto === 'saldo') {
      if (r.estado !== 'confirmada') throw new HttpError(409, 'Solo se puede pagar el saldo de una reserva confirmada');
      if (r.pagado_total) return r;
      await registrarPagoTx(idReserva, 'saldo', monto ?? r.saldo_restante, { estado: 'aprobado', proveedor, mpPaymentId });
      await db.prepare('UPDATE reservas SET pagado_total = 1 WHERE id = ?').run(idReserva);
    } else throw new HttpError(400, 'Concepto de pago inválido');
    return obtener(idReserva);
  });
  if (!antes || antes.estado !== r.estado || antes.pagado_total !== r.pagado_total) gcal.sincronizar(idReserva);   // seña o saldo pagados
  return r;
}

/** Guarda una preferencia de Mercado Pago pendiente (para conciliarla con el webhook). */
async function registrarPreferencia(idReserva, concepto, monto, mpPreferenceId) {
  await registrarPagoTx(idReserva, concepto, monto, { estado: 'pendiente', proveedor: 'mercadopago', mpPreferenceId });
}

/**
 * Dinero efectivamente ingresado en caja por una reserva: suma de sus pagos aprobados
 * (seña + saldo si ya se abonó). Se toma de la tabla `pagos`, no de un cálculo.
 */
const cobrado = (r) => r.total_cobrado;

/** Estado de pago para el panel (solo reservas confirmadas): 'senia' o 'total' (100%). */
const estadoPago = (r) => (r.pagado_total ? 'total' : 'senia');

async function grilla(fecha) {
  if (!fechaValida(fecha)) throw new HttpError(400, 'Fecha inválida');
  await liberarVencidas();
  const canchas = await db.prepare(`SELECT id, codigo, tipo FROM canchas
    ORDER BY CASE tipo WHEN 'F5' THEN 1 WHEN 'F7' THEN 2 ELSE 3 END, letra`).all();
  const horarios = await db.prepare('SELECT id, hora_inicio, hora_fin FROM horarios ORDER BY hora_inicio').all();
  const reservas = (await db.prepare(SELECT_RESERVA + ` WHERE r.fecha = ? AND r.estado = 'confirmada'`).all(fecha)).map(conPago);
  const porCelda = new Map(reservas.map((r) => [`${r.cancha}|${r.hora_inicio}`, r]));
  const celdas = {};
  const totales = Object.fromEntries(canchas.map((c) => [c.codigo, 0]));
  for (const r of reservas) totales[r.cancha] += cobrado(r);
  for (const c of canchas) for (const h of horarios) {
    const r = porCelda.get(`${c.codigo}|${h.hora_inicio}`);
    celdas[`${c.codigo}|${h.hora_inicio}`] = r
      ? {
          id: r.id, estado: r.estado, estado_pago: estadoPago(r), pagado_total: r.pagado_total,
          cancha: r.cancha, tipo: r.tipo, fecha: r.fecha, hora_inicio: r.hora_inicio, hora_fin: r.hora_fin,
          cliente: `${r.nombre} ${r.apellido}`, nombre: r.nombre, apellido: r.apellido, email: r.email, telefono: r.telefono,
          contacto_alt_nombre: r.contacto_alt_nombre, contacto_alt_telefono: r.contacto_alt_telefono,
          porcentaje_senia: r.porcentaje_senia, precio: r.precio, monto_total: r.monto_total, monto_senia: r.monto_senia,
          senia_abonada: r.senia_abonada, saldo_restante: r.saldo_restante, cobrado: cobrado(r),
        }
      : null;
  }
  return {
    fecha, canchas, horarios, celdas, totales,
    total_general: Object.values(totales).reduce((a, b) => a + b, 0),
    hoy: ahoraLocal().fecha,
  };
}

module.exports = {
  porcentajeSenia, porcentajeDe, calcSenia, disponibilidad, previsualizar, crear, obtener, deUsuario, cancelar,
  registrarPago, registrarPreferencia, grilla, precioDe, liberarVencidas, limiteSaldo, minutosRetencion, horasLimiteSaldo,
};
