# Reserva de Canchas de Fútbol (UBP)

Sistema web para reservar canchas de Fútbol 5, 7 y 9 (3 canchas físicas por tipo: A, B, C), con panel de administración y pago por Mercado Pago (Checkout Pro).

**Stack:** Node.js ≥ 22.5 (probado en 24) · Express · PostgreSQL (Supabase en producción mediante `DATABASE_URL`; en local, PostgreSQL embebido con PGlite, sin instalar nada) · Bootstrap 5.

## Puesta en marcha

```bash
npm install
cp .env.example .env      # Windows PowerShell: Copy-Item .env.example .env
# editar .env (JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD, MP_ACCESS_TOKEN)
npm run db:init           # crea esquema, 9 canchas, horarios, precios y admin (idempotente)
npm start                 # http://localhost:3000
```

`npm start` también ejecuta la inicialización si la base no existe. Para pruebas automáticas: `npm test`.

- **Administrador inicial:** el definido en `ADMIN_EMAIL` / `ADMIN_PASSWORD` (por defecto `admin@canchas.local` / `Admin1234!`; cambiarlo).
- **Base de datos:** PostgreSQL. Con `DATABASE_URL` (Supabase) se usa el driver `pg`; sin ella, en desarrollo, PostgreSQL embebido (PGlite) en `data/pgdata` (ignorado por git). Esquema en `db/schema.sql`; `npm run db:init` y el arranque lo aplican de forma idempotente y nunca borran reservas.
- Horarios: turnos de 1 hora, 10:00 a 23:00. Se editan en `src/db.js` (`init`). Precios iniciales: F5 $25.000, F7 $35.000, F9 $45.000 (editables desde el panel).

## Pantallas

| Ruta | Descripción |
|---|---|
| `/` | Home con botón "Haga su reserva" y asistente de 3 pasos |
| `/login.html` | Login y registro unificados; redirige según rol (cliente → Mis reservas, admin → Panel) |
| `/mis-reservas.html` | Reservas del cliente, con cancelación |
| `/admin.html` | Grilla diaria 5A…9C (verde/rojo, tooltip con nombre y apellido, click en un turno para ver la ficha del cliente; el admin no cancela reservas), recaudación por cancha y total, actualización de precios |

## Reglas de negocio implementadas

- **Asignación automática:** al confirmar se asigna la primera cancha libre (A, B, C). El horario es rojo solo si las 3 están ocupadas. Los turnos pasados del día actual también se bloquean.
- **Sin doble reserva:** la reserva se crea dentro de una transacción `BEGIN IMMEDIATE` y además existe un índice único parcial `(id_cancha, fecha, id_horario)` sobre reservas activas: aunque falle la lógica, la base rechaza duplicados.
- **Precio histórico:** cada reserva guarda el precio vigente al reservar; cambiar precios solo afecta reservas nuevas.
- **Integridad:** toda reserva tiene `id_usuario`, `id_cancha` e `id_horario` con clave foránea. Si alguien reserva sin cuenta, se crea un usuario sin contraseña (se puede activar luego registrándose con el mismo email).
- **Estados:** `pendiente_pago` → `confirmada` / `cancelada`. Una reserva pendiente retiene el turno `MINUTOS_RETENCION` (15 por defecto) y luego se libera sola.
- **Seña configurable / saldo:** al confirmar se cobra una seña (20% por defecto; el administrador la cambia desde su panel y se guarda en `configuracion_complejo.porcentaje_senia`; solo afecta reservas nuevas). La reserva guarda `precio` (total histórico), `monto_senia` y `pagado_total`; cada cobro queda en la tabla `pagos` (concepto `senia` o `saldo`, con un índice único que impide cobrar dos veces lo mismo). Desde **Reservas** el cliente paga el saldo restante.
- **Cancelación:** el cliente puede cancelar turnos que aún no comenzaron; el turno se libera y la **seña no se devuelve** (queda registrada en `pagos`).
- **Recaudación:** el panel suma lo efectivamente cobrado (seña abonada + saldo si está pagado) de las reservas no canceladas del día.

## Mercado Pago (Checkout Pro)

1. Crear una aplicación en <https://www.mercadopago.com.ar/developers> y copiar el **Access Token de prueba** (`TEST-...`) en `MP_ACCESS_TOKEN`. Usar usuarios de prueba (comprador/vendedor) para el Sandbox.
2. Poner en `BASE_URL` una URL pública (p. ej. `ngrok http 3000`), necesaria para el webhook `POST /api/mp/webhook` y las URLs de retorno.
3. Flujo: "Confirmar Reserva" crea la reserva `pendiente_pago` y redirige a Mercado Pago. Al volver (`/resultado.html`) y por webhook, el servidor **consulta el pago a la API de MP** (no confía en los parámetros del navegador), valida referencia y monto y pasa la reserva a `confirmada`. Pago rechazado → `cancelada`.
4. Si `MP_ACCESS_TOKEN` está vacío, el pago se **simula**: la seña se da por aprobada, la reserva queda `confirmada` y "Pagar saldo restante" marca `pagado_total` (útil para desarrollo).
5. Con token real se cobran dos conceptos, cada uno con su preferencia (`external_reference` = `<idReserva>:senia` o `<idReserva>:saldo`): la seña al confirmar (la reserva queda `pendiente_pago` hasta que se apruebe) y el saldo desde **Reservas**. El webhook valida el monto de cada concepto.

## Estructura

```
db/schema.sql, db/init.js     esquema y script de carga
src/server.js                 app Express
src/db.js, src/reservas.js    acceso a datos, transacciones, disponibilidad, grilla
src/mp.js, src/routes/*       Mercado Pago y API REST
public/                       frontend (HTML + Bootstrap 5 + JS)
test/                         tests de integración
```

## Notas

- Bootstrap se carga desde CDN (jsDelivr); requiere conexión a internet en el navegador.
- Para producción: definir `JWT_SECRET` fuerte, servir por HTTPS (la cookie pasa a `secure` si `BASE_URL` es https) y definir `DATABASE_URL` (en producción es obligatoria: el disco de Render es efímero).
