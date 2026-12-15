const $ = (id) => document.getElementById(id);
const NOMBRE_TIPO = { F5: 'Fútbol 5', F7: 'Fútbol 7', F9: 'Fútbol 9' };
const PORC_SENIA = 20;
let reservas = [];
let aCancelar = null;

const alerta = (m) => { $('alerta').textContent = m || ''; $('alerta').classList.toggle('d-none', !m); };
function toast(msg, error) {
  const t = document.createElement('div');
  t.className = 'res-toast' + (error ? ' err' : ''); t.textContent = msg; t.setAttribute('role', 'status');
  document.body.appendChild(t); setTimeout(() => t.remove(), 3500);
}

const activa = (r) => r.estado !== 'cancelada' && !r.pasada;

function badge(r) {
  if (r.estado === 'cancelada') return '<span class="badge-e cancelada">Cancelada</span>';
  if (r.estado === 'pendiente_pago') return '<span class="badge-e pendiente">Pendiente de pago</span>';
  return r.pagado_total ? '<span class="badge-e total">Pagada Total</span>' : '<span class="badge-e confirmada">Confirmada</span>';
}

/** Plazos con cuenta regresiva: seña (15 min) para reservas pendientes y saldo (hasta 2 h antes) para las señadas. */
function plazo(r, act) {
  if (!act) return '';
  if (r.estado === 'pendiente_pago' && r.expira_en)
    return `<div class="res-plazo urgente" role="timer">⏱️ Tenés <strong class="cuenta" data-hasta="${r.expira_en}"></strong> para abonar la seña; si no, el turno se libera automáticamente.</div>`;
  if (r.estado === 'confirmada' && !r.pagado_total) {
    if (r.saldo_vencido)
      return `<div class="res-plazo vencido">⌛ Venció el plazo para pagar el saldo online (límite: ${esc(fechaHoraLarga(r.limite_saldo))}). Abonalo en el complejo antes del partido.</div>`;
    return `<div class="res-plazo" role="timer">💳 Pagá el saldo antes del <strong>${esc(fechaHoraLarga(r.limite_saldo))}</strong> · quedan <strong class="cuenta" data-hasta="${r.limite_saldo}"></strong></div>`;
  }
  return '';
}

/** Actualiza cada segundo las cuentas regresivas; al llegar a cero recarga para reflejar el nuevo estado. */
let recargando = false;
setInterval(() => {
  document.querySelectorAll('.cuenta[data-hasta]').forEach((el) => {
    const falta = Number(el.dataset.hasta) - Date.now();
    el.textContent = formatoRestante(falta);
    if (falta <= 0 && !recargando) { recargando = true; cargar().finally(() => { recargando = false; }); }
  });
}, 1000);

function tarjeta(r) {
  const act = activa(r);
  const pendiente = r.estado === 'pendiente_pago';
  const acciones = [];
  if (act && r.estado === 'confirmada' && !r.pagado_total && !r.saldo_vencido)
    acciones.push(`<button class="btn-tw" data-pagar="${r.id}">Pagar saldo restante (${money(r.saldo_restante)})</button>`);
  if (act && r.estado === 'confirmada' && r.calendar_link)
    acciones.push(r.en_google_calendar
      ? '<span class="badge-e total">📅 En tu Google Calendar</span>'
      : `<button class="btn-tw-ghost" data-cal="${r.id}">📅 Agregar a Google Calendar</button>`);
  if (act) acciones.push(`<button class="btn-tw-ghost btn-tw-danger" data-cancelar="${r.id}">Cancelar reserva</button>`);
  const saldoClase = r.estado === 'cancelada' ? '' : (r.pagado_total ? 'ok' : 'debe');
  return `<article class="res-card ${act ? 'activa' : 'inactiva'}">
    <div class="res-top">
      <div><div class="res-cancha">${esc(NOMBRE_TIPO[r.tipo] || r.tipo)} - ${esc(r.cancha)}</div>
        <div class="res-cuando">${esc(fechaLarga(r.fecha))} · ${esc(r.hora_inicio)} a ${esc(r.hora_fin)}</div></div>
      ${badge(r)}
    </div>
    <div class="res-montos">
      <div class="res-monto"><span>Precio total</span><strong>${money(r.monto_total)}</strong></div>
      <div class="res-monto ${r.senia_abonada ? 'ok' : ''}"><span>Seña abonada (${PORC_SENIA}%)</span><strong>${money(r.senia_abonada)}</strong></div>
      <div class="res-monto ${saldoClase}"><span>Saldo pendiente (${100 - PORC_SENIA}%)</span><strong>${r.estado === 'cancelada' ? '—' : money(r.saldo_restante)}</strong></div>
    </div>
    ${plazo(r, act)}
    ${acciones.length ? `<div class="res-acciones">${acciones.join('')}</div>` : ''}
  </article>`;
}

