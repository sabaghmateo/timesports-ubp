-- Esquema normalizado. Todas las reservas referencian usuario, cancha y horario (FK).
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS usuarios (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre        TEXT NOT NULL,
  apellido      TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  telefono      TEXT NOT NULL,
  password_hash TEXT,                       -- NULL: cliente creado al reservar como invitado
  rol           TEXT NOT NULL DEFAULT 'cliente' CHECK (rol IN ('cliente','admin')),
  creado_en     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tipos_cancha (
  codigo  TEXT PRIMARY KEY CHECK (codigo IN ('F5','F7','F9')),
  nombre  TEXT NOT NULL,
  precio  INTEGER NOT NULL CHECK (precio >= 0)   -- precio vigente (en pesos)
);

CREATE TABLE IF NOT EXISTS canchas (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo   TEXT NOT NULL REFERENCES tipos_cancha(codigo),
  letra  TEXT NOT NULL CHECK (letra IN ('A','B','C')),
  codigo TEXT NOT NULL UNIQUE,                   -- 5A, 5B, ... 9C
  UNIQUE (tipo, letra)
);

CREATE TABLE IF NOT EXISTS horarios (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  hora_inicio TEXT NOT NULL UNIQUE,              -- 'HH:MM'
  hora_fin    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reservas (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  id_usuario    INTEGER NOT NULL REFERENCES usuarios(id),
  id_cancha     INTEGER NOT NULL REFERENCES canchas(id),
  id_horario    INTEGER NOT NULL REFERENCES horarios(id),
  fecha         TEXT NOT NULL,                   -- 'YYYY-MM-DD'
  precio        INTEGER NOT NULL,                -- monto total histórico al momento de reservar
  monto_senia   INTEGER NOT NULL DEFAULT 0,      -- seña obligatoria (20% del total)
  pagado_total  INTEGER NOT NULL DEFAULT 0 CHECK (pagado_total IN (0,1)), -- 1 = saldo (80%) ya abonado
  estado        TEXT NOT NULL CHECK (estado IN ('pendiente_pago','confirmada','cancelada')),
  expira_en     INTEGER,                         -- epoch ms; solo para pendiente_pago
  contacto_alt_nombre   TEXT,                    -- contacto alternativo (opcional)
  contacto_alt_telefono TEXT,
  creado_en     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Cada cobro (seña o saldo) de una reserva. Hoy 'simulado'; con Mercado Pago el
-- webhook pasa el pago a 'aprobado'. El saldo pendiente se deriva de aquí.
CREATE TABLE IF NOT EXISTS pagos (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  id_reserva       INTEGER NOT NULL REFERENCES reservas(id),
  concepto         TEXT NOT NULL CHECK (concepto IN ('senia','saldo')),
  monto            INTEGER NOT NULL CHECK (monto >= 0),
  estado           TEXT NOT NULL CHECK (estado IN ('pendiente','aprobado','rechazado')),
  proveedor        TEXT NOT NULL DEFAULT 'simulado' CHECK (proveedor IN ('simulado','mercadopago')),
  mp_preference_id TEXT,
  mp_payment_id    TEXT,
  creado_en        TEXT NOT NULL DEFAULT (datetime('now'))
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
