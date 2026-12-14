const { db, tx } = require('./db');
const { ahoraLocal, fechaValida, turnoPasado, HttpError } = require('./util');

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

/** Vista previa: qué cancha se asignaría hoy. */
function previsualizar(tipo, fecha, idHorario) {
  const h = validarTurno(tipo, fecha, idHorario);
  liberarVencidas();
  const libres = canchasLibres(tipo, fecha, h.id);
  if (!libres.length) throw new HttpError(409, 'Ese horario ya no está disponible');
  return { cancha: libres[0].codigo, precio: precioDe(tipo), horario: h };
}

/** Crea la reserva de forma atómica. Devuelve la fila completa. */
function crear({ usuarioId, tipo, fecha, idHorario, canchaPreferida, pagoInmediato, contactoAlt = {} }) {
  const h = validarTurno(tipo, fecha, idHorario);
  const minutos = Number(process.env.MINUTOS_RETENCION) || 15;
  return tx(() => {
    liberarVencidas();
    const libres = canchasLibres(tipo, fecha, h.id);
    if (!libres.length) throw new HttpError(409, 'Ese horario se acaba de ocupar. Elegí otro.');
    const cancha = libres.find((c) => c.codigo === canchaPreferida) || libres[0];
    const precio = precioDe(tipo);
    const estado = pagoInmediato ? 'confirmada' : 'pendiente_pago';
    const expira = pagoInmediato ? null : Date.now() + minutos * 60000;
    const info = db.prepare(`INSERT INTO reservas (id_usuario, id_cancha, id_horario, fecha, precio, estado, expira_en,
                               contacto_alt_nombre, contacto_alt_telefono)
                             VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(usuarioId, cancha.id, h.id, fecha, precio, estado, expira, contactoAlt.nombre || null, contactoAlt.telefono || null);
    return obtener(Number(info.lastInsertRowid));
  });
}

const SELECT_RESERVA = `
  SELECT r.id, r.fecha, r.precio, r.estado, r.expira_en, r.id_usuario, r.mp_preference_id, r.mp_payment_id,
         r.contacto_alt_nombre, r.contacto_alt_telefono,
         c.codigo AS cancha, c.tipo, h.hora_inicio, h.hora_fin,
         u.nombre, u.apellido, u.email, u.telefono
  FROM reservas r
  JOIN canchas c ON c.id = r.id_cancha
  JOIN horarios h ON h.id = r.id_horario
  JOIN usuarios u ON u.id = r.id_usuario`;

const obtener = (id) => db.prepare(SELECT_RESERVA + ' WHERE r.id = ?').get(id);
const deUsuario = (uid) => db.prepare(SELECT_RESERVA + ' WHERE r.id_usuario = ? ORDER BY r.fecha DESC, h.hora_inicio DESC').all(uid);

function cancelar(id) {
  return tx(() => {
    const r = obtener(id);
    if (!r) throw new HttpError(404, 'Reserva inexistente');
    if (r.estado === 'cancelada') return r;
    db.prepare(`UPDATE reservas SET estado = 'cancelada', expira_en = NULL WHERE id = ?`).run(id);
    return obtener(id);
  });
}

/** Marca como confirmada una reserva pagada. Si el turno fue liberado, intenta retomarlo. */
function confirmarPago(id, paymentId) {
  return tx(() => {
    const r = obtener(id);
    if (!r) throw new HttpError(404, 'Reserva inexistente');
    if (r.estado === 'confirmada') return r;
    try {
      db.prepare(`UPDATE reservas SET estado = 'confirmada', expira_en = NULL, mp_payment_id = ? WHERE id = ?`)
        .run(String(paymentId), id);
    } catch (e) {
      // El turno ya fue tomado por otro tras vencer la retención: pago huérfano.
      console.error(`[MP] Pago ${paymentId} aprobado pero turno de reserva ${id} ocupado. Requiere reembolso manual.`);
      throw new HttpError(409, 'El turno ya no está disponible; se requiere reembolso');
    }
    return obtener(id);
  });
}

function grilla(fecha) {
  if (!fechaValida(fecha)) throw new HttpError(400, 'Fecha inválida');
  liberarVencidas();
  const canchas = db.prepare(`SELECT id, codigo, tipo FROM canchas
    ORDER BY CASE tipo WHEN 'F5' THEN 1 WHEN 'F7' THEN 2 ELSE 3 END, letra`).all();
  const horarios = db.prepare('SELECT id, hora_inicio, hora_fin FROM horarios ORDER BY hora_inicio').all();
  const reservas = db.prepare(SELECT_RESERVA + ` WHERE r.fecha = ? AND r.estado != 'cancelada'`).all(fecha);
  const porCelda = new Map(reservas.map((r) => [`${r.cancha}|${r.hora_inicio}`, r]));
  const celdas = {};
  const totales = Object.fromEntries(canchas.map((c) => [c.codigo, 0]));
  for (const r of reservas) if (r.estado === 'confirmada') totales[r.cancha] += r.precio;
  for (const c of canchas) for (const h of horarios) {
    const r = porCelda.get(`${c.codigo}|${h.hora_inicio}`);
    celdas[`${c.codigo}|${h.hora_inicio}`] = r
      ? { id: r.id, estado: r.estado, cliente: `${r.nombre} ${r.apellido}`, email: r.email, telefono: r.telefono, precio: r.precio }
      : null;
  }
  return {
    fecha, canchas, horarios, celdas, totales,
    total_general: Object.values(totales).reduce((a, b) => a + b, 0),
    hoy: ahoraLocal().fecha,
  };
}

module.exports = { disponibilidad, previsualizar, crear, obtener, deUsuario, cancelar, confirmarPago, grilla, precioDe };
