const $ = (i) => document.getElementById(i);
const alerta = (m) => { $('alerta').textContent = m || ''; $('alerta').classList.toggle('d-none', !m); };
const NOMBRE_TIPO = { F5: 'Fútbol 5', F7: 'Fútbol 7', F9: 'Fútbol 9' };
const PAGO = { senia: 'Señado 20%', total: 'Pagado total', pendiente: 'Esperando seña' };
let datos = null;

const dia = (f, n) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const clase = (r) => (r.estado_pago === 'total' ? 'total' : r.estado_pago === 'senia' ? 'senia' : 'pend');

async function cargarGrilla() {
  alerta('');
  try {
    const g = (datos = await api('/api/admin/grilla?fecha=' + $('fecha').value));
    const pasado = g.fecha < g.hoy ? ' pasado' : '';
    let h = '<thead><tr><th class="hora">Hora</th>' +
      g.canchas.map((c, i) => `<th class="${i % 3 === 0 && i ? 'sep' : ''}">${c.codigo}</th>`).join('') + '</tr></thead><tbody>';
    for (const hr of g.horarios) {
      h += `<tr><td class="hora">${hr.hora_inicio}</td>`;
      g.canchas.forEach((c, i) => {
        const sep = i % 3 === 0 && i ? ' sep' : '';
        const r = g.celdas[`${c.codigo}|${hr.hora_inicio}`];
        if (!r) { h += `<td class="cel libre${pasado}${sep}" aria-label="${c.codigo} ${hr.hora_inicio} libre"></td>`; return; }
        h += `<td class="cel res ${clase(r)}${pasado}${sep}" tabindex="0" role="button" data-id="${r.id}" data-k="${c.codigo}|${hr.hora_inicio}"
              aria-label="${esc(c.codigo + ' ' + hr.hora_inicio + ' ' + r.cliente + ', ' + PAGO[r.estado_pago])}">
              <span>${esc(r.apellido)}</span><small>${r.estado_pago === 'total' ? '100%' : r.estado_pago === 'senia' ? '20%' : '…'}</small></td>`;
      });
      h += '</tr>';
    }
    h += '</tbody><tfoot><tr><td class="hora">Caja</td>' +
      g.canchas.map((c) => `<td title="Cobrado en ${c.codigo}">${money(g.totales[c.codigo])}</td>`).join('') + '</tr></tfoot>';
    $('grilla').innerHTML = h;

    const rs = Object.values(g.celdas).filter(Boolean);
    $('total-general').textContent = money(g.total_general);
    $('k-res').textContent = rs.length;
    $('k-senia').textContent = rs.filter((r) => r.estado_pago === 'senia').length;
    $('k-total').textContent = rs.filter((r) => r.estado_pago === 'total').length;
    $('k-saldo').textContent = money(rs.reduce((a, r) => a + (r.monto_total - r.cobrado), 0));

    document.querySelectorAll('td.res').forEach((td) => {
      const r = g.celdas[td.dataset.k];
      td.addEventListener('mouseenter', (e) => mostrarTip(r, e));
      td.addEventListener('mousemove', moverTip);
      td.addEventListener('mouseleave', ocultarTip);
      td.addEventListener('focus', () => { const b = td.getBoundingClientRect(); mostrarTip(r, { clientX: b.right, clientY: b.top }); });
      td.addEventListener('blur', ocultarTip);
      td.addEventListener('click', () => { ocultarTip(); abrirFicha(r); });
      td.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ocultarTip(); abrirFicha(r); } });
    });
  } catch (e) { alerta(e.message); }
}

/* ---------- Tooltip ---------- */
function mostrarTip(r, e) {
  const t = $('tip');
  t.innerHTML = `<b>${esc(r.nombre)} ${esc(r.apellido)}</b><div>✉ ${esc(r.email)}</div><div>☎ ${esc(r.telefono)}</div>
    <div class="est ${clase(r)}">${PAGO[r.estado_pago]} · cobrado ${money(r.cobrado)}</div><div class="hint">Clic para ver la ficha</div>`;
  t.classList.add('on'); moverTip(e);
}
function moverTip(e) {
  const t = $('tip'); const w = t.offsetWidth, h = t.offsetHeight;
  let x = e.clientX + 16, y = e.clientY + 16;
  if (x + w > innerWidth - 8) x = e.clientX - w - 16;
  if (y + h > innerHeight - 8) y = e.clientY - h - 16;
  t.style.left = Math.max(8, x) + 'px'; t.style.top = Math.max(8, y) + 'px';
}
const ocultarTip = () => $('tip').classList.remove('on');

/* ---------- Ficha / modal ---------- */
const dlg = $('dlg-ficha');
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

function dd(v, extra = '') { return v ? `<dd class="${extra}">${v}</dd>` : '<dd class="nada">No especificado</dd>'; }

