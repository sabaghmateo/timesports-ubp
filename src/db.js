require('dotenv').config();
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { DatabaseSync } = require('node:sqlite');

const file = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'canchas.db');
fs.mkdirSync(path.dirname(file), { recursive: true });

const db = new DatabaseSync(file);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

/** Ejecuta fn dentro de una transacción con lock de escritura (evita race conditions). */
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Crea esquema y datos base (idempotente). */
function init() {
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));

  // Migración: bases creadas antes de agregar el contacto alternativo.
  const cols = db.prepare('PRAGMA table_info(reservas)').all().map((c) => c.name);
  for (const c of ['contacto_alt_nombre', 'contacto_alt_telefono'])
    if (!cols.includes(c)) db.exec(`ALTER TABLE reservas ADD COLUMN ${c} TEXT`);

  // Migración: seña (20%) y pagos. Las reservas confirmadas previas se tratan como
  // si hubieran abonado la seña.
  if (!cols.includes('monto_senia')) {
    db.exec('ALTER TABLE reservas ADD COLUMN monto_senia INTEGER NOT NULL DEFAULT 0');
    db.exec('ALTER TABLE reservas ADD COLUMN pagado_total INTEGER NOT NULL DEFAULT 0');
    db.exec('UPDATE reservas SET monto_senia = CAST(ROUND(precio * 0.2) AS INTEGER)');
    db.exec(`INSERT INTO pagos (id_reserva, concepto, monto, estado, proveedor)
             SELECT id, 'senia', monto_senia, 'aprobado', 'simulado' FROM reservas WHERE estado = 'confirmada'`);
  }

  const tipos = [['F5', 'Fútbol 5', 25000], ['F7', 'Fútbol 7', 35000], ['F9', 'Fútbol 9', 45000]];
  const insTipo = db.prepare('INSERT OR IGNORE INTO tipos_cancha (codigo, nombre, precio) VALUES (?,?,?)');
  const insCancha = db.prepare('INSERT OR IGNORE INTO canchas (tipo, letra, codigo) VALUES (?,?,?)');
  for (const [cod, nom, precio] of tipos) {
    insTipo.run(cod, nom, precio);
    for (const l of ['A', 'B', 'C']) insCancha.run(cod, l, cod.slice(1) + l);
  }

  const insHor = db.prepare('INSERT OR IGNORE INTO horarios (hora_inicio, hora_fin) VALUES (?,?)');
  const hh = (h) => String(h).padStart(2, '0') + ':00';
  for (let h = 10; h <= 22; h++) insHor.run(hh(h), hh(h + 1));

  const email = (process.env.ADMIN_EMAIL || 'admin@canchas.local').toLowerCase();
  const pass = process.env.ADMIN_PASSWORD || 'Admin1234!';
  if (!db.prepare('SELECT 1 FROM usuarios WHERE email = ?').get(email)) {
    db.prepare(`INSERT INTO usuarios (nombre, apellido, email, telefono, password_hash, rol)
                VALUES ('Administrador','Canchas',?,'-',?, 'admin')`).run(email, bcrypt.hashSync(pass, 10));
  }
}

module.exports = { db, tx, init };
