const { init, close, descripcion } = require('../src/db');

init()
  .then(() => console.log(`Base de datos inicializada en ${descripcion()} (esquema, canchas, horarios y administrador). No se borró ninguna reserva.`))
  .catch((e) => { console.error('Error al inicializar la base de datos:', e.message); process.exitCode = 1; })
  .finally(() => close());
