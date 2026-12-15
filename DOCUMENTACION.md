# Timesports — Documentación Técnica

Sistema integral de gestión y reserva de canchas de fútbol.
**Producción:** <https://timesports-ubp.site>

---

## 1. Visión General y Arquitectura

Timesports es una aplicación **Full-Stack** en **Node.js + Express** que sirve una API REST y el frontend estático desde un único proceso.

| Capa | Tecnología |
|---|---|
| Backend | Node.js ≥ 22.5, Express 4 |
| Persistencia | PostgreSQL en Supabase (driver `pg`); en desarrollo, PostgreSQL embebido (PGlite) |
| Autenticación | JWT (`jsonwebtoken`) en cookie `httpOnly`, contraseñas con `bcryptjs` |
| Frontend | HTML5, CSS3, Bootstrap 5, JavaScript modular (`public/js/*`) |
| Pagos | Mercado Pago Checkout Pro (API REST, sin SDK) |
| Hosting | Render (Web Service) + dominio en Namecheap |

### Estructura del proyecto

```
db/schema.sql, db/init.js     esquema relacional y script de inicialización
src/server.js                 app Express, middlewares y rutas
src/db.js                     conexión PostgreSQL (pg / PGlite), transacciones, init() idempotente
src/reservas.js               reglas de negocio: disponibilidad, asignación, grilla
src/auth.js                   emisión/validación de JWT, guards de rol
src/mp.js                     cliente de Mercado Pago
src/routes/                   auth, publico, reservas, pagos, admin
public/                       frontend (index, reservar, login, mis-reservas, admin, resultado)
test/                         tests de integración (node --test)
```

### Autenticación unificada y roles

- Un único formulario (`/login.html`) atiende **login y registro** para ambos roles.
- Al autenticar, el servidor firma un JWT (`expiresIn: 7d`) y lo entrega en la cookie `sesion` con `httpOnly`, `sameSite=lax` y `secure` cuando `BASE_URL` es `https`.
- El **rol se lee siempre de la base de datos** en cada petición (middleware `cargarUsuario`), nunca del token, por lo que un cambio de rol surte efecto inmediato.
- **Redirección dinámica:** tras el login, `cliente → /mis-reservas.html` y `admin → /admin.html`. Los endpoints `/api/admin/*` están protegidos por rol en el servidor.
- En producción (`NODE_ENV=production`) el servidor **no arranca sin `JWT_SECRET`**.

### API REST (resumen)

| Método y ruta | Acceso | Descripción |
|---|---|---|
| `POST /api/auth/registro`, `/login`, `/logout`; `GET /api/auth/yo` | Público | Sesión |
| `GET /api/tipos`, `/api/disponibilidad`, `/api/previsualizar` | Público | Catálogo y disponibilidad |
| `POST /api/reservas` | Cliente | Crea reserva `pendiente_pago` y preferencia de pago |
| `GET /api/reservas/mias` | Cliente | Mis reservas |
| `POST /api/reservas/:id/cancelar` | Cliente | Cancela un turno futuro |
| `POST /api/reservas/:id/pagar-saldo` | Cliente | Genera cobro del 80 % restante |
| `POST /api/mp/webhook`, `GET /api/pagos/verificar` | Mercado Pago / retorno | Confirmación de pagos |
| `GET /api/admin/grilla`, `GET/PUT /api/admin/precios`, `GET /api/admin/estadisticas` | Admin | Panel de administración (solo consulta de reservas) |

---

## 2. Módulo de Usuario y Flujo de Reservas

### Canchas físicas

Nueve canchas en tres categorías, cada una con tres unidades:

| Categoría | Canchas | Precio inicial |
|---|---|---|
| Fútbol 5 | 5A, 5B, 5C | $25.000 |
| Fútbol 7 | 7A, 7B, 7C | $35.000 |
| Fútbol 9 | 9A, 9B, 9C | $45.000 |

Turnos de 1 hora, de 10:00 a 23:00.

### Asistente de reserva (3 pasos)

1. **Categoría y fecha:** el selector de fecha **bloquea días pasados**; en el día actual también se bloquean los horarios que ya comenzaron.
2. **Horario:** disponibilidad calculada por el servidor en tiempo real.
   - 🟢 **Verde:** queda al menos una cancha libre de esa categoría.
   - 🔴 **Rojo:** las tres canchas están ocupadas.
3. **Confirmación:** datos de contacto (con contacto alternativo opcional), resumen con precio total y **seña (20 % por defecto, editable)**, y redirección al pago.

