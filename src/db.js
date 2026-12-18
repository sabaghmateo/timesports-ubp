// Capa de datos PostgreSQL.
//  - Producción / Supabase: define DATABASE_URL y se usa el driver `pg` (pool de conexiones).
//  - Desarrollo y tests: sin DATABASE_URL se usa PGlite, un PostgreSQL real embebido en Node
//    (se guarda en data/pgdata, o en memoria con PGLITE_DIR=memory://). Mismo SQL en ambos casos.
// La API es asíncrona: db.prepare(sql).get/all/run(...params) y tx(async () => { ... }).
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const bcrypt = require('bcryptjs');

const LOCK_ESCRITURA = 727401;   // advisory lock que serializa las transacciones de escritura
const INT8 = 20, NUMERIC = 1700;  // COUNT/SUM llegan como bigint/numeric: se parsean a Number

/** 'SELECT ... WHERE a = ? AND b = ?' -> '... a = $1 AND b = $2' (los SQL del proyecto no usan '?' literales). */
const aPg = (sql) => { let n = 0; return sql.replace(/\?/g, () => `$${++n}`); };
const normalizar = (params) => params.map((p) => (p === undefined ? null : p));

/* ---------- Drivers ---------- */
function driverPg(url) {
  const { Pool, types } = require('pg');
  types.setTypeParser(INT8, Number);
  types.setTypeParser(NUMERIC, Number);
  // Supabase exige SSL. Se quita sslmode de la URL para que valga la opción `ssl` (certificado del pooler).
  const u = new URL(url);
  u.searchParams.delete('sslmode');
  const local = ['localhost', '127.0.0.1', '::1'].includes(u.hostname);
  const ssl = process.env.DATABASE_SSL === 'false' || local ? false : { rejectUnauthorized: false };
  const pool = new Pool({ connectionString: u.toString(), ssl, max: Number(process.env.DB_POOL_MAX) || 5, idleTimeoutMillis: 30000,
    // Sin estos límites una conexión o consulta colgada deja el arranque (y las peticiones) esperando para siempre.
    connectionTimeoutMillis: Number(process.env.DB_CONNECT_TIMEOUT_MS) || 15000,
    statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS) || 60000 });
  pool.on('error', (e) => console.error('[db] error en conexión inactiva:', e.message));
  return {
    nombre: 'PostgreSQL (DATABASE_URL)',
    query: (c, text, params) => (c || pool).query(text, params),
    exec: (c, text) => (c || pool).query(text),
    async transaction(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const r = await fn(c);
        await c.query('COMMIT');
        return r;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        throw e;
      } finally { c.release(); }
    },
    close: () => pool.end(),
  };
}

function driverPglite() {
  let PGlite;
  try { ({ PGlite } = require('@electric-sql/pglite')); }
  catch { throw new Error('Definí DATABASE_URL (PostgreSQL) o instalá las dependencias de desarrollo (npm install) para usar la base embebida.'); }
  const dir = process.env.PGLITE_DIR || path.join(__dirname, '..', 'data', 'pgdata');
  if (!dir.startsWith('memory://')) fs.mkdirSync(path.dirname(dir), { recursive: true });
  const d = new PGlite(dir, { parsers: { [INT8]: Number, [NUMERIC]: Number } });
  return {
    nombre: `PGlite embebido (${dir})`,
    query: (c, text, params) => (c || d).query(text, params),
    exec: (c, text) => (c || d).exec(text),
    transaction: (fn) => d.transaction((t) => fn(t)),
    close: () => d.close(),
  };
}

let driver = null;
function drv() {
  if (driver) return driver;
  if (process.env.DATABASE_URL) return (driver = driverPg(process.env.DATABASE_URL));
  // En producción jamás se usa el almacenamiento local (el disco de Render es efímero y se perderían las reservas).
  if (process.env.NODE_ENV === 'production' && !process.env.PGLITE_DIR)
    throw new Error('DATABASE_URL es obligatoria en producción (conexión de Supabase/PostgreSQL).');
  return (driver = driverPglite());
}

/* ---------- API ---------- */
const als = new AsyncLocalStorage();   // dentro de tx(), todas las consultas usan la conexión de la transacción

async function consultar(sql, params = []) {
  const r = await drv().query(als.getStore() || null, aPg(sql), normalizar(params));
  return { rows: r.rows, changes: r.rowCount ?? r.affectedRows ?? 0 };
}

