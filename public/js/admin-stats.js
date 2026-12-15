/* Pestaña "Estadísticas" del panel (Chart.js, tema oscuro con acentos verde césped).
   Depende de admin.js / common.js: $, api, money, esc. */
const COLOR = { verde: '#22e07a', verdeOsc: '#12b85e', azul: '#38bdf8', ambar: '#fbbf24' };
const COLORES_CANCHA = {
  F5: ['#22e07a', '#12b85e', '#0b8a46'],
  F7: ['#38bdf8', '#0ea5e9', '#0369a1'],
  F9: ['#fbbf24', '#f59e0b', '#b45309'],
};
const COLORES_CATEGORIA = [COLOR.verde, COLOR.azul, COLOR.ambar];

const charts = {};
let statsDatos = null;
let agrupar = 'cancha';

function baseChart() {
  if (!window.Chart) return false;
  Chart.defaults.color = 'rgba(255,255,255,.75)';
  Chart.defaults.borderColor = 'rgba(255,255,255,.08)';
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  return true;
}

function dibujar(id, config) {
  if (charts[id]) charts[id].destroy();
  charts[id] = new Chart($(id), config);
}

const opcionesEjes = (fmtY) => ({
  responsive: true, maintainAspectRatio: false,
  plugins: { legend: { display: false } },
  scales: {
    x: { grid: { display: false } },
    y: { beginAtZero: true, ticks: { precision: 0, callback: fmtY || ((v) => v) } },
  },
});

function pintarCircular() {
  const d = statsDatos;
  const porCancha = agrupar === 'cancha';
  const filas = porCancha ? d.por_cancha : d.por_categoria;
  const labels = filas.map((f) => (porCancha ? `Cancha ${f.codigo}` : f.nombre));
  const colores = porCancha
    ? d.por_cancha.map((c) => COLORES_CANCHA[c.tipo][['A', 'B', 'C'].indexOf(c.codigo.slice(1))])
    : COLORES_CATEGORIA;
  dibujar('ch-cancha', {
    type: 'doughnut',
    data: { labels, datasets: [{ data: filas.map((f) => f.reservas), backgroundColor: colores, borderColor: '#0b1612', borderWidth: 3 }] },
    options: {
      responsive: true, maintainAspectRatio: false, cutout: '58%',
      plugins: {
        legend: { position: 'right', labels: { usePointStyle: true, boxWidth: 10 } },
        tooltip: { callbacks: { label: (c) => ` ${c.label}: ${c.parsed} reserva${c.parsed === 1 ? '' : 's'}` } },
      },
    },
  });
}

function pintarEstadisticas(d) {
  statsDatos = d;
  $('e-total').textContent = d.kpis.total_confirmadas;
  $('e-hoy').textContent = money(d.kpis.recaudado_hoy);
  $('e-pico').textContent = d.kpis.dias_pico.length ? d.kpis.dias_pico.join(' · ') : 'Sin datos';
  $('e-pico-n').textContent = d.kpis.reservas_dia_pico ? `${d.kpis.reservas_dia_pico} reservas` : '';

  if (!baseChart()) { alerta('No se pudo cargar la librería de gráficos (Chart.js). Revisá tu conexión.'); return; }
  pintarCircular();

  const max = Math.max(...d.por_dia_semana.valores);
  dibujar('ch-dias', {
    type: 'bar',
    data: {
      labels: d.por_dia_semana.labels,
      datasets: [{
        label: 'Reservas', data: d.por_dia_semana.valores, borderRadius: 8,
        // El/los día(s) pico se destacan en verde césped; el resto, en tono apagado.
        backgroundColor: d.por_dia_semana.valores.map((v) => (max > 0 && v === max ? COLOR.verde : 'rgba(34,224,122,.35)')),
      }],
    },
    options: opcionesEjes(),
  });

  dibujar('ch-ingresos', {
    type: 'line',
    data: {
      labels: d.ingresos_mensuales.labels,
      datasets: [{
        label: 'Ingresos', data: d.ingresos_mensuales.valores, borderColor: COLOR.verde, borderWidth: 3, tension: 0.35, fill: true,
        backgroundColor: 'rgba(34,224,122,.15)', pointBackgroundColor: COLOR.verde, pointRadius: 5, pointHoverRadius: 7,
      }],
    },
    options: {
      ...opcionesEjes((v) => money(v)),
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${money(c.parsed.y)}` } } },
    },
  });
}

async function cargarEstadisticas() {
  try { pintarEstadisticas(await api('/api/admin/estadisticas')); alerta(''); }
  catch (e) { alerta(e.message); }
}

document.querySelectorAll('.seg-mini button').forEach((b) => (b.onclick = () => {
  agrupar = b.dataset.por;
  document.querySelectorAll('.seg-mini button').forEach((x) => x.classList.toggle('activo', x === b));
  if (statsDatos && window.Chart) pintarCircular();
}));
