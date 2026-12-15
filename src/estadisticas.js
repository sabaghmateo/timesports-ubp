// Métricas del panel de administración (datos reales desde PostgreSQL).
const { db } = require('./db');
const { ahoraLocal, TZ } = require('./util');

const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const NOMBRE_TIPO = { F5: 'Fútbol 5', F7: 'Fútbol 7', F9: 'Fútbol 9' };
const MESES_ATRAS = 6;

const fmtFecha = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

/** 'YYYY-MM-DD HH:MM:SS' (UTC, como se guarda en la base) -> 'YYYY-MM-DD' en la zona horaria del negocio. */
function fechaLocal(utc) {
  return fmtFecha.format(new Date(String(utc).replace(' ', 'T') + 'Z'));
}

/** Últimos `n` meses terminando en el mes de `fecha` ('YYYY-MM-DD'): [{ clave:'2026-12', etiqueta:'Dic 2026' }]. */
function ultimosMeses(fecha, n = MESES_ATRAS) {
  let y = Number(fecha.slice(0, 4)), m = Number(fecha.slice(5, 7));
  const out = [];
  for (let i = 0; i < n; i++) {
    out.unshift({ clave: `${y}-${String(m).padStart(2, '0')}`, etiqueta: `${MESES[m - 1]} ${y}` });
    if (--m === 0) { m = 12; y--; }
  }
  return out;
}

async function estadisticas(ahora = ahoraLocal()) {
  // Reservas confirmadas por cancha física (las 9, aunque no tengan reservas).
  const porCancha = await db.prepare(`
    SELECT c.codigo, c.tipo, COUNT(r.id) AS reservas
    FROM canchas c LEFT JOIN reservas r ON r.id_cancha = c.id AND r.estado = 'confirmada'
    GROUP BY c.id ORDER BY CASE c.tipo WHEN 'F5' THEN 1 WHEN 'F7' THEN 2 ELSE 3 END, c.letra`).all();
  const porCategoria = ['F5', 'F7', 'F9'].map((t) => ({
    tipo: t, nombre: NOMBRE_TIPO[t], reservas: porCancha.filter((c) => c.tipo === t).reduce((a, c) => a + c.reservas, 0),
  }));
  const total = porCancha.reduce((a, c) => a + c.reservas, 0);

  // Reservas confirmadas por día de la semana (strftime: 0 = domingo -> se reordena de lunes a domingo).
  const dias = new Array(7).fill(0);
  for (const r of await db.prepare(`SELECT EXTRACT(DOW FROM fecha::date)::int AS d, COUNT(*) AS n
                              FROM reservas WHERE estado = 'confirmada' GROUP BY d`).all()) dias[(r.d + 6) % 7] = r.n;
  const maxDia = Math.max(...dias);
  const diasPico = maxDia > 0 ? DIAS.filter((_, i) => dias[i] === maxDia) : [];

  // Dinero efectivamente recaudado: pagos aprobados (seña + saldo), por fecha de acreditación.
  const meses = ultimosMeses(ahora.fecha);
  const desde = new Date(Date.UTC(Number(meses[0].clave.slice(0, 4)), Number(meses[0].clave.slice(5)) - 1, 1) - 864e5)
    .toISOString().slice(0, 19).replace('T', ' ');
  const porMes = Object.fromEntries(meses.map((m) => [m.clave, 0]));
  let hoy = 0;
  for (const p of await db.prepare(`SELECT monto, creado_en FROM pagos WHERE estado = 'aprobado' AND creado_en >= ?`).all(desde)) {
    const f = fechaLocal(p.creado_en);
    if (f === ahora.fecha) hoy += p.monto;
    if (f.slice(0, 7) in porMes) porMes[f.slice(0, 7)] += p.monto;
  }

  return {
    hoy: ahora.fecha,
    kpis: { total_confirmadas: total, recaudado_hoy: hoy, dias_pico: diasPico, reservas_dia_pico: maxDia },
    por_cancha: porCancha,
    por_categoria: porCategoria,
    por_dia_semana: { labels: DIAS, valores: dias },
    ingresos_mensuales: { labels: meses.map((m) => m.etiqueta), valores: meses.map((m) => porMes[m.clave]) },
  };
}

module.exports = { estadisticas, ultimosMeses, fechaLocal };
