// Utilidades comunes de los tests de integración (cada archivo de test usa su propia base temporal).
/** Configura el entorno y levanta la app en un puerto libre. Devuelve { call, cerrar }. */
async function iniciar(env = {}) {
  // PostgreSQL embebido en memoria; DATABASE_URL vacío para no tocar jamás la base real de .env.
  Object.assign(process.env, { PGLITE_DIR: 'memory://', DATABASE_URL: '', MP_ACCESS_TOKEN: '', ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'Admin1234!',
    GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', GOOGLE_CALENDAR_ID: '', GOOGLE_SERVICE_ACCOUNT_JSON: '', ...env });
  const app = require('../src/server');
  await app.ready;
  const server = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, url, body, cookie) {
    const r = await fetch(base + url, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, location: r.headers.get('location'), body: await r.json().catch(() => ({})),
      cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  }
  const cli = (n) => ({ nombre: 'Ana', apellido: 'Gomez' + n, email: `g${n}@x.com`, telefono: '3511234567' });
  const sesiones = new Map();
  const sesion = (n) => {
    if (!sesiones.has(n)) sesiones.set(n, call('POST', '/api/auth/registro', { ...cli(n), password: 'password123' }).then((r) => r.cookie));
    return sesiones.get(n);
  };
  const admin = async () => (await call('POST', '/api/auth/login', { email: 'admin@test.local', password: 'Admin1234!' })).cookie;
  const dias = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const reservar = async (n, fecha, tipo = 'F5', h = 3) =>
    call('POST', '/api/reservas', { tipo, fecha, id_horario: h, cliente: cli(n) }, await sesion(n));
  return { call, cli, sesion, admin, dias, reservar, cerrar: () => server.close() };
}

module.exports = { iniciar };
