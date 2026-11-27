-- trik_028_knowledge_required_lessons.sql
-- Aulas necessárias passam a ser POR MATÉRIA, não mais uma curva global.
--
--   · trik_knowledges.required_lessons — quantas aulas (1.0 = cena de 500
--     caracteres) concluem a matéria. 0 = matéria ainda sem meta (o progresso
--     acumula mas nunca conclui).
--   · Matéria só tem dois estados: nível 1 = cursando, nível 2 = concluída.
--     A curva 'knowledge' de trik_progression deixa de ser lida.
--   · Req. aula do nível de personagem vira "matéria X concluída": todo
--     req_knowledge_level > 0 é normalizado pra 2.

BEGIN;

ALTER TABLE trik_knowledges
  ADD COLUMN IF NOT EXISTS required_lessons SMALLINT NOT NULL DEFAULT 0;

-- Backfill: matérias já cadastradas herdam o requisito do nível 1 da curva
-- global antiga (o que valia pra elas até aqui).
UPDATE trik_knowledges
   SET required_lessons = COALESCE(
         (SELECT req_education FROM trik_progression WHERE type = 'knowledge' AND level = 1), 0)
 WHERE required_lessons = 0;

UPDATE trik_progression
   SET req_knowledge_level = 2
 WHERE type = 'character' AND req_knowledge_id IS NOT NULL AND req_knowledge_level > 0;

-- Quem já tinha passado do nível 1 numa matéria já a concluiu.
UPDATE trik_character_knowledge_progress SET level = 2 WHERE level > 2;

COMMIT;
