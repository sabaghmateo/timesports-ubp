const $ = (id) => document.getElementById(id);
const estado = { tipo: null, fecha: null, horario: null, cliente: null, cancha: null, precios: {}, usuario: null, enviando: false };

function alerta(msg) { const a = $('alerta'); a.textContent = msg || ''; a.classList.toggle('d-none', !msg); if (msg) window.scrollTo({ top: 0, behavior: 'smooth' }); }

function irA(n) {
  alerta('');
  ['paso1', 'paso2', 'paso3', 'exito'].forEach((p, i) => $(p).classList.toggle('d-none', n !== i + 1));
  document.querySelectorAll('.steps .s').forEach((el) => {
    const s = Number(el.dataset.s);
    el.classList.toggle('activo', s === n); el.classList.toggle('hecho', s < n);
  });
}

function mostrarWizard() { $('home').classList.add('d-none'); $('wizard').classList.remove('d-none'); irA(1); }

async function init() {
  estado.usuario = await cargarNav();
  const { tipos, hoy } = await api('/api/tipos');
  tipos.forEach((t) => (estado.precios[t.codigo] = t.precio));
  $('fecha').min = hoy;
  $('tipos').innerHTML = tipos.map((t) => `
    <div class="col-4"><div class="tipo-card" data-t="${t.codigo}" role="button" tabindex="0">
      <div class="num">${t.codigo.slice(1)}</div><div class="fw-semibold">${esc(t.nombre)}</div>
      <div class="text-success fw-bold">${money(t.precio)}</div></div></div>`).join('');
  document.querySelectorAll('.tipo-card').forEach((c) => {
    const sel = () => elegirTipo(c.dataset.t);
    c.onclick = sel; c.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sel(); } };
  });
  if (estado.usuario) {
    ['nombre', 'apellido', 'email', 'telefono'].forEach((k) => ($(k).value = estado.usuario[k] === '-' ? '' : estado.usuario[k]));
    $('email').readOnly = true;
  }
  const dlg = $('dlg-login');
  $('dlg-cerrar').onclick = () => dlg.close();
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); }); // clic en el fondo
  if (estado.usuario && estado.usuario.rol === 'admin') $('btn-iniciar').textContent = 'Ver reservas';
  $('btn-iniciar').onclick = () => {
    if (!estado.usuario) return dlg.showModal();                          // sin sesión: no avanza
    if (estado.usuario.rol === 'admin') return (location.href = '/admin.html');
    mostrarWizard();
  };
  if (location.hash === '#reservar') $('btn-iniciar').click();
}

function elegirTipo(t) {
  estado.tipo = t; estado.horario = null;
  document.querySelectorAll('.tipo-card').forEach((c) => c.classList.toggle('sel', c.dataset.t === t));
  $('bloque-fecha').classList.remove('d-none');
  if ($('fecha').value) cargarHoras(); else $('bloque-horas').classList.add('d-none');
  validarP1();
}

async function cargarHoras() {
  estado.fecha = $('fecha').value; estado.horario = null; validarP1();
  if (!estado.fecha || !estado.tipo) return;
  try {
    const { horarios } = await api(`/api/disponibilidad?tipo=${estado.tipo}&fecha=${estado.fecha}`);
    $('bloque-horas').classList.remove('d-none');
    $('horas').innerHTML = horarios.map((h) => `
      <button type="button" class="btn slot ${h.disponible ? 'libre' : 'ocupado'}" data-id="${h.id}" data-ini="${h.hora_inicio}" data-fin="${h.hora_fin}" ${h.disponible ? '' : 'disabled'}>
        ${h.hora_inicio}</button>`).join('');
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
  alerta(''); cargarHoras();
});
$('p1-sig').onclick = () => irA(2);
$('p2-volver').onclick = () => irA(1);

$('form-datos').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  if (!f.checkValidity()) { f.classList.add('was-validated'); return; }
  estado.cliente = { nombre: $('nombre').value.trim(), apellido: $('apellido').value.trim(), email: $('email').value.trim(), telefono: $('telefono').value.trim() };
  try {
    const p = await api(`/api/previsualizar?tipo=${estado.tipo}&fecha=${estado.fecha}&horario=${estado.horario.id}`);
    estado.cancha = p.cancha; estado.precio = p.precio;
    pintarResumen(); irA(3);
  } catch (err) {
    if (err.status === 409) { irA(1); cargarHoras(); }
    alerta(err.message);
  }
});

function pintarResumen() {
  const c = estado.cliente;
  const fila = (k, v) => `<dt class="col-sm-4">${k}</dt><dd class="col-sm-8">${esc(v)}</dd>`;
  $('resumen').innerHTML =
    fila('Fecha', fechaLarga(estado.fecha)) + fila('Horario', `${estado.horario.ini} a ${estado.horario.fin}`) +
    fila('Tipo de cancha', 'Fútbol ' + estado.tipo.slice(1)) + fila('Cancha asignada', estado.cancha) +
    fila('Precio total', money(estado.precio)) + fila('Nombre', c.nombre) + fila('Apellido', c.apellido) +
    fila('Email', c.email) + fila('Teléfono', c.telefono);
}

$('p3-volver').onclick = () => irA(2);
$('p3-cancelar').onclick = () => { if (confirm('¿Cancelar la reserva y volver al inicio?')) location.href = '/'; };
$('p3-confirmar').onclick = async () => {
  if (estado.enviando) return;
  estado.enviando = true; $('p3-confirmar').disabled = true; $('p3-confirmar').textContent = 'Procesando…';
  try {
    const r = await api('/api/reservas', { method: 'POST', body: {
      tipo: estado.tipo, fecha: estado.fecha, id_horario: estado.horario.id, cancha_preferida: estado.cancha, cliente: estado.cliente } });
    if (r.pago && r.pago.url) { location.href = r.pago.url; return; }
    const v = r.reserva;
    $('exito-det').textContent = `Cancha ${v.cancha} · ${fechaLarga(v.fecha)} · ${v.hora_inicio} · ${money(v.precio)}`;
    irA(4);
  } catch (e) {
    if (e.status === 409) { irA(1); cargarHoras(); }
    alerta(e.message);
  } finally {
    estado.enviando = false; $('p3-confirmar').disabled = false; $('p3-confirmar').textContent = 'Confirmar Reserva';
  }
};

init().catch((e) => alerta(e.message));
