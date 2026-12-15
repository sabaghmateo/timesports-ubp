const $ = (id) => document.getElementById(id);
const INFO = { F5: '5 vs 5 · 10 jugadores', F7: '7 vs 7 · 14 jugadores', F9: '9 vs 9 · 18 jugadores' };
const estado = { tipo: null, alt: null, nombreTipo: '', fecha: null, horario: null, cliente: null, cancha: null, precio: 0, usuario: null, enviando: false };

function alerta(msg) { const a = $('alerta'); a.textContent = msg || ''; a.classList.toggle('d-none', !msg); if (msg) window.scrollTo({ top: 0, behavior: 'smooth' }); }

function irA(n) {
  alerta('');
  ['paso1', 'paso2', 'paso3', 'exito'].forEach((p, i) => $(p).classList.toggle('d-none', n !== i + 1));
  document.querySelectorAll('.steps-d .s').forEach((el) => {
    const s = Number(el.dataset.s);
    el.classList.toggle('activo', s === n); el.classList.toggle('hecho', s < n);
  });
}

async function init() {
  // La disponibilidad es pública: se puede explorar sin sesión. Solo el administrador no reserva.
  estado.usuario = await cargarNav();
  if (estado.usuario && estado.usuario.rol === 'admin') return location.replace('/admin.html');

  // Tipo de cancha recibido por la URL (?tipo=F5|F7|F9); si no es válido, a la selección.
  const codigo = (new URLSearchParams(location.search).get('tipo') || '').toUpperCase();
  const { tipos, hoy } = await api('/api/tipos');
  const t = tipos.find((x) => x.codigo === codigo);
  if (!t) return location.replace('/#reservar');
  estado.tipo = t.codigo; estado.precio = t.precio;
  estado.nombreTipo = t.nombre;
  document.title = `${t.nombre} · Timesports`;
  $('ch-num').textContent = t.codigo.slice(1);
  $('ch-nombre').textContent = t.nombre;
  $('ch-meta').textContent = INFO[t.codigo] || '';
  $('ch-precio').textContent = money(t.precio);
  $('fecha').min = hoy;

  if (estado.usuario) {
    ['nombre', 'apellido', 'email', 'telefono'].forEach((k) => ($(k).value = estado.usuario[k] === '-' ? '' : estado.usuario[k]));
    $('email').readOnly = true;
  }
  irA(1);
  if (estado.usuario && new URLSearchParams(location.search).get('retomar')) await retomar();
}

/** Tras iniciar sesión o registrarse: restaura la selección guardada y salta a la confirmación. */
async function retomar() {
  const p = leerPendiente();
  history.replaceState(null, '', `/reservar.html?tipo=${estado.tipo}`);
  if (!p || p.tipo !== estado.tipo) return;
  limpiarPendiente();
  if (p.fecha < $('fecha').min) return;
  $('fecha').value = p.fecha; $('fecha-lbl').textContent = fechaLarga(p.fecha);
  await cargarHoras();
  const b = document.querySelector(`#horas .libre[data-id="${Number(p.horario.id)}"]`);
  if (!b) return alerta('El horario que habías elegido ya no está disponible. Elegí otro.');
  b.click();
  if ($('form-datos').checkValidity()) await irAConfirmacion(); else irA(2);   // perfil completo: directo al paso final
}

/** Sin sesión: guarda la selección y ofrece iniciar sesión o registrarse. */
function pedirCuenta() {
  guardarPendiente({ tipo: estado.tipo, fecha: estado.fecha, horario: estado.horario });
  $('auth-turno').textContent = `${estado.nombreTipo} · ${fechaLarga(estado.fecha)} · ${estado.horario.ini} a ${estado.horario.fin}`;
  $('dlg-auth').showModal();
}

async function cargarHoras() {
  estado.fecha = $('fecha').value; estado.horario = null; validarP1();
  if (!estado.fecha) return;
  try {
    const { horarios } = await api(`/api/disponibilidad?tipo=${estado.tipo}&fecha=${estado.fecha}`);
    $('bloque-horas').classList.remove('d-none');
    $('horas').innerHTML = horarios.map((h) => `
      <button type="button" class="slot-d ${h.disponible ? 'libre' : 'ocupado'}" data-id="${h.id}" data-ini="${h.hora_inicio}" data-fin="${h.hora_fin}"
        ${h.disponible ? '' : 'disabled'} aria-label="${h.hora_inicio} ${h.disponible ? 'disponible' : 'ocupado'}">${h.hora_inicio}</button>`).join('');
    document.querySelectorAll('#horas .libre').forEach((b) => (b.onclick = () => {
      document.querySelectorAll('#horas .sel').forEach((x) => x.classList.remove('sel'));
      b.classList.add('sel');
      estado.horario = { id: Number(b.dataset.id), ini: b.dataset.ini, fin: b.dataset.fin };
      validarP1();
    }));
  } catch (e) { alerta(e.message); }
}

