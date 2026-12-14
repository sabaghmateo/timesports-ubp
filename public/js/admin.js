const $ = (i) => document.getElementById(i);
const alerta = (m) => { $('alerta').textContent = m || ''; $('alerta').classList.toggle('d-none', !m); };
const NOMBRE_TIPO = { F5: 'Fútbol 5', F7: 'Fútbol 7', F9: 'Fútbol 9' };
let tooltips = [];

async function cargarGrilla() {
  alerta('');
  try {
    const g = await api('/api/admin/grilla?fecha=' + $('fecha').value);
    tooltips.forEach((t) => t.dispose()); tooltips = [];
    let h = '<thead><tr><th class="hora">Hora</th>' + g.canchas.map((c) => `<th>${c.codigo}</th>`).join('') + '</tr></thead><tbody>';
    for (const hr of g.horarios) {
      h += `<tr><td class="hora">${hr.hora_inicio}</td>`;
      for (const c of g.canchas) {
        const r = g.celdas[`${c.codigo}|${hr.hora_inicio}`];
        const pasado = g.fecha < g.hoy ? ' pasado' : '';
        if (r) {
          const tip = `${r.cliente} · ${r.estado === 'pendiente_pago' ? 'seña pendiente' : r.pagado_total ? 'pagada total' : 'seña abonada'} (cobrado ${money(r.cobrado)} de ${money(r.precio)})`;
          h += `<td class="celda ${r.estado === 'pendiente_pago' ? 'pendiente' : 'reservada'}${pasado}" data-id="${r.id}" data-bs-toggle="tooltip" data-bs-title="${esc(tip)}" data-cliente="${esc(r.cliente)}" data-cancha="${c.codigo}" data-hora="${hr.hora_inicio}">${money(r.precio / 1000).replace('$', '$')}k</td>`;
        } else h += `<td class="celda libre${pasado}"></td>`;
      }
      h += '</tr>';
    }
    h += '</tbody><tfoot><tr><td class="hora">Recaudado</td>' + g.canchas.map((c) => `<td>${money(g.totales[c.codigo])}</td>`).join('') + '</tr></tfoot>';
    $('grilla').innerHTML = h;
    $('total-general').textContent = money(g.total_general);
    document.querySelectorAll('[data-bs-toggle="tooltip"]').forEach((el) => tooltips.push(new bootstrap.Tooltip(el)));
    document.querySelectorAll('td.celda[data-id]').forEach((td) => td.onclick = async () => {
      const nombre = td.dataset.cliente;
      if (!confirm(`¿Cancelar la reserva de ${nombre} en ${td.dataset.cancha} a las ${td.dataset.hora}? El turno quedará libre.`)) return;
      try { await api(`/api/admin/reservas/${td.dataset.id}/cancelar`, { method: 'POST' }); cargarGrilla(); } catch (e) { alerta(e.message); }
    });
  } catch (e) { alerta(e.message); }
}

async function cargarPrecios() {
  const { tipos } = await api('/api/admin/precios');
  $('f-precios').innerHTML = tipos.map((t) => `
    <label class="form-label mb-0" for="p-${t.codigo}">${NOMBRE_TIPO[t.codigo]}</label>
    <div class="input-group"><span class="input-group-text">$</span>
    <input type="number" min="0" step="100" class="form-control" id="p-${t.codigo}" data-t="${t.codigo}" value="${t.precio}" required></div>`).join('') +
    '<button class="btn btn-success mt-2">Actualizar precios</button>';
}

$('f-precios').onsubmit = async (e) => {
  e.preventDefault();
  const body = {};
  e.target.querySelectorAll('input').forEach((i) => (body[i.dataset.t] = Number(i.value)));
  try { await api('/api/admin/precios', { method: 'PUT', body }); $('ok-precios').textContent = 'Precios actualizados ✔'; setTimeout(() => ($('ok-precios').textContent = ''), 3000); }
  catch (err) { alerta(err.message); }
};

(async () => {
  const u = await cargarNav();
  if (!u) return (location.href = '/login.html');
  if (u.rol !== 'admin') return (location.href = '/');
  const { hoy } = await api('/api/tipos');
  $('fecha').value = hoy;
  $('fecha').onchange = () => $('fecha').value && cargarGrilla();
  cargarPrecios(); cargarGrilla();
})();
