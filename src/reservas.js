const { db, tx } = require('./db');
const { ahoraLocal, fechaValida, turnoPasado, HttpError } = require('./util');

const PORCENTAJE_SENIA = 20; // % del total que se abona al reservar; el resto es saldo
const calcSenia = (total) => Math.round((total * PORCENTAJE_SENIA) / 100);

const ACTIVA = `(r.estado = 'confirmada' OR (r.estado = 'pendiente_pago' AND r.expira_en > ?))`;

/** Cancela las reservas pendientes cuyo plazo de pago venció (libera el turno). */
function liberarVencidas() {
  db.prepare(`UPDATE reservas SET estado = 'cancelada'
              WHERE estado = 'pendiente_pago' AND expira_en <= ?`).run(Date.now());
}

function precioDe(tipo) {
  const t = db.prepare('SELECT precio FROM tipos_cancha WHERE codigo = ?').get(tipo);
  if (!t) throw new HttpError(400, 'Tipo de cancha inválido');
  return t.precio;
}

/** Horarios de un tipo/fecha con cantidad de canchas libres. */
function disponibilidad(tipo, fecha) {
  if (!fechaValida(fecha)) throw new HttpError(400, 'Fecha inválida');
  liberarVencidas();
  const rows = db.prepare(`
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

function validarTurno(tipo, fecha, idHorario) {
  if (!['F5', 'F7', 'F9'].includes(tipo)) throw new HttpError(400, 'Tipo de cancha inválido');
  if (!fechaValida(fecha)) throw new HttpError(400, 'Fecha inválida');
  const h = db.prepare('SELECT * FROM horarios WHERE id = ?').get(idHorario);
  if (!h) throw new HttpError(400, 'Horario inválido');
  if (turnoPasado(fecha, h.hora_inicio)) throw new HttpError(400, 'No se puede reservar un turno pasado');
  return h;
}

/** Vista previa: qué cancha se asignaría hoy y cómo se divide el pago. */
function previsualizar(tipo, fecha, idHorario) {
  const h = validarTurno(tipo, fecha, idHorario);
  liberarVencidas();
  const libres = canchasLibres(tipo, fecha, h.id);
  if (!libres.length) throw new HttpError(409, 'Ese horario ya no está disponible');
  const precio = precioDe(tipo);
  const senia = calcSenia(precio);
  return {
    cancha: libres[0].codigo, precio, horario: h,
    porcentaje_senia: PORCENTAJE_SENIA, monto_senia: senia, saldo_restante: precio - senia,
  };
}

function registrarPagoTx(idReserva, concepto, monto, { estado, proveedor, mpPaymentId = null, mpPreferenceId = null }) {
  return db.prepare(`INSERT INTO pagos (id_reserva, concepto, monto, estado, proveedor, mp_payment_id, mp_preference_id)
                     VALUES (?,?,?,?,?,?,?)`).run(idReserva, concepto, monto, estado, proveedor, mpPaymentId, mpPreferenceId);
}

/**
 * Crea la reserva de forma atómica.
 * pagoInmediato (modo simulado): la seña se da por aprobada y la reserva queda confirmada.
 * Si no, queda pendiente_pago hasta que Mercado Pago apruebe la seña.
 */
function crear({ usuarioId, tipo, fecha, idHorario, canchaPreferida, pagoInmediato, contactoAlt = {} }) {
  const h = validarTurno(tipo, fecha, idHorario);
  const minutos = Number(process.env.MINUTOS_RETENCION) || 15;
  return tx(() => {
    liberarVencidas();
    const libres = canchasLibres(tipo, fecha, h.id);
    if (!libres.length) throw new HttpError(409, 'Ese horario se acaba de ocupar. Elegí otro.');
    const cancha = libres.find((c) => c.codigo === canchaPreferida) || libres[0];
    const precio = precioDe(tipo);
    const senia = calcSenia(precio);
    const estado = pagoInmediato ? 'confirmada' : 'pendiente_pago';
    const expira = pagoInmediato ? null : Date.now() + minutos * 60000;
    const info = db.prepare(`INSERT INTO reservas (id_usuario, id_cancha, id_horario, fecha, precio, monto_senia, pagado_total,
                               estado, expira_en, contacto_alt_nombre, contacto_alt_telefono)
                             VALUES (?,?,?,?,?,?,0,?,?,?,?)`)
      .run(usuarioId, cancha.id, h.id, fecha, precio, senia, estado, expira, contactoAlt.nombre || null, contactoAlt.telefono || null);
    const id = Number(info.lastInsertRowid);
    if (pagoInmediato) registrarPagoTx(id, 'senia', senia, { estado: 'aprobado', proveedor: 'simulado' });
    return obtener(id);
  });
}

const SELECT_RESERVA = `
  SELECT r.id, r.fecha, r.precio, r.monto_senia, r.pagado_total, r.estado, r.expira_en, r.id_usuario,
         r.contacto_alt_nombre, r.contacto_alt_telefono,
         COALESCE((SELECT SUM(p.monto) FROM pagos p WHERE p.id_reserva = r.id AND p.concepto = 'senia' AND p.estado = 'aprobado'), 0) AS senia_abonada,
         COALESCE((SELECT SUM(p.monto) FROM pagos p WHERE p.id_reserva = r.id AND p.estado = 'aprobado'), 0) AS total_cobrado,
         c.codigo AS cancha, c.tipo, h.hora_inicio, h.hora_fin,
         u.nombre, u.apellido, u.email, u.telefono
  FROM reservas r
  JOIN canchas c ON c.id = r.id_cancha
  JOIN horarios h ON h.id = r.id_horario
  JOIN usuarios u ON u.id = r.id_usuario`;

/** Agrega los campos derivados de pago a una fila de reserva. */
function conPago(r) {
  if (!r) return r;
  const pagadoTotal = !!r.pagado_total;
  return {
    ...r,
    pagado_total: pagadoTotal,
    monto_total: r.precio,
    saldo_restante: pagadoTotal ? 0 : r.precio - r.monto_senia,
    pasada: turnoPasado(r.fecha, r.hora_inicio),
  };
}

const obtener = (id) => conPago(db.prepare(SELECT_RESERVA + ' WHERE r.id = ?').get(id));
const deUsuario = (uid) =>
  db.prepare(SELECT_RESERVA + ' WHERE r.id_usuario = ? ORDER BY r.fecha DESC, h.hora_inicio DESC').all(uid).map(conPago);

/** Cancela la reserva. La seña abonada NO se devuelve (queda registrada en pagos). */
function cancelar(id) {
  return tx(() => {
    const r = obtener(id);
    if (!r) throw new HttpError(404, 'Reserva inexistente');
    if (r.estado === 'cancelada') return r;
    db.prepare(`UPDATE reservas SET estado = 'cancelada', expira_en = NULL WHERE id = ?`).run(id);
    return obtener(id);
  });
}

/**
 * Registra un pago aprobado (seña o saldo). Idempotente: si el concepto ya estaba
 * cobrado devuelve la reserva sin cambios (los webhooks pueden repetirse).
 */
function registrarPago(idReserva, concepto, { proveedor = 'simulado', mpPaymentId = null, monto } = {}) {
  return tx(() => {
    const r = obtener(idReserva);
    if (!r) throw new HttpError(404, 'Reserva inexistente');
    if (concepto === 'senia') {
      if (r.senia_abonada > 0) return r;
      // Si venció la retención y el turno ya lo tomó otro, el índice único rechaza la reactivación.
      try {
        db.prepare(`UPDATE reservas SET estado = 'confirmada', expira_en = NULL WHERE id = ?`).run(idReserva);
      } catch {
        console.error(`[pagos] Seña aprobada pero el turno de la reserva ${idReserva} ya está ocupado. Requiere reembolso manual.`);
        throw new HttpError(409, 'El turno ya no está disponible; se requiere reembolso');
      }
      registrarPagoTx(idReserva, 'senia', monto ?? r.monto_senia, { estado: 'aprobado', proveedor, mpPaymentId });
    } else if (concepto === 'saldo') {
      if (r.estado !== 'confirmada') throw new HttpError(409, 'Solo se puede pagar el saldo de una reserva confirmada');
      if (r.pagado_total) return r;
      registrarPagoTx(idReserva, 'saldo', monto ?? r.saldo_restante, { estado: 'aprobado', proveedor, mpPaymentId });
      db.prepare('UPDATE reservas SET pagado_total = 1 WHERE id = ?').run(idReserva);
    } else throw new HttpError(400, 'Concepto de pago inválido');
    return obtener(idReserva);
  });
}

/** Guarda una preferencia de Mercado Pago pendiente (para conciliarla con el webhook). */
function registrarPreferencia(idReserva, concepto, monto, mpPreferenceId) {
  registrarPagoTx(idReserva, concepto, monto, { estado: 'pendiente', proveedor: 'mercadopago', mpPreferenceId });
}

/**
 * Dinero efectivamente ingresado en caja por una reserva: suma de sus pagos aprobados
 * (seña 20% + saldo 80% si ya se abonó). Se toma de la tabla `pagos`, no de un cálculo.
 */
const cobrado = (r) => r.total_cobrado;

/** Estado de pago para el panel: 'pendiente' (sin seña), 'senia' (20%) o 'total' (100%). */
const estadoPago = (r) => (r.pagado_total ? 'total' : r.senia_abonada > 0 ? 'senia' : 'pendiente');

function grilla(fecha) {
  if (!fechaValida(fecha)) throw new HttpError(400, 'Fecha inválida');
  liberarVencidas();
  const canchas = db.prepare(`SELECT id, codigo, tipo FROM canchas
    ORDER BY CASE tipo WHEN 'F5' THEN 1 WHEN 'F7' THEN 2 ELSE 3 END, letra`).all();
  const horarios = db.prepare('SELECT id, hora_inicio, hora_fin FROM horarios ORDER BY hora_inicio').all();
  const reservas = db.prepare(SELECT_RESERVA + ` WHERE r.fecha = ? AND r.estado != 'cancelada'`).all(fecha).map(conPago);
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
          precio: r.precio, monto_total: r.monto_total, monto_senia: r.monto_senia,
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
  PORCENTAJE_SENIA, calcSenia, disponibilidad, previsualizar, crear, obtener, deUsuario, cancelar,
  registrarPago, registrarPreferencia, grilla, precioDe,
};
