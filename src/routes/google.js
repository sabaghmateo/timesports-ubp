// Vinculación OAuth 2.0 del cliente con su Google Calendar.
const router = require('express').Router();
const gcal = require('../gcal');
const { requerirLogin, firmarEstado, leerEstado } = require('../auth');
const { wrap } = require('../util');

router.get('/estado', requerirLogin, wrap(async (req, res) =>
  res.json({ habilitado: gcal.usuarioHabilitado(), vinculado: await gcal.vinculado(req.usuario.id) })));

// Inicio del flujo: redirige a la pantalla de consentimiento de Google.
router.get('/conectar', (req, res) => {
  if (!req.usuario) return res.redirect('/login.html');
  if (!gcal.usuarioHabilitado()) return res.redirect('/mis-reservas.html?gcal=sin_config');
  const state = firmarEstado({ uid: req.usuario.id, reserva: Number(req.query.reserva) || null });
  res.redirect(gcal.urlAutorizacion(state));
});

// Retorno de Google: guarda el refresh token y crea el evento de la reserva elegida.
router.get('/callback', wrap(async (req, res) => {
  if (!req.usuario) return res.redirect('/login.html');
  let st;
  try { st = leerEstado(String(req.query.state || '')); } catch { return res.redirect('/mis-reservas.html?gcal=error'); }
  if (st.uid !== req.usuario.id || req.query.error || !req.query.code) return res.redirect('/mis-reservas.html?gcal=cancelado');
  try {
    await gcal.vincular(req.usuario.id, String(req.query.code));
    if (st.reserva) await gcal.crearEventoCliente(st.reserva);
    res.redirect('/mis-reservas.html?gcal=ok');
  } catch (e) {
    console.error('[gcal callback]', e.message);
    res.redirect('/mis-reservas.html?gcal=error');
  }
}));

// ---- Cuenta de Google del complejo (solo administrador) ----
const esAdmin = (req) => req.usuario && req.usuario.rol === 'admin';

router.get('/admin/conectar', (req, res) => {
  if (!esAdmin(req)) return res.redirect('/login.html?rol=admin');
  if (!gcal.usuarioHabilitado()) return res.redirect('/admin.html?gcal=sin_config');
  res.redirect(gcal.urlAutorizacionAdmin(firmarEstado({ uid: req.usuario.id, admin: true })));
});

router.get('/admin/callback', wrap(async (req, res) => {
  if (!esAdmin(req)) return res.redirect('/login.html?rol=admin');
  let st;
  try { st = leerEstado(String(req.query.state || '')); } catch { return res.redirect('/admin.html?gcal=error'); }
  if (!st.admin || st.uid !== req.usuario.id || req.query.error || !req.query.code) return res.redirect('/admin.html?gcal=cancelado');
  try {
    await gcal.vincularAdmin(String(req.query.code));
    res.redirect('/admin.html?gcal=ok');
  } catch (e) {
    console.error('[gcal admin callback]', e.message);
    res.redirect('/admin.html?gcal=error');
  }
}));

router.post('/desvincular', requerirLogin, wrap(async (req, res) => { await gcal.desvincular(req.usuario.id); res.json({ ok: true }); }));

module.exports = router;
