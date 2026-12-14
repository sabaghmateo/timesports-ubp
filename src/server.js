require('dotenv').config();
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const { init } = require('./db');
const { cargarUsuario } = require('./auth');

init();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '50kb' }));
app.use(cookieParser());
app.use((_req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); });
app.use(cargarUsuario);

app.use('/api/auth', require('./routes/auth'));
app.use('/api', require('./routes/publico'));
app.use('/api/reservas', require('./routes/reservas'));
app.use('/api/mp', require('./routes/pagos'));
app.use('/api/pagos', require('./routes/pagos'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api', (_req, res) => res.status(404).json({ error: 'No encontrado' }));

// no-cache: el navegador revalida siempre, así no queda un JS viejo hablando con una API nueva.
app.use(express.static(path.join(__dirname, '..', 'public'), { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Error interno del servidor' });
});

const port = Number(process.env.PORT) || 3000;
if (require.main === module) app.listen(port, () => console.log(`Servidor en http://localhost:${port}`));
module.exports = app;
