-- Esquema normalizado (PostgreSQL / Supabase). Todas las reservas referencian usuario, cancha y horario (FK).
-- Idempotente: se ejecuta en cada arranque (IF NOT EXISTS) y nunca borra datos.

-- Guarda clientes y administradores.
CREATE TABLE IF NOT EXISTS usuarios ( -- relacion 1 a muchos con reservas(un usuario puede hacer varias reservas)
  id            SERIAL PRIMARY KEY,
  nombre        TEXT NOT NULL,
  apellido      TEXT NOT NULL,
  email         TEXT NOT NULL,                   -- unico sin distinguir mayusculas: ver ux_usuarios_email
  telefono      TEXT NOT NULL,
  password_hash TEXT,                            -- NULL: cliente creado al reservar como invitado
  rol           TEXT NOT NULL DEFAULT 'cliente' CHECK (rol IN ('cliente','admin')),
  creado_en     TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_usuarios_email ON usuarios (lower(email));

-- Define las categorias y tarifas base
CREATE TABLE IF NOT EXISTS tipos_cancha ( -- relacion 1 a muchos con canchas(cada categoria agrupa 3 canchas fisicas)
  codigo  TEXT PRIMARY KEY CHECK (codigo IN ('F5','F7','F9')),
  nombre  TEXT NOT NULL,
  precio  INTEGER NOT NULL CHECK (precio >= 0)   -- precio vigente (en pesos)
);

--representa las 9 canchas fisicas
CREATE TABLE IF NOT EXISTS canchas ( -- pertenece a un tipo_cancha y tiene relacion 1 a muchos con reservas
  id     SERIAL PRIMARY KEY,
  tipo   TEXT NOT NULL REFERENCES tipos_cancha(codigo),
  letra  TEXT NOT NULL CHECK (letra IN ('A','B','C')),
  codigo TEXT NOT NULL UNIQUE,                   -- 5A, 5B, ... 9C
  UNIQUE (tipo, letra)
);

-- catalogo de 10 a 23
CREATE TABLE IF NOT EXISTS horarios ( -- relacion 1 a muchos con reservas(un mismo bloque se reserva distintos dias)
  id          SERIAL PRIMARY KEY,
  hora_inicio TEXT NOT NULL UNIQUE,              -- 'HH:MM'
  hora_fin    TEXT NOT NULL
);

-- Tabla central que cruza toda la operacion
CREATE TABLE IF NOT EXISTS reservas ( -- Relacion N a 1 usuarios,canchas y horarios, y tiene relacion 1 a muchos pagos
  id            SERIAL PRIMARY KEY,
  id_usuario    INTEGER NOT NULL REFERENCES usuarios(id),
  id_cancha     INTEGER NOT NULL REFERENCES canchas(id),
  id_horario    INTEGER NOT NULL REFERENCES horarios(id),
  fecha         TEXT NOT NULL,                   -- 'YYYY-MM-DD'
  precio        INTEGER NOT NULL,                -- monto total histórico al momento de reservar
  monto_senia   INTEGER NOT NULL DEFAULT 0,      -- seña obligatoria (porcentaje vigente al reservar)
  pagado_total  INTEGER NOT NULL DEFAULT 0 CHECK (pagado_total IN (0,1)), -- 1 = saldo ya abonado
  estado        TEXT NOT NULL CHECK (estado IN ('pendiente_pago','confirmada','cancelada')),
  expira_en     BIGINT,                          -- epoch ms; solo para pendiente_pago (plazo de la seña)
  contacto_alt_nombre   TEXT,                    -- contacto alternativo (opcional)
  contacto_alt_telefono TEXT,
  google_event_id       TEXT,                    -- evento en el Google Calendar del cliente
  google_event_id_complejo TEXT,                 -- evento en el calendario del complejo (cuenta conectada por el admin)
  creado_en     TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

-- Cada cobro (seña o saldo) de una reserva. Hoy 'simulado'; con Mercado Pago el
-- webhook pasa el pago a 'aprobado'. El saldo pendiente se deriva de aquí.
CREATE TABLE IF NOT EXISTS pagos ( -- relacion N a 1 reservas (una reserva puede tener hasta 2 pagos aprobados: la senia y el saldo)
  id               SERIAL PRIMARY KEY,
  id_reserva       INTEGER NOT NULL REFERENCES reservas(id),
  concepto         TEXT NOT NULL CHECK (concepto IN ('senia','saldo')),
  monto            INTEGER NOT NULL CHECK (monto >= 0),
  estado           TEXT NOT NULL CHECK (estado IN ('pendiente','aprobado','rechazado')),
  proveedor        TEXT NOT NULL DEFAULT 'simulado' CHECK (proveedor IN ('simulado','mercadopago')),
  mp_preference_id TEXT,
  mp_payment_id    TEXT,
  creado_en        TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);
-- Un concepto solo puede cobrarse una vez por reserva (evita doble cobro).
CREATE UNIQUE INDEX IF NOT EXISTS ux_pago_aprobado ON pagos (id_reserva, concepto) WHERE estado = 'aprobado';
CREATE INDEX IF NOT EXISTS ix_pagos_reserva ON pagos (id_reserva);

-- Garantía a nivel BD contra doble reserva: una cancha/fecha/horario solo puede
-- tener UNA reserva activa. Las canceladas no cuentan.
CREATE UNIQUE INDEX IF NOT EXISTS ux_reserva_activa
  ON reservas (id_cancha, fecha, id_horario)
  WHERE estado IN ('pendiente_pago','confirmada');

CREATE INDEX IF NOT EXISTS ix_reservas_fecha ON reservas (fecha, id_horario);
CREATE INDEX IF NOT EXISTS ix_reservas_usuario ON reservas (id_usuario);

-- Refresh tokens de Google (cifrados con AES-256-GCM en src/gcal.js) para el Calendar del cliente.
CREATE TABLE IF NOT EXISTS google_tokens ( -- relacion 1 a 1 con usuarios
  id_usuario    INTEGER PRIMARY KEY REFERENCES usuarios(id),
  refresh_token TEXT NOT NULL,
  creado_en     TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
);

-- Datos editables del complejo desde el panel de administracion (clave/valor).
-- 'direccion' vacia = aun no cargada: se usa COMPLEJO_DIRECCION (o 'Timesports') como respaldo.
CREATE TABLE IF NOT EXISTS configuracion_complejo (
  clave TEXT PRIMARY KEY,
  valor TEXT NOT NULL DEFAULT ''
);
INSERT INTO configuracion_complejo (clave, valor) VALUES ('direccion', '') ON CONFLICT DO NOTHING;
-- Porcentaje de sena (entero 1-100) que se cobra al reservar; lo edita el administrador.
INSERT INTO configuracion_complejo (clave, valor) VALUES ('porcentaje_senia', '20') ON CONFLICT DO NOTHING;
