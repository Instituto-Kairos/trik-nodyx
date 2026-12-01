-- trik_030_weapon_groups.sql
-- Grupo de categorias de arma: um nível acima da categoria. Ex.: as
-- categorias "Espadas" e "Adagas" entram no grupo "Lâminas".
--
--   · trik_weapon_category_groups — o grupo é da CATEGORIA, não da arma:
--     toda arma de "Espadas" herda "Lâminas". Chave = a grafia canônica da
--     categoria (models/trikMastery.ts, canonicalCategory). Categoria sem
--     linha aqui = sem grupo. Sem FK: categoria é texto livre em trik_weapons.
--   · trik_effects.weapon_group — efeito pode mirar o grupo inteiro (vale
--     pra toda arma de toda categoria do grupo). Só treino, como os outros
--     alvos de arma.

BEGIN;

CREATE TABLE IF NOT EXISTS trik_weapon_category_groups (
  category    VARCHAR(60) PRIMARY KEY,
  group_name  VARCHAR(60) NOT NULL CHECK (btrim(group_name) <> '')
);

ALTER TABLE trik_effects
  ADD COLUMN IF NOT EXISTS weapon_group VARCHAR(60);

ALTER TABLE trik_effects DROP CONSTRAINT IF EXISTS trik_effects_one_target;
ALTER TABLE trik_effects ADD CONSTRAINT trik_effects_one_target CHECK (num_nonnulls(
  weapon_id, knowledge_id, weapon_category, weapon_group, knowledge_category, alert_kind) <= 1);

ALTER TABLE trik_effects DROP CONSTRAINT IF EXISTS trik_effects_weapon_target;
ALTER TABLE trik_effects ADD CONSTRAINT trik_effects_weapon_target CHECK (
  (weapon_id IS NULL AND weapon_category IS NULL AND weapon_group IS NULL) OR activity = 'treino');

ALTER TABLE trik_effects DROP CONSTRAINT IF EXISTS trik_effects_narrative;
ALTER TABLE trik_effects ADD CONSTRAINT trik_effects_narrative CHECK (
  CASE WHEN effect = 'narrativo'
       THEN description IS NOT NULL AND btrim(description) <> ''
            AND num_nonnulls(weapon_id, knowledge_id, weapon_category, weapon_group, knowledge_category) = 0
       ELSE description IS NULL END);

COMMIT;