function validarP1() { $('p1-sig').disabled = !(estado.tipo && estado.fecha && estado.horario); }

$('fecha').addEventListener('change', () => {
  const f = $('fecha').value;
  if (f && f < $('fecha').min) { $('fecha').value = ''; alerta('No se pueden reservar fechas pasadas'); estado.fecha = null; return; }
  alerta(''); $('fecha-lbl').textContent = fechaLarga(f); cargarHoras();
});
$('p1-sig').onclick = () => (estado.usuario ? irA(2) : pedirCuenta());
$('auth-cerrar').onclick = () => $('dlg-auth').close();
$('dlg-auth').addEventListener('click', (e) => { if (e.target === $('dlg-auth')) $('dlg-auth').close(); });
$('p2-volver').onclick = () => irA(1);

$('form-datos').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  if (!f.checkValidity()) { f.classList.add('was-validated'); return; }
  await irAConfirmacion();
});

async function irAConfirmacion() {
  estado.alt = { nombre: $('alt-nombre').value.trim(), telefono: $('alt-tel').value.trim() };
  estado.cliente = { nombre: $('nombre').value.trim(), apellido: $('apellido').value.trim(), email: $('email').value.trim(), telefono: $('telefono').value.trim() };
  try {
    const p = await api(`/api/previsualizar?tipo=${estado.tipo}&fecha=${estado.fecha}&horario=${estado.horario.id}`);
    estado.cancha = p.cancha; estado.precio = p.precio;
    estado.senia = p.monto_senia; estado.saldo = p.saldo_restante; estado.pct = p.porcentaje_senia;
    estado.minutos = p.minutos_retencion; estado.horasSaldo = p.horas_limite_saldo; estado.limiteSaldo = p.limite_saldo;
    pintarResumen(); irA(3);
  } catch (err) {
    if (err.status === 409) { irA(1); cargarHoras(); }
    alerta(err.message);
  }
}