### Asignación automática y concurrencia

- El usuario elige categoría y horario, **no la cancha**: el sistema asigna la primera libre (A → B → C).
- La reserva se crea dentro de una transacción `BEGIN IMMEDIATE` (lock de escritura), y un **índice único parcial** `(id_cancha, fecha, id_horario)` sobre reservas activas garantiza a nivel de base que no haya doble reserva aunque falle la lógica de aplicación.
- Una reserva `pendiente_pago` retiene el turno `MINUTOS_RETENCION` minutos (15 por defecto) y luego se libera sola.

### Seña y saldo

- **Seña = % configurable** (por defecto 20 %, `configuracion_complejo.porcentaje_senia`, editable en el panel de administrador), cobrada al confirmar. El **saldo** (resto) se paga después. Las reservas existentes conservan su seña.
- El precio se guarda en la reserva al momento de reservar (**precio histórico**).

### Vista "Mis Reservas"

Lista las reservas del cliente con su estado y permite:
- **Pagar saldo:** genera una nueva preferencia de Mercado Pago por el 80 % restante.
- **Cancelar:** solo turnos que aún no comenzaron. El turno se libera y **la seña no se devuelve** (queda registrada en `pagos`).

Estados: `pendiente_pago → confirmada` o `cancelada`.

---

## 3. Panel de Administración (`/admin.html`)

- **Grilla diaria por cancha física:** filas por horario, columnas 5A…9C. Cada celda indica libre / ocupada con semáforo de colores y un **tooltip** con nombre, apellido y datos del cliente.
- **Solo consulta:** al hacer clic en un turno el admin ve la ficha del cliente y los pagos, pero **no puede cancelar**: la cancelación es exclusiva del cliente desde *Mis Reservas*.
- **Arqueo de caja diario:** suma lo **efectivamente cobrado** (seña abonada + saldo si está pagado) de las reservas no canceladas, desglosado **por cancha** y **total** del día.
- **Tarifas por categoría:** `PUT /api/admin/precios` actualiza el precio vigente. Como cada reserva guarda su precio, **el cambio solo afecta reservas nuevas** y el histórico no se altera.

---

## 4. Base de Datos

PostgreSQL (Supabase) con claves foráneas, `CHECK` e índices únicos parciales. Las escrituras de reserva se serializan con `pg_advisory_xact_lock` dentro de una transacción.

```
usuarios(id, nombre, apellido, email UNIQUE, telefono, password_hash, rol[cliente|admin])
tipos_cancha(codigo PK [F5|F7|F9], nombre, precio)
canchas(id, tipo → tipos_cancha, letra[A|B|C], codigo UNIQUE)
horarios(id, hora_inicio UNIQUE, hora_fin)
reservas(id, id_usuario → usuarios, id_cancha → canchas, id_horario → horarios,
         fecha, precio, monto_senia, pagado_total, estado, expira_en, contacto_alt_*)
pagos(id, id_reserva → reservas, concepto[senia|saldo], monto,
      estado[pendiente|aprobado|rechazado], proveedor, mp_preference_id, mp_payment_id)
```

**Integridad:** toda reserva referencia usuario, cancha y horario por FK; `CHECK` en enumerados; índice único `ux_reserva_activa` (sin doble reserva) e índice único `ux_pago_aprobado` (un concepto no puede cobrarse dos veces).

**Inicialización idempotente** (`npm run db:init`, y también al arrancar el servidor):
- `CREATE TABLE/INDEX IF NOT EXISTS` para el esquema.
- `INSERT OR IGNORE` para tipos, las 9 canchas y los horarios.
- El administrador se crea **solo si su email no existe**.
- Nunca ejecuta `DROP` ni `DELETE`: reiniciar el servidor **no borra reservas**.
- Incluye migraciones aditivas (`ALTER TABLE ... ADD COLUMN`) para bases anteriores.

**Variables de entorno:**

| Variable | Uso |
|---|---|
| `PORT` | Puerto HTTP (Render lo inyecta) |
| `BASE_URL` | URL pública; base de retornos y webhook de MP; activa cookies `secure` |
| `JWT_SECRET` | Secreto de firma (obligatorio en producción) |
| `DATABASE_URL` | Cadena de conexión de Supabase (Session pooler). Obligatoria en producción |
| `HORAS_LIMITE_SALDO` | Horas antes del turno hasta las que se puede pagar el saldo online (2) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Administrador inicial |
| `MINUTOS_RETENCION` | Minutos de retención de un turno pendiente |
| `MP_ACCESS_TOKEN` | Credencial de Mercado Pago |

