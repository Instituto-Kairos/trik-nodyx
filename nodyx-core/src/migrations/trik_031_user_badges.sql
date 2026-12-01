-- trik_031_user_badges.sql
-- Vários emblemas por membro. Emblemas são recompensas de evento, então um
-- membro acumula vários; user_profiles.badge_asset_id guardava só um.
--
--   · user_badges — um emblema (asset `badge`) dado a um membro pelo admin.
--     Mesmo emblema não repete no mesmo membro (PK composta).
--   · Copia o badge_asset_id atual de cada perfil. A coluna antiga fica
--     (o nodyx-p2p ainda lê), mas o core não escreve mais nela.

BEGIN;

CREATE TABLE IF NOT EXISTS user_badges (
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  asset_id    UUID NOT NULL REFERENCES community_assets(id) ON DELETE CASCADE,
  granted_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  granted_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, asset_id)
);

CREATE INDEX IF NOT EXISTS user_badges_user_idx ON user_badges (user_id, granted_at);

INSERT INTO user_badges (user_id, asset_id)
SELECT user_id, badge_asset_id FROM user_profiles WHERE badge_asset_id IS NOT NULL
ON CONFLICT DO NOTHING;

COMMIT;
