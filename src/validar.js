const { HttpError } = require('./util');

function limpiarCliente(b = {}) {
  const c = {
    nombre: String(b.nombre || '').trim(),
    apellido: String(b.apellido || '').trim(),
    email: String(b.email || '').trim().toLowerCase(),
    telefono: String(b.telefono || '').trim(),
  };
  if (c.nombre.length < 2 || c.nombre.length > 60) throw new HttpError(400, 'Nombre inválido');
  if (c.apellido.length < 2 || c.apellido.length > 60) throw new HttpError(400, 'Apellido inválido');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email) || c.email.length > 120) throw new HttpError(400, 'Email inválido');
  if (!/^[\d\s()+\-]{6,20}$/.test(c.telefono)) throw new HttpError(400, 'Teléfono inválido');
  return c;
}

/** Contacto alternativo: ambos campos opcionales; vacío => null. */
function limpiarContactoAlt(b) {
  const nombre = String((b && b.nombre) || '').trim();
  const telefono = String((b && b.telefono) || '').trim();
  if (nombre && (nombre.length < 2 || nombre.length > 80)) throw new HttpError(400, 'Nombre del contacto alternativo inválido');
  if (telefono && !/^[\d\s()+\-]{6,20}$/.test(telefono)) throw new HttpError(400, 'Teléfono del contacto alternativo inválido');
  return { nombre: nombre || null, telefono: telefono || null };
}

module.exports = { limpiarCliente, limpiarContactoAlt };
