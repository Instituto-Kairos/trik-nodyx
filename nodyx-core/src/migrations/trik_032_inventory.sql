-- trik_032_inventory.sql
-- Inventário do personagem, editado pelo admin na ficha completa.
--
--   · trik_character_items — item em texto livre (sem catálogo), com
--     quantidade e observação opcional. Remover = apagar a linha.

BEGIN;

CREATE TABLE IF NOT EXISTS trik_character_items (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  character_id  UUID NOT NULL REFERENCES trik_characters(id) ON DELETE CASCADE,
  name          VARCHAR(120) NOT NULL CHECK (btrim(name) <> ''),
  quantity      INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  notes         VARCHAR(300),
  added_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS trik_character_items_char_idx ON trik_character_items (character_id, created_at);

COMMIT;
