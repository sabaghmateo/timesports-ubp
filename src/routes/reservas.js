const router = require('express').Router();
const { db } = require('../db');
const R = require('../reservas');
const mp = require('../mp');
const { emitir, requerirLogin } = require('../auth');
const { wrap, HttpError } = require('../util');
const { limpiarCliente } = require('../validar');

const publica = (r) => ({
  id: r.id, fecha: r.fecha, hora_inicio: r.hora_inicio, hora_fin: r.hora_fin, tipo: r.tipo, cancha: r.cancha,
  precio: r.precio, estado: r.estado, nombre: r.nombre, apellido: r.apellido, email: r.email, telefono: r.telefono,
});

/** Crea la reserva. Con Mercado Pago configurado queda pendiente_pago y devuelve la URL de pago. */
router.post('/', wrap(async (req, res) => {
  const { tipo, fecha, id_horario, cancha_preferida } = req.body || {};
  const datos = limpiarCliente(req.body.cliente);

  // Integridad referencial: toda reserva pertenece a un usuario.
  let usuarioId;
  if (req.usuario) {
    usuarioId = req.usuario.id;
  } else {
    const u = db.prepare('SELECT id FROM usuarios WHERE email = ?').get(datos.email);
    usuarioId = u ? u.id : Number(db.prepare(`INSERT INTO usuarios (nombre, apellido, email, telefono, rol)
      VALUES (?,?,?,?, 'cliente')`).run(datos.nombre, datos.apellido, datos.email, datos.telefono).lastInsertRowid);
  }

  const pago = mp.habilitado();
  const r = R.crear({
    usuarioId, tipo: String(tipo), fecha: String(fecha), idHorario: Number(id_horario),
    canchaPreferida: cancha_preferida, pagoInmediato: !pago,
  });
  // Los datos del formulario del cliente logueado actualizan su perfil si cambiaron.
  if (req.usuario) db.prepare('UPDATE usuarios SET nombre=?, apellido=?, telefono=? WHERE id=?')
    .run(datos.nombre, datos.apellido, datos.telefono, usuarioId);

  if (!pago) return res.status(201).json({ reserva: publica(R.obtener(r.id)), pago: null });

  try {
    const desc = `Cancha ${r.cancha} - ${r.fecha} ${r.hora_inicio}`;
    const pref = await mp.crearPreferencia(r, desc, datos);
    db.prepare('UPDATE reservas SET mp_preference_id = ? WHERE id = ?').run(pref.id, r.id);
    // Token de prueba (TEST-) => sandbox_init_point; si no, init_point.
    const url = (process.env.MP_ACCESS_TOKEN || '').startsWith('TEST-') && pref.sandbox_url ? pref.sandbox_url : pref.url;
    res.status(201).json({ reserva: publica(R.obtener(r.id)), pago: { url } });
  } catch (e) {
    console.error(e);
    R.cancelar(r.id);
    throw new HttpError(502, 'No se pudo iniciar el pago con Mercado Pago. Intentá nuevamente.');
  }
}));

router.get('/mias', requerirLogin, (req, res) => res.json({ reservas: R.deUsuario(req.usuario.id).map(publica) }));

router.post('/:id/cancelar', requerirLogin, wrap((req, res) => {
  const r = R.obtener(Number(req.params.id));
  if (!r || r.id_usuario !== req.usuario.id) throw new HttpError(404, 'Reserva inexistente');
  res.json({ reserva: publica(R.cancelar(r.id)) });
}));

module.exports = router;
