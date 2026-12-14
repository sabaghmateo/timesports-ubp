// Integración mínima con Mercado Pago Checkout Pro vía API REST (sin SDK).
const API = 'https://api.mercadopago.com';
const token = () => process.env.MP_ACCESS_TOKEN || '';
const habilitado = () => !!token();

async function mpFetch(path, opts = {}) {
  const r = await fetch(API + path, {
    ...opts,
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Mercado Pago ${r.status}: ${data.message || JSON.stringify(data)}`);
  return data;
}

async function crearPreferencia(reserva, desc, cliente) {
  const base = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
  const body = {
    items: [{ id: String(reserva.id), title: desc, quantity: 1, currency_id: 'ARS', unit_price: reserva.precio }],
    payer: { name: cliente.nombre, surname: cliente.apellido, email: cliente.email },
    external_reference: String(reserva.id),
    back_urls: {
      success: `${base}/resultado.html`, pending: `${base}/resultado.html`, failure: `${base}/resultado.html`,
    },
    notification_url: `${base}/api/mp/webhook`,
    expires: true,
    expiration_date_to: new Date(reserva.expira_en).toISOString(),
  };
  // auto_return exige back_urls públicas (https); en localhost se omite.
  if (base.startsWith('https')) body.auto_return = 'approved';
  const pref = await mpFetch('/checkout/preferences', { method: 'POST', body: JSON.stringify(body) });
  return { id: pref.id, url: pref.init_point, sandbox_url: pref.sandbox_init_point };
}

const obtenerPago = (id) => mpFetch(`/v1/payments/${encodeURIComponent(id)}`);

module.exports = { habilitado, crearPreferencia, obtenerPago };
