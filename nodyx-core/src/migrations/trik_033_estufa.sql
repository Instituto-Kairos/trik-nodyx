-- trik_033_estufa.sql
-- Estufa: minigame que substitui o antigo Jardim de votação (feature_seeds,
-- que fica intocado no banco, só sem rota).
--
--   · trik_estufa_species    — catálogo do admin. Y = water_window_hours,
--     Z = required_waters + required_hours (as duas condições juntas).
--   · trik_estufa_plants     — plantas plantadas pelos jogadores (estufa comum).
--   · trik_estufa_waters     — cada rega. Um jogador rega uma planta no máximo
--     X vezes em qualquer janela de Y horas, X = nº de personagens dele.
--   · trik_estufa_inventory  — inventário comum da estufa, por espécie.
--   · trik_estufa_withdrawals — registro dos saques (ervas e flores). Só
--     registro: nada é escrito em trik_character_items.

BEGIN;

CREATE TABLE IF NOT EXISTS trik_estufa_species (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                VARCHAR(100) NOT NULL UNIQUE CHECK (btrim(name) <> ''),
  kind                VARCHAR(10)  NOT NULL CHECK (kind IN ('erva', 'flor', 'outro')),
  icon                VARCHAR(16)  NOT NULL DEFAULT '🌱',
  description         VARCHAR(500),
  water_window_hours  INTEGER NOT NULL CHECK (water_window_hours > 0),
  required_waters     INTEGER NOT NULL CHECK (required_waters >= 0),
  required_hours      INTEGER NOT NULL CHECK (required_hours >= 0),
  yield_quantity      INTEGER NOT NULL DEFAULT 1 CHECK (yield_quantity > 0),
  active              BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trik_estufa_plants (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  species_id    UUID NOT NULL REFERENCES trik_estufa_species(id) ON DELETE RESTRICT,
  planted_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  planted_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  water_count   INTEGER NOT NULL DEFAULT 0,
  harvested_at  TIMESTAMPTZ,
  harvested_by  UUID REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS trik_estufa_plants_growing_idx
  ON trik_estufa_plants (planted_at) WHERE harvested_at IS NULL;

CREATE TABLE IF NOT EXISTS trik_estufa_waters (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plant_id    UUID NOT NULL REFERENCES trik_estufa_plants(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  watered_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS trik_estufa_waters_window_idx
  ON trik_estufa_waters (plant_id, user_id, watered_at DESC);

CREATE TABLE IF NOT EXISTS trik_estufa_inventory (
  species_id  UUID PRIMARY KEY REFERENCES trik_estufa_species(id) ON DELETE RESTRICT,
  quantity    INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trik_estufa_withdrawals (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  species_id      UUID REFERENCES trik_estufa_species(id) ON DELETE SET NULL,
  species_name    VARCHAR(100) NOT NULL,
  quantity        INTEGER NOT NULL CHECK (quantity > 0),
  character_id    UUID REFERENCES trik_characters(id) ON DELETE SET NULL,
  character_name  VARCHAR(100) NOT NULL,
  withdrawn_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS trik_estufa_withdrawals_recent_idx
  ON trik_estufa_withdrawals (created_at DESC);

COMMIT;
