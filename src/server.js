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

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '50kb' }));
app.use(cookieParser());
app.use((_req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); });
app.use((_req, _res, next) => ready.then(() => next(), next));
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

const port = Number(process.env.PORT) || 3000;
if (require.main === module) {
  ready.then(() => {
    app.listen(port, () => console.log(`Servidor en http://localhost:${port} · Base de datos: ${descripcion()}`));
    // Libera automáticamente los turnos cuya seña no se acreditó a tiempo (además de hacerlo en cada consulta).
    setInterval(() => R.liberarVencidas().catch((e) => console.error('[liberarVencidas]', e.message)), 60000).unref();
    // Respaldo: si Google Calendar estuvo caído, vuelve a subir al calendario del complejo lo que faltó.
    setInterval(() => require('./gcal').reconciliar().catch((e) => console.error('[gcal reconciliar]', e.message)), 5 * 60000).unref();
  }).catch((e) => { console.error('No se pudo inicializar la base de datos:', e.message); process.exit(1); });
}
app.ready = ready;
module.exports = app;