const db = {
  prepare: (sql) => ({
    get: async (...p) => (await consultar(sql, p)).rows[0],
    all: async (...p) => (await consultar(sql, p)).rows,
    run: async (...p) => { const r = await consultar(sql, p); return { changes: r.changes, rows: r.rows }; },
  }),
  /** Varias sentencias sin parámetros (esquema, migraciones). */
  exec: (sql) => drv().exec(als.getStore() || null, sql),
};

/**
 * Ejecuta fn dentro de una transacción. Toma un advisory lock de escritura al inicio (equivale al
 * BEGIN IMMEDIATE de SQLite que se usaba antes): las reservas simultáneas se serializan y no hay condiciones de carrera.
 * Si ya se está dentro de una transacción, se une a ella.
 */
async function tx(fn) {
  if (als.getStore()) return fn();
  return drv().transaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_ESCRITURA]);
    return als.run(client, fn);
  });
}

/* ---------- Inicialización idempotente ---------- */
async function columnas(tabla) {
  return (await db.prepare(`SELECT column_name FROM information_schema.columns
                            WHERE table_schema = current_schema() AND table_name = ?`).all(tabla)).map((c) => c.column_name);
}

/** Crea esquema, migraciones y datos base. Seguro de ejecutar en cada arranque: nunca borra reservas. */
async function init() {
  await db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));

  // Migraciones para bases creadas con versiones anteriores del esquema.
  const cols = await columnas('reservas');
  for (const c of ['contacto_alt_nombre', 'contacto_alt_telefono', 'google_event_id', 'google_event_id_complejo', 'motivo_cancelacion'])
    if (!cols.includes(c)) await db.exec(`ALTER TABLE reservas ADD COLUMN IF NOT EXISTS ${c} TEXT`);
  if (!cols.includes('monto_senia')) {
    // Seña (20%) y pagos: las reservas confirmadas previas se tratan como si hubieran abonado la seña.
    await db.exec('ALTER TABLE reservas ADD COLUMN IF NOT EXISTS monto_senia INTEGER NOT NULL DEFAULT 0');
    await db.exec('ALTER TABLE reservas ADD COLUMN IF NOT EXISTS pagado_total INTEGER NOT NULL DEFAULT 0');
    await db.exec('UPDATE reservas SET monto_senia = CAST(ROUND(precio * 0.2) AS INTEGER)');
    await db.exec(`INSERT INTO pagos (id_reserva, concepto, monto, estado, proveedor)
                   SELECT id, 'senia', monto_senia, 'aprobado', 'simulado' FROM reservas WHERE estado = 'confirmada'`);
  }

  const tipos = [['F5', 'Fútbol 5', 25000], ['F7', 'Fútbol 7', 35000], ['F9', 'Fútbol 9', 45000]];
  const insTipo = db.prepare('INSERT INTO tipos_cancha (codigo, nombre, precio) VALUES (?,?,?) ON CONFLICT DO NOTHING');
  const insCancha = db.prepare('INSERT INTO canchas (tipo, letra, codigo) VALUES (?,?,?) ON CONFLICT DO NOTHING');
  for (const [cod, nom, precio] of tipos) {
    await insTipo.run(cod, nom, precio);
    for (const l of ['A', 'B', 'C']) await insCancha.run(cod, l, cod.slice(1) + l);
  }

  const insHor = db.prepare('INSERT INTO horarios (hora_inicio, hora_fin) VALUES (?,?) ON CONFLICT DO NOTHING');
  const hh = (h) => String(h).padStart(2, '0') + ':00';
  for (let h = 10; h <= 22; h++) await insHor.run(hh(h), hh(h + 1));

  const email = (process.env.ADMIN_EMAIL || 'admin@canchas.local').toLowerCase();
  const pass = process.env.ADMIN_PASSWORD || 'Admin1234!';
  if (!(await db.prepare('SELECT 1 FROM usuarios WHERE lower(email) = ?').get(email))) {
    await db.prepare(`INSERT INTO usuarios (nombre, apellido, email, telefono, password_hash, rol)
                      VALUES ('Administrador','Canchas',?,'-',?, 'admin') ON CONFLICT DO NOTHING`).run(email, bcrypt.hashSync(pass, 10));
  }
}

/** Ejecuta fn fuera de la transacción en curso (p. ej. tareas que deben leer datos ya confirmados). */
const fueraDeTx = (fn) => als.exit(fn);

const close = async () => { if (driver) { await driver.close(); driver = null; } };
const descripcion = () => drv().nombre;

module.exports = { db, tx, fueraDeTx, init, close, descripcion };
