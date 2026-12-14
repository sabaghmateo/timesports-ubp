// Integración con Mercado Pago Checkout Pro vía API REST (sin SDK).
// Soporta dos cobros por reserva: la seña (20%) y el saldo restante (80%).
// El concepto viaja en external_reference con el formato "<idReserva>:<senia|saldo>".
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

const referencia = (idReserva, concepto) => `${idReserva}:${concepto}`;

/** Devuelve { idReserva, concepto }. Las referencias antiguas (solo el id) eran la seña. */
function parsearReferencia(ref) {
  const [id, concepto = 'senia'] = String(ref || '').split(':');
  if (!/^\d+$/.test(id) || !['senia', 'saldo'].includes(concepto)) return null;
  return { idReserva: Number(id), concepto };
}

/**
 * Crea la preferencia de pago de un concepto.
 * @param {{idReserva:number, concepto:'senia'|'saldo', monto:number, titulo:string,
 *          cliente:{nombre,apellido,email}, expiraEn?:number}} p
 */
async function crearPreferencia({ idReserva, concepto, monto, titulo, cliente, expiraEn }) {
  const base = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
  const body = {
    items: [{ id: referencia(idReserva, concepto), title: titulo, quantity: 1, currency_id: 'ARS', unit_price: monto }],
    payer: { name: cliente.nombre, surname: cliente.apellido, email: cliente.email },
    external_reference: referencia(idReserva, concepto),
    back_urls: { success: `${base}/resultado.html`, pending: `${base}/resultado.html`, failure: `${base}/resultado.html` },
    notification_url: `${base}/api/mp/webhook`,
  };
  // La seña vence junto con la retención del turno; el saldo no vence.
  if (expiraEn) { body.expires = true; body.expiration_date_to = new Date(expiraEn).toISOString(); }
  // auto_return exige back_urls públicas (https); en localhost se omite.
  if (base.startsWith('https')) body.auto_return = 'approved';
  const pref = await mpFetch('/checkout/preferences', { method: 'POST', body: JSON.stringify(body) });
  const prueba = token().startsWith('TEST-') && pref.sandbox_init_point;
  return { id: pref.id, url: prueba ? pref.sandbox_init_point : pref.init_point };
}

const obtenerPago = (id) => mpFetch(`/v1/payments/${encodeURIComponent(id)}`);

module.exports = { habilitado, crearPreferencia, obtenerPago, parsearReferencia, referencia };
