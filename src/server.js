require('dotenv').config();
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const { init, descripcion } = require('./db');
const R = require('./reservas');
const { cargarUsuario } = require('./auth');

// La base se inicializa (esquema + datos base) en cada arranque; las peticiones esperan a que termine.
const ready = init();
ready.catch(() => {});   // el error se informa al arrancar / en cada petición
let listo = ready;       // al arrancar el servidor se reemplaza si hace falta reintentar la inicialización
const ESPERA_DB_MS = 20000;

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '50kb' }));
app.use(cookieParser());
app.use((_req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); });

// Health check liviano: no toca la base ni Google, responde aunque la base aún esté iniciando.
let dbLista = false;
ready.then(() => { dbLista = true; }, () => {});
const health = (_req, res) => res.status(200).json({ ok: true, db: dbLista ? 'lista' : 'iniciando', uptime: Math.round(process.uptime()) });
app.get(['/health', '/api/health'], health);

// Las peticiones esperan a la base, pero no indefinidamente: si tarda, 503 en vez de colgarse (y terminar en 502).
app.use((_req, res, next) => {
  let vencio = false;
  const t = setTimeout(() => { vencio = true; res.status(503).set('Retry-After', '5').json({ error: 'El servicio se está iniciando. Intentá nuevamente en unos segundos.' }); }, ESPERA_DB_MS);
  listo.then(() => { clearTimeout(t); if (!vencio) next(); }, (e) => { clearTimeout(t); if (!vencio) next(e); });
});
app.use(cargarUsuario);

app.use('/api/auth', require('./routes/auth'));
app.use('/api', require('./routes/publico'));
app.use('/api/reservas', require('./routes/reservas'));
app.use('/api/mp', require('./routes/pagos'));
app.use('/api/pagos', require('./routes/pagos'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/google', require('./routes/google'));
app.use('/api', (_req, res) => res.status(404).json({ error: 'No encontrado' }));

// no-cache: el navegador revalida siempre, así no queda un JS viejo hablando con una API nueva.
app.use(express.static(path.join(__dirname, '..', 'public'), { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Error interno del servidor' });
});

const log = (...a) => console.log(new Date().toISOString(), ...a);
const port = Number(process.env.PORT) || (process.env.NODE_ENV === 'production' ? 10000 : 3000);

/** Inicializa la base con logs claros; si falla reintenta (el proceso sigue vivo y /health responde). */
async function iniciarBase() {
  for (let intento = 1; ; intento++) {
    const t0 = Date.now();
    log(`[db] Inicializando base de datos (${descripcion()}), intento ${intento}...`);
    try {
      listo = intento === 1 ? ready : init();
      await listo;
      dbLista = true;
      log(`[db] Conexión OK y esquema/migraciones aplicados en ${Date.now() - t0} ms`);
      return;
    } catch (e) {
      console.error(`[db] No se pudo inicializar la base de datos: ${e.message}. Reintentando en 10 s.`);
      listo.catch(() => {});
      await new Promise((r) => setTimeout(r, 10000));
    }
  }
}

if (require.main === module) {
  // Un fallo aislado (Google, MP, una promesa sin capturar) se registra pero no tumba el proceso.
  process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', (e && e.stack) || e));
  process.on('uncaughtException', (e) => console.error('[uncaughtException]', (e && e.stack) || e));

  // Se escucha PRIMERO: Render necesita ver el puerto abierto enseguida; la base se inicializa en segundo plano.
  const server = app.listen(port, '0.0.0.0', () => log(`[http] Escuchando en 0.0.0.0:${port} (NODE_ENV=${process.env.NODE_ENV || 'development'})`));
  server.keepAliveTimeout = 120000;   // mayor que el del balanceador de Render (evita 502 / connection reset)
  server.headersTimeout = 121000;     // Node exige que sea mayor que keepAliveTimeout
  server.on('error', (e) => { console.error('[http] No se pudo abrir el puerto:', e.message); process.exit(1); });
  process.on('SIGTERM', () => { log('[app] SIGTERM recibido: cerrando'); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 8000).unref(); });

  iniciarBase().then(() => {
    // Libera automáticamente los turnos cuya seña no se acreditó a tiempo (además de hacerlo en cada consulta).
    setInterval(() => R.liberarVencidas().catch((e) => console.error('[liberarVencidas]', e.message)), 60000).unref();
    // Respaldo: si Google Calendar estuvo caído, vuelve a subir al calendario del complejo lo que faltó.
    setInterval(() => { try { require('./gcal').reconciliar().catch((e) => console.error('[gcal reconciliar]', e.message)); } catch (e) { console.error('[gcal reconciliar]', e.message); } }, 5 * 60000).unref();
    log('[app] Tareas periódicas activas (liberar vencidas: 60 s · reconciliar Google Calendar: 5 min)');
  });
}
app.ready = ready;
module.exports = app;
