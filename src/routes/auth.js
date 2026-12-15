const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const { emitir, COOKIE } = require('../auth');
const { wrap, HttpError } = require('../util');
const { limpiarCliente } = require('../validar');

const destino = () => '/';

router.post('/registro', wrap(async (req, res) => {
  const c = limpiarCliente(req.body);
  const password = String(req.body.password || '');
  if (password.length < 8) throw new HttpError(400, 'La contraseña debe tener al menos 8 caracteres');
  const hash = bcrypt.hashSync(password, 10);
  const existente = await db.prepare('SELECT id, password_hash FROM usuarios WHERE lower(email) = ?').get(c.email);
  let id;
  if (existente) {
    // Cliente que reservó como invitado y aún no tiene clave: se le habilita la cuenta.
    if (existente.password_hash) throw new HttpError(409, 'Ya existe una cuenta con ese email');
    await db.prepare('UPDATE usuarios SET nombre=?, apellido=?, telefono=?, password_hash=? WHERE id=?')
      .run(c.nombre, c.apellido, c.telefono, hash, existente.id);
    id = existente.id;
  } else {
    try {
      id = (await db.prepare(`INSERT INTO usuarios (nombre, apellido, email, telefono, password_hash, rol)
        VALUES (?,?,?,?,?, 'cliente') RETURNING id`).get(c.nombre, c.apellido, c.email, c.telefono, hash)).id;
    } catch (e) {   // dos registros simultáneos con el mismo email: lo frena el índice único
      if (e.code === '23505') throw new HttpError(409, 'Ya existe una cuenta con ese email');
      throw e;
    }
  }
  emitir(res, { id });
  res.status(201).json({ rol: 'cliente', redirect: destino('cliente') });
}));

router.post('/login', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const u = await db.prepare('SELECT id, rol, password_hash FROM usuarios WHERE lower(email) = ?').get(email);
  if (!u || !u.password_hash || !bcrypt.compareSync(String(req.body.password || ''), u.password_hash))
    throw new HttpError(401, 'Email o contraseña incorrectos');
  emitir(res, u);
  res.json({ rol: u.rol, redirect: destino(u.rol) });
}));

router.post('/logout', (_req, res) => { res.clearCookie(COOKIE); res.json({ ok: true }); });

router.get('/yo', (req, res) => res.json({ usuario: req.usuario || null }));

module.exports = router;