function pintar() {
  if (!reservas.length) {
    $('contenido').innerHTML = `<div class="res-vacio"><div style="font-size:2.5rem">⚽</div>
      <p class="mb-0">Todavía no tenés reservas.</p><a class="btn-tw" href="/#reservar">Hacer mi primera reserva</a></div>`;
    return;
  }
  const act = reservas.filter(activa).sort((a, b) => (a.fecha + a.hora_inicio).localeCompare(b.fecha + b.hora_inicio));
  const ant = reservas.filter((r) => !activa(r));
  $('contenido').innerHTML =
    `<h2 class="res-seccion">Reservas activas</h2>` +
    (act.length ? `<div class="res-lista">${act.map(tarjeta).join('')}</div>`
      : `<p class="text-white-50">No tenés reservas activas.</p>`) +
    (ant.length ? `<h2 class="res-seccion">Historial</h2><div class="res-lista">${ant.map(tarjeta).join('')}</div>` : '');

  document.querySelectorAll('[data-pagar]').forEach((b) => (b.onclick = () => pagarSaldo(Number(b.dataset.pagar), b)));
  document.querySelectorAll('[data-cal]').forEach((b) => (b.onclick = () => agregarACalendario(Number(b.dataset.cal), b)));
  document.querySelectorAll('[data-cancelar]').forEach((b) => (b.onclick = () => abrirCancelar(Number(b.dataset.cancelar))));
}

async function cargar() {
  try { reservas = (await api('/api/reservas/mias')).reservas; alerta(''); pintar(); }
  catch (e) { alerta(e.message); }
}

async function pagarSaldo(id, btn) {
  btn.disabled = true; const txt = btn.textContent; btn.textContent = 'Procesando…';
  try {
    const r = await api(`/api/reservas/${id}/pagar-saldo`, { method: 'POST' });
    if (r.pago && r.pago.url) { location.href = r.pago.url; return; }   // Mercado Pago real
    toast('¡Saldo abonado! Tu reserva está paga en su totalidad.');
    await cargar();
  } catch (e) { toast(e.message, true); btn.disabled = false; btn.textContent = txt; }
}

function abrirCancelar(id) {
  aCancelar = reservas.find((r) => r.id === id);
  if (!aCancelar) return;
  $('dlg-c-msg').textContent = aCancelar.senia_abonada > 0
    ? `Si cancelas la reserva, perderás el monto abonado en concepto de seña (${PORC_SENIA}%) y no se realizará devolución. ¿Deseas cancelar de todas formas?`
    : '¿Deseas cancelar esta reserva? El turno quedará libre para otros usuarios.';
  $('dlg-c-si').textContent = aCancelar.senia_abonada > 0 ? 'Sí, cancelar y perder seña' : 'Sí, cancelar reserva';
  $('dlg-cancelar').showModal();
}

const dlg = $('dlg-cancelar');
$('dlg-c-volver').onclick = () => dlg.close();
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
$('dlg-c-si').onclick = async () => {
  const r = aCancelar; if (!r) return;
  $('dlg-c-si').disabled = true;
  try {
    await api(`/api/reservas/${r.id}/cancelar`, { method: 'POST' });
    dlg.close(); toast('Reserva cancelada. El turno quedó libre.'); await cargar();
  } catch (e) { dlg.close(); toast(e.message, true); }
  finally { $('dlg-c-si').disabled = false; aCancelar = null; }
};

// Resultado del flujo OAuth de Google Calendar (/api/google/callback redirige con ?gcal=...).
const MSG_GCAL = { ok: ['¡Listo! El turno se agregó a tu Google Calendar.'], cancelado: ['No se vinculó tu cuenta de Google.', true],
  error: ['No pudimos agregar el evento a Google Calendar. Probá de nuevo.', true], sin_config: ['Google Calendar no está disponible por ahora.', true] };
const g = MSG_GCAL[new URLSearchParams(location.search).get('gcal')];
if (g) { toast(g[0], g[1]); history.replaceState(null, '', location.pathname); }

cargarNav().then((u) => { if (!u) location.replace('/login.html'); else if (u.rol === 'admin') location.replace('/admin.html'); else cargar(); });