---

## 5. Integración con Mercado Pago (Checkout Pro)

Implementada en `src/mp.js` sobre la API REST de **Preferences** (`POST /checkout/preferences`), sin SDK.

1. **Preferencia dinámica:** al confirmar, el servidor crea una preferencia por el monto de la **seña**. Lleva `external_reference = "<idReserva>:senia"` (o `:saldo`), `back_urls` y `notification_url` derivadas de `BASE_URL`, y vencimiento alineado con la retención del turno.
2. **Sandbox:** con un token `TEST-...` se usa `sandbox_init_point` y las **cuentas de prueba** (comprador/vendedor) de Mercado Pago; el flujo es idéntico al productivo.
3. **Retorno automático:** con `BASE_URL` en `https` se activa `auto_return=approved` y el comprador vuelve a `https://timesports-ubp.site/resultado.html`.
4. **Confirmación segura:** tanto al volver como por **webhook** (`POST /api/mp/webhook`), el servidor **consulta el pago a la API de Mercado Pago** (no confía en parámetros del navegador), valida referencia y monto y recién entonces pasa la reserva a `confirmada`. Pago rechazado → `cancelada`.
5. **Modo simulado:** sin `MP_ACCESS_TOKEN` el pago se simula (útil para desarrollo local).

> Para producción real se reemplaza el token de prueba por el de producción en las variables de Render.

---

## 6. Despliegue en la Nube y Dominio

### CI/CD: GitHub → Render

- Repositorio en GitHub; Render lo conecta como **Web Service** (runtime Node).
- **Build command:** `npm install` · **Start command:** `npm start`.
- Cada `git push` a la rama configurada dispara un **despliegue automático**.
- Variables de entorno cargadas como *Environment Variables* de Render (nunca en el repositorio; `.env` y `CLAUDE.md` están en `.gitignore`): `NODE_ENV=production`, `JWT_SECRET`, `BASE_URL=https://timesports-ubp.site`, `MP_ACCESS_TOKEN`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `DATABASE_URL`.

> **Persistencia:** el disco del plan gratuito de Render es efímero, por eso los datos viven en **PostgreSQL (Supabase)**, fuera de Render. Con `DATABASE_URL` configurada, las reservas sobreviven a reinicios y despliegues; `init()` solo crea lo que falta y nunca borra datos.

### DNS en Namecheap

En *Advanced DNS* del dominio `timesports-ubp.site`:

| Tipo | Host | Valor |
|---|---|---|
| A Record | `@` | IP indicada por Render para dominios personalizados |
| CNAME | `www` | `<servicio>.onrender.com` |

(Los valores exactos los muestra Render en *Settings → Custom Domains*.) Se eliminan registros de estacionamiento que entren en conflicto.

### HTTPS

Render verifica el dominio, **emite y renueva automáticamente el certificado TLS** (Let's Encrypt) y redirige HTTP → HTTPS. Con `BASE_URL` en `https`, las cookies de sesión pasan a `secure` y Mercado Pago acepta las URLs de retorno y webhook.

---

## Anexo: Ciclo de vida de una reserva

```
 Usuario elige categoría, fecha y horario
              │
              ▼
 ¿Fecha/hora pasada? ──sí──► bloqueado (no seleccionable)
              │no
              ▼
 ¿Quedan canchas libres? ──no (3 ocupadas)──► 🔴 rojo
              │sí (🟢 verde)
              ▼
 Confirmar reserva (requiere sesión)
              │
              ▼
 Transacción BEGIN IMMEDIATE: asigna 1ª cancha libre (A→B→C)
 Reserva = pendiente_pago, retiene turno 15 min, seña = 20 %
              │
              ▼
 Servidor crea preferencia MP ──► Usuario paga en Checkout Pro
              │
      ┌───────┴────────────────┐
      ▼                        ▼
 Pago aprobado           Rechazado / vence retención
      │                        │
      ▼                        ▼
 Webhook + verificación   Reserva = cancelada
 contra API de MP         (turno liberado)
 (valida ref. y monto)
      │
      ▼
 Reserva = confirmada · pago 'senia' = aprobado
      │
      ├──► Panel Admin: celda ocupada + tooltip del cliente, suma al arqueo
      │
      └──► Mis Reservas: "Pagar saldo (80 %)" o "Cancelar"
                │
                ▼
         Saldo pagado → pagado_total = 1
```
