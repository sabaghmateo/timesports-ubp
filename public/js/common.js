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
const money = (n) => '$' + Number(n).toLocaleString('es-AR');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fechaLarga = (f) => new Date(f + 'T12:00:00').toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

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