function pintarResumen() {
  const c = estado.cliente, a = estado.alt || {};
  const fila = (k, v) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`;
  const alt = (a.nombre || a.telefono)
    ? fila('Nombre', a.nombre || 'No especificado') + fila('Teléfono', a.telefono || 'No especificado')
    : '<div><dd class="nada">No especificado</dd></div>';
  $('ticket').innerHTML = `
    <div class="ticket-top">
      <div><div class="k">Tu reserva</div>
        <div class="cancha">${esc(estado.nombreTipo)} - Cancha ${esc(estado.cancha)}<small>${esc(fechaLarga(estado.fecha))} · ${esc(estado.horario.ini)} a ${esc(estado.horario.fin)}</small></div></div>
      <div class="ticket-precio"><span>Seña a pagar ahora (${estado.pct}%)</span><strong>${money(estado.senia)}</strong></div>
    </div>
    <div class="ticket-grid">
      <div class="ticket-sec"><h4>Cancha y horario</h4><dl>
        ${fila('Tipo de cancha', estado.nombreTipo)}${fila('Cancha asignada', 'Cancha ' + estado.cancha)}
        ${fila('Fecha', fechaLarga(estado.fecha))}${fila('Horario', estado.horario.ini + ' a ' + estado.horario.fin)}</dl></div>
      <div class="ticket-sec"><h4>Titular de la reserva</h4><dl>
        ${fila('Nombre', c.nombre)}${fila('Apellido', c.apellido)}${fila('Email', c.email)}${fila('Teléfono', c.telefono)}</dl></div>
      <div class="ticket-sec ancho"><h4>Detalle del pago</h4>
        <div class="pago-lineas">
          <div><span>Precio total</span><strong>${money(estado.precio)}</strong></div>
          <div class="destacada"><span>Seña a pagar ahora (${estado.pct}%)</span><strong>${money(estado.senia)}</strong></div>
          <div><span>Saldo restante a abonar (${100 - estado.pct}%)</span><strong>${money(estado.saldo)}</strong></div>
        </div>
        <p class="pago-nota">El saldo se abona después desde <em>Reservas</em>. Si cancelás, la seña no se devuelve.</p></div>
      <div class="ticket-sec ancho"><h4>Contacto alternativo</h4><dl>${alt}</dl></div>
    </div>`;
  pintarAviso();
}

/** Cartel destacado con las condiciones de pago, visible antes de ir a pagar. */
function pintarAviso() {
  const aTiempo = estado.limiteSaldo > Date.now();
  $('aviso-pago').innerHTML = `
    <h3><span aria-hidden="true">⚠️</span> Antes de confirmar, tené en cuenta</h3>
    <ul>
      <li><span class="ic" aria-hidden="true">⏱️</span><div><strong>Tenés ${estado.minutos} minutos para pagar la seña (${estado.pct}%).</strong>
        Para confirmar la reserva es obligatorio abonar <b>${money(estado.senia)}</b> dentro de los ${estado.minutos} minutos de iniciada.
        Si el pago no se acredita en ese plazo, <b>el turno se cancela y se libera automáticamente</b>.</div></li>
      <li><span class="ic" aria-hidden="true">💳</span><div><strong>El saldo (${100 - estado.pct}%) se paga hasta ${estado.horasSaldo} horas antes del partido.</strong>
        ${aTiempo
          ? `Deberás abonar <b>${money(estado.saldo)}</b> desde <em>Mis Reservas</em> como máximo el <b>${esc(fechaHoraLarga(estado.limiteSaldo))}</b> (o en el complejo, según corresponda).`
          : `Como el turno comienza en menos de ${estado.horasSaldo} horas, el saldo de <b>${money(estado.saldo)}</b> se abona en el complejo.`}</div></li>
      <li class="no-reembolso"><span class="ic" aria-hidden="true">🚫</span><div><strong>La seña no es reembolsable</strong> si cancelás la reserva.</div></li>
    </ul>`;
}

$('p3-volver').onclick = () => irA(2);
const dlgC = $('dlg-cancelar');
$('p3-cancelar').onclick = () => dlgC.showModal();
$('dlg-c-no').onclick = () => dlgC.close();
$('dlg-c-si').onclick = () => (location.href = '/');
dlgC.addEventListener('click', (e) => { if (e.target === dlgC) dlgC.close(); });
$('p3-confirmar').onclick = async () => {
  if (estado.enviando) return;
  estado.enviando = true; $('p3-confirmar').disabled = true; $('p3-confirmar').textContent = 'Procesando…';
  try {
    const r = await api('/api/reservas', { method: 'POST', body: {
      tipo: estado.tipo, fecha: estado.fecha, id_horario: estado.horario.id, cancha_preferida: estado.cancha, cliente: estado.cliente,
      contacto_alt: estado.alt } });
    if (r.pago && r.pago.url) { location.href = r.pago.url; return; }
    const v = r.reserva;
    $('exito-det').textContent = `${estado.nombreTipo} - Cancha ${v.cancha} · ${fechaLarga(v.fecha)} · ${v.hora_inicio}`;
    $('exito-pago').innerHTML = `Seña abonada <strong>${money(v.senia_abonada)}</strong> · Saldo pendiente <strong>${money(v.saldo_restante)}</strong>`;
    $('exito-cal').innerHTML = v.calendar_link
      ? `<button type="button" class="btn-tw-ghost" id="btn-gcal" style="width:auto;padding:.7rem 1.6rem">📅 Agregar a Google Calendar</button>` : '';
    if (v.calendar_link) $('btn-gcal').onclick = (ev) => agregarACalendario(v.id, ev.currentTarget);
    irA(4);
  } catch (e) {
    if (e.status === 401) { guardarPendiente({ tipo: estado.tipo, fecha: estado.fecha, horario: estado.horario }); return (location.href = '/login.html?volver=reservar'); }
    if (e.status === 409) { irA(1); cargarHoras(); }
    alerta(e.message);
  } finally {
    estado.enviando = false; $('p3-confirmar').disabled = false; $('p3-confirmar').textContent = 'Confirmar Reserva';
  }
};

init().catch((e) => alerta(e.message));