function abrirFicha(r) {
  const pendiente = r.monto_total - r.cobrado;
  const badgeCls = r.estado_pago === 'total' ? 'total' : r.estado_pago === 'senia' ? 'senia' : 'pendiente';
  $('ficha-body').innerHTML = `
    <div class="ficha-top">
      <div><h2 id="ficha-titulo">${esc(NOMBRE_TIPO[r.tipo] || r.tipo)} - ${esc(r.cancha)}</h2>
        <p>${esc(fechaLarga(r.fecha))} · ${esc(r.hora_inicio)} a ${esc(r.hora_fin)}</p></div>
      <span class="badge-e ${badgeCls}">${PAGO[r.estado_pago]}</span>
    </div>
    <div class="ficha-sec"><h4>Cliente</h4><dl>
      <div><dt>Nombre</dt><dd>${esc(r.nombre)}</dd></div><div><dt>Apellido</dt><dd>${esc(r.apellido)}</dd></div>
      <div><dt>Email</dt><dd><a href="mailto:${esc(r.email)}">${esc(r.email)}</a></dd></div>
      <div><dt>Teléfono</dt><dd><a href="tel:${esc(r.telefono)}">${esc(r.telefono)}</a></dd></div></dl></div>
    <div class="ficha-sec"><h4>Contacto alternativo</h4><dl>
      <div><dt>Nombre</dt>${dd(r.contacto_alt_nombre && esc(r.contacto_alt_nombre))}</div>
      <div><dt>Teléfono</dt>${dd(r.contacto_alt_telefono && `<a href="tel:${esc(r.contacto_alt_telefono)}">${esc(r.contacto_alt_telefono)}</a>`)}</div></dl></div>
    <div class="ficha-sec"><h4>Pagos</h4><dl>
      <div><dt>Precio total</dt><dd>${money(r.monto_total)}</dd></div>
      <div class="monto-ok"><dt>Monto abonado</dt><dd><strong>${money(r.cobrado)}</strong>${r.estado_pago === 'senia' ? ` (seña ${money(r.senia_abonada)})` : ''}</dd></div>
      <div class="${pendiente > 0 ? 'monto-debe' : 'monto-ok'} full"><dt>Saldo pendiente</dt><dd><strong>${money(pendiente)}</strong></dd></div></dl></div>
    <div id="ficha-acc" class="ficha-acc">
      <button type="button" class="btn-tw-ghost" id="f-cerrar" autofocus>Cerrar</button>
      <button type="button" class="btn-tw-ghost btn-tw-danger" id="f-cancelar">Cancelar reserva</button>
    </div>`;
  $('f-cerrar').onclick = () => dlg.close();
  $('f-cancelar').onclick = () => confirmarCancelacion(r);
  dlg.showModal();
}

function confirmarCancelacion(r) {
  $('ficha-acc').insertAdjacentHTML('beforebegin',
    `<div class="aviso" role="alert">Vas a cancelar la reserva de <b>${esc(r.nombre)} ${esc(r.apellido)}</b>. El horario quedará libre.
     Los pagos ya registrados (${money(r.cobrado)}) no se devuelven automáticamente.</div>`);
  $('ficha-acc').innerHTML = `<button type="button" class="btn-tw" id="f-volver">Volver</button>
    <button type="button" class="btn-tw-ghost btn-tw-danger" id="f-si">Sí, cancelar y liberar horario</button>`;
  $('f-volver').onclick = () => abrirFicha(r);
  $('f-si').onclick = async () => {
    $('f-si').disabled = true;
    try { await api(`/api/admin/reservas/${r.id}/cancelar`, { method: 'POST' }); dlg.close(); cargarGrilla(); }
    catch (e) { dlg.close(); alerta(e.message); }
  };
}

/* ---------- Precios ---------- */
async function cargarPrecios() {
  const { tipos } = await api('/api/admin/precios');
  $('f-precios').innerHTML = tipos.map((t) => `
    <div class="precio-row"><label for="p-${t.codigo}">${NOMBRE_TIPO[t.codigo]}</label>
      <div class="input-group"><span class="input-group-text">$</span>
      <input type="number" min="0" step="100" class="form-control" id="p-${t.codigo}" data-t="${t.codigo}" value="${t.precio}" required></div></div>`).join('') +
    '<button class="btn-tw mt-2" type="submit">Actualizar precios</button>';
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
  if (!u) return (location.href = '/login.html?rol=admin');
  if (u.rol !== 'admin') return (location.href = '/');
  const { hoy } = await api('/api/tipos');
  $('fecha').value = hoy;
  $('fecha').onchange = () => $('fecha').value && cargarGrilla();
  $('f-prev').onclick = () => { $('fecha').value = dia($('fecha').value, -1); cargarGrilla(); };
  $('f-next').onclick = () => { $('fecha').value = dia($('fecha').value, 1); cargarGrilla(); };
  $('f-hoy').onclick = () => { $('fecha').value = hoy; cargarGrilla(); };
  cargarPrecios(); cargarGrilla();
})();
