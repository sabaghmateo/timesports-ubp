const $ = (i) => document.getElementById(i);
const alerta = (m) => { $('alerta').textContent = m || ''; $('alerta').classList.toggle('d-none', !m); };
const NOMBRE_TIPO = { F5: 'Fútbol 5', F7: 'Fútbol 7', F9: 'Fútbol 9' };
const PAGO = { senia: 'Señado', total: 'Pagado' };
let datos = null;

const dia = (f, n) => { const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
// Lecturas defensivas: nunca se imprime "undefined" aunque falte algún campo.
const montoTotal = (r) => Number(r.monto_total ?? r.precio ?? 0);   // precio histórico guardado en la reserva
const cobradoDe = (r) => Number(r.cobrado ?? r.senia_abonada ?? 0);
const estadoDe = (r) => (r.estado_pago === 'total' || r.pagado_total ? 'total' : 'senia');
const clase = estadoDe;

async function cargarGrilla() {
  alerta('');
  try {
    const g = (datos = await api('/api/admin/grilla?fecha=' + $('fecha').value));
    const pasado = g.fecha < g.hoy ? ' pasado' : '';
    // Encabezado en dos filas: grupo por categoría (Fútbol 5/7/9) y, debajo, cada cancha física.
    const grupos = [...new Set(g.canchas.map((c) => c.tipo))];
    let h = '<thead><tr><th class="hora" rowspan="2">Hora</th>' +
      grupos.map((t, i) => `<th class="grp ${t.toLowerCase()}${i ? ' sep' : ''}" colspan="${g.canchas.filter((c) => c.tipo === t).length}">Canchas ${NOMBRE_TIPO[t] || t}</th>`).join('') +
      '</tr><tr>' +
      g.canchas.map((c, i) => `<th class="g2${i % 3 === 0 && i ? ' sep' : ''}" scope="col"><small>Cancha</small><b>${c.codigo}</b></th>`).join('') +
      '</tr></thead><tbody>';
    for (const hr of g.horarios) {
      h += `<tr><td class="hora">${hr.hora_inicio}</td>`;
      g.canchas.forEach((c, i) => {
        const sep = i % 3 === 0 && i ? ' sep' : '';
        const r = g.celdas[`${c.codigo}|${hr.hora_inicio}`];
        if (!r) { h += `<td class="cel libre${pasado}${sep}" aria-label="${c.codigo} ${hr.hora_inicio} libre"></td>`; return; }
        h += `<td class="cel res ${clase(r)}${pasado}${sep}" tabindex="0" role="button" data-id="${r.id}" data-k="${c.codigo}|${hr.hora_inicio}"
              aria-label="${esc(c.codigo + ' ' + hr.hora_inicio + ' ' + r.cliente + ', ' + PAGO[estadoDe(r)])}">
              <span>${esc(r.apellido)}</span><small>${estadoDe(r) === 'total' ? '100%' : r.porcentaje_senia + '%'}</small></td>`;
      });
      h += '</tr>';
    }
    h += '</tbody><tfoot><tr><td class="hora">Caja</td>' +
      g.canchas.map((c) => `<td title="Cobrado en ${c.codigo}">${money(g.totales[c.codigo])}</td>`).join('') + '</tr></tfoot>';
    $('grilla').innerHTML = h;

    const rs = Object.values(g.celdas).filter(Boolean);
    $('total-general').textContent = money(g.total_general);
    $('k-res').textContent = rs.length;

    $('kpi-caja').disabled = false;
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
    <div class="est ${clase(r)}">${PAGO[estadoDe(r)]}</div>
    <div>${money(montoTotal(r))} - cobrado ${money(cobradoDe(r))}</div><div class="hint">Clic para ver la ficha</div>`;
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

/* ---------- Desglose de caja (clic en "Total en caja del día") ---------- */
const dlgCaja = $('dlg-caja');
dlgCaja.addEventListener('click', (e) => { if (e.target === dlgCaja) dlgCaja.close(); });
$('caja-cerrar').onclick = () => dlgCaja.close();
$('kpi-caja').onclick = () => {
  if (!datos) return;
  const rs = Object.values(datos.celdas).filter(Boolean);
  const grupo = (est) => { const l = rs.filter((r) => estadoDe(r) === est); return { n: l.length, caja: l.reduce((a, r) => a + cobradoDe(r), 0) }; };
  const s = grupo('senia'), t = grupo('total');
  $('caja-fecha').textContent = fechaLarga(datos.fecha);
  $('caja-det').innerHTML = `
    <div class="d-fila senia"><i class="sw senia"></i><span>Señadas</span><strong>${s.n}</strong><em>${money(s.caja)}</em></div>
    <div class="d-fila total"><i class="sw total"></i><span>Pagadas al 100%</span><strong>${t.n}</strong><em>${money(t.caja)}</em></div>
    <div class="d-fila suma"><span>Total en caja</span><strong>${s.n + t.n}</strong><em>${money(datos.total_general)}</em></div>`;
  dlgCaja.showModal();
};

/* ---------- Ficha / modal ---------- */
const dlg = $('dlg-ficha');
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

function dd(v, extra = '') { return v ? `<dd class="${extra}">${v}</dd>` : '<dd class="nada">No especificado</dd>'; }

function abrirFicha(r) {
  const total = montoTotal(r), cobrado = cobradoDe(r), pendiente = total - cobrado;
  const est = estadoDe(r);
  $('ficha-body').innerHTML = `
    <div class="ficha-top">
      <div><h2 id="ficha-titulo">${esc(NOMBRE_TIPO[r.tipo] || r.tipo)} - ${esc(r.cancha)}</h2>
        <p>${esc(fechaLarga(r.fecha))} · ${esc(r.hora_inicio)} a ${esc(r.hora_fin)}</p></div>
      <span class="badge-e ${est}">${PAGO[est]}</span>
    </div>
    <div class="ficha-sec"><h4>Cliente</h4><dl>
      <div><dt>Nombre</dt><dd>${esc(r.nombre)}</dd></div><div><dt>Apellido</dt><dd>${esc(r.apellido)}</dd></div>
      <div><dt>Email</dt><dd><a href="mailto:${esc(r.email)}">${esc(r.email)}</a></dd></div>
      <div><dt>Teléfono</dt><dd><a href="tel:${esc(r.telefono)}">${esc(r.telefono)}</a></dd></div></dl></div>
    <div class="ficha-sec"><h4>Contacto alternativo</h4><dl>
      <div><dt>Nombre</dt>${dd(r.contacto_alt_nombre && esc(r.contacto_alt_nombre))}</div>
      <div><dt>Teléfono</dt>${dd(r.contacto_alt_telefono && `<a href="tel:${esc(r.contacto_alt_telefono)}">${esc(r.contacto_alt_telefono)}</a>`)}</div></dl></div>
    <div class="ficha-sec"><h4>Pagos</h4><dl>
      <div><dt>Precio total</dt><dd>${money(total)}</dd></div>
      <div class="monto-ok"><dt>Monto abonado</dt><dd><strong>${money(cobrado)}</strong>${est === 'senia' ? ' (seña)' : ''}</dd></div>
      <div class="${pendiente > 0 ? 'monto-debe' : 'monto-ok'} full"><dt>Saldo pendiente</dt><dd><strong>${money(pendiente)}</strong></dd></div></dl></div>
    <div id="ficha-acc" class="ficha-acc">
      <button type="button" class="btn-tw-ghost" id="f-cerrar" autofocus>Cerrar</button>
    </div>`;
  $('f-cerrar').onclick = () => dlg.close();
  dlg.showModal();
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

/* ---------- Dirección del complejo ---------- */
async function cargarDireccion() {
  try { const c = await api('/api/configuracion'); $('direccion').value = c.direccion; $('porcentaje-senia').value = c.porcentaje_senia; } catch { /* se muestra vacío */ }
}
$('f-senia').onsubmit = async (e) => {
  e.preventDefault();
  const b = e.target.querySelector('button'); b.disabled = true;
  try {
    const r = await api('/api/admin/configuracion', { method: 'PUT', body: { porcentaje_senia: Number($('porcentaje-senia').value) } });
    $('porcentaje-senia').value = r.porcentaje_senia;
    $('ok-senia').textContent = 'Porcentaje de seña guardado ✔'; setTimeout(() => ($('ok-senia').textContent = ''), 3000);
  } catch (err) { alerta(err.message); }
  b.disabled = false;
};
$('f-direccion').onsubmit = async (e) => {
  e.preventDefault();
  const b = e.target.querySelector('button'); b.disabled = true;
  try {
    const r = await api('/api/admin/configuracion', { method: 'PUT', body: { direccion: $('direccion').value } });
    $('direccion').value = r.direccion;
    $('ok-direccion').textContent = 'Dirección guardada ✔'; setTimeout(() => ($('ok-direccion').textContent = ''), 3000);
  } catch (err) { alerta(err.message); }
  b.disabled = false;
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
  cargarPrecios(); cargarDireccion(); cargarGrilla(); cargarGoogle();
})();

/* ---------- Pestañas: Reservas / Estadísticas ---------- */
function mostrarTab(est) {
  $('tab-res').classList.toggle('activo', !est); $('tab-est').classList.toggle('activo', est);
  $('tab-res').setAttribute('aria-selected', String(!est)); $('tab-est').setAttribute('aria-selected', String(est));
  $('vista-reservas').classList.toggle('d-none', est); $('vista-estadisticas').classList.toggle('d-none', !est);
  document.querySelector('.fecha-ctl').classList.toggle('d-none', est);
  if (est) cargarEstadisticas();
}
$('tab-res').onclick = () => mostrarTab(false);
$('tab-est').onclick = () => mostrarTab(true);

/* ---------- Google Calendar del complejo (cuenta conectada por el administrador) ---------- */
const GCAL_AVISOS = { ok: 'Cuenta conectada. Estamos volcando todo el historial de reservas al calendario en segundo plano.',
  cancelado: 'La conexión con Google se canceló.', error: 'No se pudo conectar la cuenta de Google. Intentá nuevamente.', sin_config: 'Faltan GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET en el servidor.' };
const gcalMsg = (m, error) => { $('gcal-msg').textContent = m || ''; $('gcal-msg').style.color = error ? '#ff7a7a' : '#22e07a'; };

async function cargarGoogle() {
  try {
    const e = await api('/api/admin/google');
    $('gcal-desconectado').classList.toggle('d-none', e.conectado);
    $('gcal-conectado').classList.toggle('d-none', !e.conectado);
    $('gcal-estado').textContent = e.conectado ? `Conectado a ${e.email || 'tu cuenta de Google'} (calendario: ${e.calendario})`
      : e.habilitado ? 'No hay ninguna cuenta conectada.' : 'Google no está configurado en el servidor (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).';
    if (!e.habilitado) $('gcal-desconectado').classList.add('d-none');
  } catch (err) { $('gcal-estado').textContent = err.message; }
}
$('f-gcal-sync').onsubmit = async (ev) => {
  ev.preventDefault();
  const b = ev.target.querySelector('button'); b.disabled = true; gcalMsg('Sincronizando…');
  try {
    const r = await api('/api/admin/google/sincronizar', { method: 'POST', body: { desde: $('gcal-desde').value || null, hasta: $('gcal-hasta').value || null } });
    gcalMsg(`${r.sincronizadas} de ${r.total} reservas sincronizadas` + (r.errores ? ` (${r.errores} con error)` : ''), !!r.errores);
  } catch (err) { gcalMsg(err.message, true); }
  b.disabled = false;
};
$('gcal-desconectar').onclick = async () => {
  if (!confirm('Se desconectará la cuenta actual. Al conectar otra cuenta se volcará todo el historial a su nuevo calendario. ¿Continuar?')) return;
  try { await api('/api/admin/google/desconectar', { method: 'POST' }); gcalMsg('Cuenta desconectada.'); } catch (err) { gcalMsg(err.message, true); }
  cargarGoogle();
};
(() => {
  const q = new URLSearchParams(location.search).get('gcal');
  if (q) { gcalMsg(GCAL_AVISOS[q] || '', q !== 'ok'); history.replaceState(null, '', location.pathname); }
})();
