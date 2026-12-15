const jwt = require('jsonwebtoken');
const { db } = require('./db');
const { HttpError } = require('./util');

const SECRET = process.env.JWT_SECRET || 'dev-secret-cambiar';
if (!process.env.JWT_SECRET && process.env.NODE_ENV === 'production')
  throw new Error('JWT_SECRET es obligatorio en producción.');
if (!process.env.JWT_SECRET) console.warn('[aviso] JWT_SECRET no definido: usando secreto de desarrollo.');

const COOKIE = 'sesion';

/** Estado firmado (anti-CSRF) para el flujo OAuth con Google; vence en 10 minutos. */
const firmarEstado = (payload) => jwt.sign(payload, SECRET, { expiresIn: '10m' });
const leerEstado = (token) => jwt.verify(token, SECRET);

function emitir(res, usuario) {
  const token = jwt.sign({ id: usuario.id }, SECRET, { expiresIn: '7d' });
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', maxAge: 7 * 24 * 3600 * 1000,
    secure: (process.env.BASE_URL || '').startsWith('https'),
  });
}

/** Adjunta req.usuario si hay sesión válida (el rol siempre se lee de la BD). */
async function cargarUsuario(req, _res, next) {
  const t = req.cookies && req.cookies[COOKIE];
  if (t) {
    try {
      const { id } = jwt.verify(t, SECRET);
      req.usuario = await db.prepare('SELECT id, nombre, apellido, email, telefono, rol FROM usuarios WHERE id = ?').get(Number(id));
    } catch { /* token inválido: se ignora */ }
  }
  next();
}

const requerirLogin = (req, _res, next) => (req.usuario ? next() : next(new HttpError(401, 'Debe iniciar sesión')));
const requerirAdmin = (req, _res, next) => {
  if (!req.usuario) return next(new HttpError(401, 'Debe iniciar sesión'));
  if (req.usuario.rol !== 'admin') return next(new HttpError(403, 'Acceso restringido'));
  next();
};

module.exports = { emitir, cargarUsuario, requerirLogin, requerirAdmin, firmarEstado, leerEstado, COOKIE };
