const TZ = process.env.TZ_NEGOCIO || 'America/Argentina/Buenos_Aires';

function ahoraLocal() {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map((x) => [x.type, x.value])
  );
  return { fecha: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour}:${p.minute}` };
}

function fechaValida(f) {
  if (typeof f !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(f)) return false;
  const d = new Date(f + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === f;
}

/** ¿El turno ya empezó o pasó? */
function turnoPasado(fecha, horaInicio) {
  const n = ahoraLocal();
  return fecha < n.fecha || (fecha === n.fecha && horaInicio <= n.hora);
}

/** Instante (epoch ms) de una fecha/hora local del negocio ('YYYY-MM-DD', 'HH:MM'), respetando la zona horaria. */
function epochLocal(fecha, hora) {
  const [y, m, d] = fecha.split('-').map(Number);
  const [hh, mm] = hora.split(':').map(Number);
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const offset = (ms) => {   // diferencia entre la hora local y UTC en el instante `ms`
    const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
  };
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  return guess - offset(guess - offset(guess));
}

/** ¿Es un id entero positivo que cabe en INTEGER de PostgreSQL? (evita errores de tipo en la consulta) */
const idValido = (n) => Number.isInteger(n) && n > 0 && n <= 2147483647;

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

module.exports = { ahoraLocal, fechaValida, turnoPasado, epochLocal, idValido, wrap, HttpError, TZ };
