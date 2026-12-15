async function api(url, opts = {}) {
  const r = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || 'Error inesperado'); e.status = r.status; throw e; }
  return data;
}
const TZ_NEGOCIO = 'America/Argentina/Buenos_Aires';
/** 'jueves 18 de diciembre, 18:00' en la hora del complejo. */
const fechaHoraLarga = (ms) => new Date(ms).toLocaleString('es-AR', { timeZone: TZ_NEGOCIO, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** Tiempo restante legible: '2 d 3 h', '3 h 20 min' o 'mm:ss' cuando falta menos de una hora. */
function formatoRestante(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${m} min`;
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
const money = (n) => '$' + Number(n).toLocaleString('es-AR');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fechaLarga = (f) => new Date(f + 'T12:00:00').toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

/* ---- Reserva en curso (se conserva si el visitante debe iniciar sesión o registrarse) ---- */
const PENDIENTE = 'tw_reserva';
const guardarPendiente = (p) => sessionStorage.setItem(PENDIENTE, JSON.stringify(p));
function leerPendiente() {
  try { const p = JSON.parse(sessionStorage.getItem(PENDIENTE)); return p && p.tipo && p.fecha && p.horario ? p : null; } catch { return null; }
}
const limpiarPendiente = () => sessionStorage.removeItem(PENDIENTE);

/** Google Calendar: crea el evento si hay cuenta vinculada; si no, vincula (OAuth) o abre el enlace de respaldo. */
async function agregarACalendario(idReserva, btn) {
  const txt = btn.textContent; btn.disabled = true; btn.textContent = 'Agregando…';
  try {
    const r = await api(`/api/reservas/${idReserva}/calendario`, { method: 'POST' });
    if (r.modo === 'vincular') { location.href = r.url; return; }
    if (r.modo === 'agendado') { btn.textContent = '✔ En tu Google Calendar'; return; }
    window.open(r.link, '_blank', 'noopener');
    btn.disabled = false; btn.textContent = txt;
  } catch (e) { btn.disabled = false; btn.textContent = txt; alert(e.message); }
}

/** Pinta la navegación según la sesión. Devuelve el usuario (o null). */
async function cargarNav() {
  const { usuario } = await api('/api/auth/yo');
  const el = document.getElementById('nav-links');
  if (el) {
    el.innerHTML = !usuario
      ? '<li><a href="/login.html?rol=admin">Admin</a></li><li><a href="/login.html">Usuario</a></li>'
      : `<li><span class="nav-user">${esc(usuario.nombre)}</span></li>` +
        (usuario.rol === 'admin' ? '' : '<li><a href="/mis-reservas.html">Reservas</a></li>') +
        '<li><button type="button" class="link-btn" id="btn-salir">Salir</button></li>';
    const s = document.getElementById('btn-salir');
    if (s) s.onclick = async () => { await api('/api/auth/logout', { method: 'POST' }); location.href = '/'; };
  }
  return usuario;
}
