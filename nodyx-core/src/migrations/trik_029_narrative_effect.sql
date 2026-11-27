-- trik_029_narrative_effect.sql
-- Efeito "narrativo": só texto, sem mecânica. O motor de bônus
-- (services/trik/xp/bonusEngine.ts) ignora; serve pra registrar no catálogo
-- e na ficha um efeito que o narrador aplica na história.
--
--   · trik_effects.description — o texto. Obrigatório no narrativo e só nele.
--   · Narrativo não tem valor, alvo nem alerta (os CHECKs de trik_010 já
--     cobrem valor e alerta; alvo é barrado abaixo).
--
-- De carona: remove trik_players.permit_active (trik_001), abandonado desde
-- trik_026 — os passes vivem em permit_type / permit_multiparo.

BEGIN;

ALTER TABLE trik_effects
  ADD COLUMN IF NOT EXISTS description VARCHAR(300);

ALTER TABLE trik_effects DROP CONSTRAINT IF EXISTS trik_effects_effect_check;
ALTER TABLE trik_effects ADD CONSTRAINT trik_effects_effect_check CHECK (effect IN (
  'reduz_requisito', 'multiplica', 'limite_diario',
  'anula_alerta', 'sensibilidade', 'espelho', 'narrativo'));

ALTER TABLE trik_effects DROP CONSTRAINT IF EXISTS trik_effects_narrative;
ALTER TABLE trik_effects ADD CONSTRAINT trik_effects_narrative CHECK (
  CASE WHEN effect = 'narrativo'
       THEN description IS NOT NULL AND btrim(description) <> ''
            AND num_nonnulls(weapon_id, knowledge_id, weapon_category, knowledge_category) = 0
       ELSE description IS NULL END);

ALTER TABLE trik_players DROP COLUMN IF EXISTS permit_active;

COMMIT;
