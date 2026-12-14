const $ = (id) => document.getElementById(id);
const INFO = { F5: { jug: 10, vs: '5 vs 5' }, F7: { jug: 14, vs: '7 vs 7' }, F9: { jug: 18, vs: '9 vs 9' } };

function abrirTipos() {
  $('home').classList.add('d-none'); $('vista-tipos').classList.remove('d-none');
  history.replaceState(null, '', '#reservar'); window.scrollTo(0, 0);
  const primera = document.querySelector('.tipo-card-dark'); if (primera) primera.focus({ preventScroll: true });
}
function cerrarTipos() {
  $('vista-tipos').classList.add('d-none'); $('home').classList.remove('d-none');
  history.replaceState(null, '', location.pathname); window.scrollTo(0, 0);
}

function pintarTipos(tipos) {
  $('tipo-grid').innerHTML = tipos.map((t) => {
    const i = INFO[t.codigo] || { jug: '', vs: '' };
    return `<a class="tipo-card-dark" href="/reservar.html?tipo=${encodeURIComponent(t.codigo)}" aria-label="${esc(t.nombre)}, ${money(t.precio)} por turno">
      <span class="tc-num">${esc(t.codigo.slice(1))}</span>
      <span class="tc-nombre">${esc(t.nombre)}</span>
      <span class="tc-meta">${i.vs} · ${i.jug} jugadores</span>
      <span class="tc-precio">${money(t.precio)}<small> / turno de 1 hora</small></span>
      <span class="tc-cta">Elegir cancha <span aria-hidden="true">→</span></span>
    </a>`;
  }).join('');
}

async function init() {
  const usuario = await cargarNav();
  const dlg = $('dlg-login');
  $('dlg-cerrar').onclick = () => dlg.close();
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); }); // clic en el fondo
  if (usuario && usuario.rol === 'admin') $('btn-iniciar').textContent = 'Ver reservas';

  $('btn-iniciar').onclick = () => {
    if (!usuario) return dlg.showModal();                                   // sin sesión: no avanza
    if (usuario.rol === 'admin') return (location.href = '/admin.html');
    abrirTipos();
  };
  $('tipos-volver').onclick = cerrarTipos;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('vista-tipos').classList.contains('d-none') && !dlg.open) cerrarTipos(); });

  try {
    const { tipos } = await api('/api/tipos');
    pintarTipos(tipos);
  } catch (e) { $('tipo-grid').innerHTML = `<p class="text-danger">No se pudieron cargar las canchas: ${esc(e.message)}</p>`; }

  if (location.hash === '#reservar') $('btn-iniciar').click();
}

init();
