/**
 * Módulo RPG (trik) — rotas das Fases 1 e 2.
 * Ver plans/fase-um.md (seções 3, 4, 5) e plans/fase-dois.md (Fluxo 2).
 *
 * Dois plugins exportados (mesmo padrão de routes/octoguard.ts):
 *  - trikPlayerPlugin : préfixe /api/v1/trik (requireAuth) — consumido
 *    pelos modais de /registro, /plaquinha e /levelup.
 *  - trikAdminPlugin  : préfixe /api/v1/admin/trik (adminOnly) — configura
 *    qual canal é #fichas (registro) / #plaquinhas (plaquinha) / anúncios,
 *    e lê o estado de XP de um tópico (trik_threads, marcado via
 *    routes/forums.ts PATCH /threads/:id — não daqui).
 */

import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { randomUUID } from 'crypto'
import { mkdirSync } from 'fs'
import path from 'path'
import { db, redis } from '../config/database'
import { adminOnly } from '../middleware/adminOnly'
import { canInInstance } from '../services/permissions'
import { requireAuth } from '../middleware/auth'
import { validate } from '../middleware/validate'
import * as ChannelModel from '../models/channel'
import * as TrikModel from '../models/trik'
import * as TrikMastery from '../models/trikMastery'
import * as TrikNarrador from '../models/trikNarrador'
import * as TrikEffects from '../models/trikEffects'
import * as TrikInterests from '../models/trikInterests'
import * as TrikAu from '../models/trikAu'
import { syncGameWeek, dayAlerts } from '../services/trik/weather'
import { getCharacterSheet } from '../models/trikSheet'
import { getPlayerAndCharacters, submitRegistro } from '../services/trik/registro'
import { getPlayerSummary } from '../models/trikSummary'
import { submitPlaquinha } from '../services/trik/registro/plaquinha'
import { submitLevelup } from '../services/trik/xp/levelup'
import { notifyLevelUp, notifyMasteryLevelUp, previewScenePost } from '../services/trik/xp'
import { PERMIT_TYPES } from '../services/trik/xp/calc'
import { postTrikMessage, getTrikBotProfile, updateTrikBotProfile } from '../services/trik/bot'
import { botSafe } from '../services/trik/text'
import { scanBuffer } from '../services/fileScanner'

const ALLOWED_MIME_AVATAR = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']

// ── Resolve instance community (cached) — mesmo padrão de routes/admin.ts ───

let _communityId: string | null = null

async function getCommunityId(): Promise<string | null> {
  if (_communityId) return _communityId
  const slug = process.env.NODYX_COMMUNITY_SLUG
  if (slug) {
    const { rows } = await db.query(`SELECT id FROM communities WHERE slug = $1`, [slug])
    if (rows[0]) { _communityId = rows[0].id; return _communityId }
  }
  const { rows } = await db.query(`SELECT id FROM communities ORDER BY created_at ASC LIMIT 1`)
  if (rows[0]) { _communityId = rows[0].id; return _communityId }
  return null
}

// ─── Zod schemas ─────────────────────────────────────────────────────────────

const NarradorDistribuirBody = z.object({
  characterId: z.string().uuid(),
  xp:          z.number().int().positive().max(1_000_000),
  au:          z.boolean().optional(),   // trik_018: personagem do /registro-au
})

const NarradorAddBody = z.object({
  username: z.string().trim().min(1).max(50),
  // Uma ou várias tags, separadas por espaço ou vírgula (trik_020).
  tag:      z.string().trim().min(2).max(300),
})

const NarradorTagBody = z.object({
  tag: z.string().trim().min(2).max(300),
})

const TesteBody = z.object({
  channelId: z.string().uuid(),
})

const RegistroBody = z.object({
  channelId: z.string().uuid(),
  player: z.object({
    name:      z.string().min(1).max(100),
    pronouns:  z.string().max(50).optional(),
    birthDate: z.string().optional(),
  }).optional(),
  character: z.object({
    name:                z.string().min(1).max(100),
    pronouns:            z.string().max(50).optional(),
    birthDate:           z.string().optional(),
    faceclaimName:       z.string().max(100).optional(),
    faceclaimBirthDate:  z.string().optional(),
    // Só http(s): z.string().url() aceita também javascript:/data:, e o link é
    // guardado e mostrado como <a href> na tela admin de registros.
    fichaLink:           z.string().url().max(500)
      .refine(u => /^https?:\/\//i.test(u), 'O link da ficha precisa começar com http:// ou https://'),
    pantheonId:          z.string().uuid().optional(),
    divineBondId:        z.string().uuid().optional(),
    divineGift:          z.string().max(240).optional(),
    principlesPicked:    z.array(z.enum(['mente', 'coracao', 'corpo'])),
    conductPicked:       z.array(z.enum(['presenca', 'proposito', 'sangue'])),
  }),
})

// Admin: correção de um registro já gravado. PATCH parcial — só as chaves
// presentes são escritas (ver buildSet em models/trik.ts). `.strict()` para
// que um campo escrito errado no formulário vire 400 em vez de virar silêncio.
const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data precisa ser AAAA-MM-DD')

const naoVazio = <T extends z.ZodRawShape>(shape: T) =>
  z.object(shape).strict().refine(
    body => Object.keys(body).length > 0,
    'Nada para atualizar',
  )

const RegistroPlayerPatch = naoVazio({
  name:         z.string().min(1).max(100).optional(),
  pronouns:     z.string().max(50).nullable().optional(),
  birthDate:    ISO_DATE.nullable().optional(),
  permitType:      z.enum(PERMIT_TYPES).nullable().optional(),
  permitMultiparo: z.boolean().optional(),
})

const RegistroCharacterPatch = naoVazio({
  name:               z.string().min(1).max(100).optional(),
  pronouns:           z.string().max(50).nullable().optional(),
  birthDate:          ISO_DATE.nullable().optional(),
  faceclaimName:      z.string().max(100).nullable().optional(),
  faceclaimBirthDate: ISO_DATE.nullable().optional(),
  // Mesma regra do RegistroBody: o link vira <a href> na tela admin, e
  // z.string().url() sozinho aceita javascript:/data:.
  fichaLink:          z.string().url().max(500)
    .refine(u => /^https?:\/\//i.test(u), 'O link da ficha precisa começar com http:// ou https://')
    .optional(),
  // Panteão e vínculo vêm do catálogo (trik_005), como no /registro: o texto
  // em trik_characters é só a cópia do nome, então não se edita direto —
  // senão o nome exibido e o pantheon_id de trik_character_bonuses divergem.
  // Os dois andam juntos: ausentes = não mexe (registro antigo de texto livre
  // fica como está); pantheonId null = limpa os dois.
  pantheonId:         z.string().uuid().nullable().optional(),
  divineBondId:       z.string().uuid().nullable().optional(),
  divineGift:         z.string().max(240).nullable().optional(),
})
  .refine(
    body => !('divineBondId' in body) || 'pantheonId' in body,
    'divineBondId precisa vir junto de pantheonId',
  )
  .refine(
    body => !body.divineBondId || !!body.pantheonId,
    'Escolha o panteão do vínculo divino',
  )

const RegistroIdParams = z.object({ id: z.string().uuid() })

// trik_024: vínculo divino secundário/terciário. pantheonId null = limpa.
const ExtraBondParams = z.object({ id: z.string().uuid(), rank: z.enum(['secondary', 'tertiary']) })
const ExtraBondBody = z.object({
  pantheonId:   z.string().uuid().nullable(),
  divineBondId: z.string().uuid().nullable().optional(),
}).refine(b => !b.divineBondId || !!b.pantheonId, 'Escolha o panteão do vínculo divino')

const PlaquinhaBody = z.object({
  channelId:         z.string().uuid(),
  characterId:       z.string().uuid(),
  templateName:      z.string().min(1).max(200),
  templateSignature: z.string().min(1),
  // trik_014: 'au' grava num personagem do /registro-au. Mesmo comando e mesmo
  // canal — o modal lista os dois universos.
  universe:          z.enum(['main', 'au']).default('main'),
})

const BotProfileBody = z.object({
  bio:       z.string().max(500).nullable().optional(),
  avatarUrl: z.string().max(500).nullable().optional(),
})

const ChannelPurposesBody = z.object({
  entries: z.array(z.object({
    channelId: z.string().uuid(),
    purpose:   z.enum(['registro', 'plaquinha', 'levelup', 'anuncio', 'clima', 'alertas', 'registro-au']),
  })),
})

// Sem aptitudeId nesta fase — orçamento de Aptidões ainda não definido
// (ver plans/fase-dois-passo-a-passo.md, passo 0). channelId + gate de
// canal seguem o mesmo padrão de /registro e /plaquinha (fase-dois.md
// deixa o gate como "opcional", mas a consistência com o resto do módulo
// venceu: mesmo framework, mesma validação server-side).
const LevelupBody = z.object({
  channelId:   z.string().uuid(),
  characterId: z.string().uuid(),
  deltas: z.object({
    conductPresenca:   z.number().int().min(0).default(0),
    conductProposito:  z.number().int().min(0).default(0),
    conductSangue:     z.number().int().min(0).default(0),
    principlesMente:   z.number().int().min(0).default(0),
    principlesCoracao: z.number().int().min(0).default(0),
    principlesCorpo:   z.number().int().min(0).default(0),
  }),
  preferenceId: z.string().uuid().optional(),
  goalId:       z.string().uuid().optional(),
  naturalAptitudeId:  z.string().uuid().optional(),
  acquiredAptitudeId: z.string().uuid().optional(),
})

// /interesse (trik_012): mesmo canal do /levelup.
const InterestBody = z.object({
  channelId:   z.string().uuid(),
  characterId: z.string().uuid(),
  slot:        z.enum(TrikInterests.INTEREST_SLOTS),
  kind:        z.enum(TrikMastery.MASTERY_KINDS),
  category:    z.string().trim().min(1).max(60),
})

const INTEREST_ERRORS: Record<string, string> = {
  LOCKED_SLOT:      'Este slot de interesse ainda não foi liberado',
  WEEKLY_LIMIT:     'Este interesse já foi trocado nesta semana — a próxima troca abre no domingo',
  UNKNOWN_CATEGORY: 'Categoria não cadastrada',
  DUPLICATE:        'Os dois interesses não podem ter a mesma categoria',
  UNCHANGED:        'Esse já é o interesse atual',
}

// 'character' = nível do personagem (applyXpInTx). 'weapon'
// (maestria, #treino) e 'knowledge' (aulas, #aula) = curvas lidas por
// models/trikMastery.ts: reqMastery/reqEducation são os "treinos/aulas
// necessários" pra sair de cada nível (0/omitido = nível máximo), e goalXp
// não é usado nesses dois types (o admin manda 1, só porque a coluna é NOT
// NULL). reward_conduct/principles/preferences/goal só fazem sentido pra
// 'character'; pros outros dois ficam sempre 0/false.
const XpType = z.enum(['character', 'knowledge', 'weapon'])

const XpLevelsQuery = z.object({
  type: XpType.default('character'),
})

const XpLevelsBody = z.object({
  type: XpType,
  levels: z.array(z.object({
    level:             z.number().int().min(1),
    goalXp:            z.number().int().min(1),
    rewardConduct:     z.number().int().min(0).default(0),
    rewardPrinciples:  z.number().int().min(0).default(0),
    rewardPreferences: z.number().int().min(0).default(0),
    rewardGoal:        z.boolean().default(false),
    // Slots de aptidão que o nível libera (trik_010) — só 'character'. Sem
    // .default(), igual reqMastery: omitido = 0 no model.
    rewardNaturalAptitudes:  z.number().int().min(0).max(32767).optional(),
    rewardAcquiredAptitudes: z.number().int().min(0).max(32767).optional(),
    // Slots de interesse que o nível abre (trik_012) — só 'character'.
    rewardPrimaryInterest:   z.number().int().min(0).max(1).optional(),
    rewardSecondaryInterest: z.number().int().min(0).max(1).optional(),
    // Sem .default(): omitido continua omitido no payload repassado ao model
    // (que trata como 0). SMALLINT no banco → teto 32767.
    reqMastery:        z.number().int().min(0).max(32767).optional(),
    reqEducation:      z.number().int().min(0).max(32767).optional(),
    // trik_023, só 'character': requisitos extras pra sair do nível.
    reqWeaponLevel:    z.number().int().min(0).max(32767).optional(),
    reqKnowledgeId:    z.string().uuid().nullable().optional(),
    reqKnowledgeLevel: z.number().int().min(0).max(32767).optional(),
  })),
})

// Catálogo de armas (#treino) / matérias (#aula) — cadastro rápido no admin.
const CatalogType = z.enum(TrikMastery.MASTERY_KINDS)
const CatalogQuery = z.object({ type: CatalogType })
const CatalogBody = z.object({
  type: CatalogType,
  // Nome só de símbolos (ex.: "!!!") normaliza pra vazio — nunca casaria com
  // nenhuma hashtag, então cadastrar seria um registro morto.
  name: z.string().trim().min(1).max(60)
    .refine(n => TrikMastery.normalizeCatalogName(n) !== '', 'O nome precisa ter letras ou números'),
  // Obrigatória pros dois tipos (matéria ganhou categoria na trik_010). Fica
  // só no banco — não vira hashtag, serve pra bônus por categoria (Fase 3).
  category: z.string().trim().max(60)
    .refine(c => TrikMastery.normalizeCatalogName(c) !== '', 'Informe a categoria (ex.: Espadas, Idiomas)'),
})
const CatalogIdParams = z.object({ id: z.string().uuid() })
// trik_030: grupo de uma categoria de arma. group null/vazio = tira do grupo.
const CategoryGroupBody = z.object({
  category: z.string().trim().min(1).max(60),
  group:    z.string().trim().max(60).nullable().default(null),
})
// trik_028: aulas pra concluir cada matéria (SMALLINT; 0 = sem meta).
const RequiredLessonsBody = z.object({ requiredLessons: z.number().int().min(0).max(32767) })

// Catálogo de panteões/divindades (trik_005) — dropdowns do /registro. Os
// bônus são efeitos (EffectBody abaixo), não mais um campo do panteão.
const PantheonBody = z.object({ name: z.string().trim().min(1).max(100) })
const DeityBody = PantheonBody
const PantheonIdParams = z.object({ id: z.string().uuid() })

// ── Fase 3 (trik_010): catálogos com efeito, efeitos, listas desbloqueáveis,
// regiões e semana de jogo. Ver models/trikEffects.ts.

const BonusCatalogKind = z.enum(TrikEffects.BONUS_CATALOG_KINDS)
const BonusCatalogQuery = z.object({ kind: BonusCatalogKind })
const BonusCatalogBody = z.object({
  kind:     BonusCatalogKind,
  name:     z.string().trim().min(1).max(100),
  // Agrupador ("Mental", "Físico"…) escolhido num dropdown — obrigatório:
  // é por ele que o admin decide o que gera desconto nas validações.
  category: z.string().trim().min(1).max(50),
})
const BonusCategoryBody = z.object({
  kind:     BonusCatalogKind,
  category: z.string().trim().min(1).max(50),
})
const IdParams = z.object({ id: z.string().uuid() })

// Espelha os CHECKs de trik_effects (trik_010) pra devolver 400 com motivo
// legível — o banco continua sendo a última barreira (23514 → 400 também).
const EffectBody = z.object({
  ownerKind:         z.enum(TrikEffects.EFFECT_OWNER_KINDS),
  ownerId:           z.string().uuid(),
  effect:            z.enum(TrikEffects.EFFECTS),
  activity:          z.enum(TrikEffects.ACTIVITIES).default('todas'),
  weaponId:          z.string().uuid().nullable().default(null),
  knowledgeId:       z.string().uuid().nullable().default(null),
  weaponCategory:    z.string().trim().min(1).max(60).nullable().default(null),
  // trik_030: grupo de categorias de arma (ex.: "Lâminas").
  weaponGroup:       z.string().trim().min(1).max(60).nullable().default(null),
  knowledgeCategory: z.string().trim().min(1).max(60).nullable().default(null),
  alertKind:         z.enum(TrikEffects.ALERT_KINDS).nullable().default(null),
  conditionKind:     z.enum(TrikEffects.CONDITION_KINDS).default('sempre'),
  conditionValue:    z.string().trim().nullable().default(null),
  value:             z.number().positive().max(999).nullable().default(null),
  // trik_029: texto do efeito narrativo.
  description:       z.string().trim().max(300).nullable().default(null),
}).superRefine((b, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message })
  const targets = [b.weaponId, b.knowledgeId, b.weaponCategory, b.weaponGroup, b.knowledgeCategory, b.alertKind].filter(t => t !== null)
  if (targets.length > 1) issue('weaponId', 'Escolha no máximo um alvo')
  if ((b.weaponId || b.weaponCategory || b.weaponGroup) && b.activity !== 'treino') issue('activity', 'Alvo de arma só vale em treino')
  if ((b.knowledgeId || b.knowledgeCategory) && b.activity !== 'aula') issue('activity', 'Alvo de matéria só vale em aula')

  const isAlert = TrikEffects.ALERT_EFFECTS.includes(b.effect)
  if (isAlert && !b.alertKind) issue('alertKind', 'Informe o tipo de alerta (calor, frio ou umidade)')
  if (!isAlert && b.alertKind) issue('alertKind', 'Tipo de alerta só vale em anula_alerta/sensibilidade')

  const isNumeric = TrikEffects.NUMERIC_EFFECTS.includes(b.effect)
  if (isNumeric && b.value === null) issue('value', 'Informe o valor')
  if (!isNumeric && b.value !== null) issue('value', 'Esse efeito não tem valor')

  if (b.effect === 'narrativo') {
    if (!b.description) issue('description', 'Descreva o efeito narrativo')
    if (targets.length > 0) issue('weaponId', 'Efeito narrativo não tem alvo')
  } else if (b.description) {
    issue('description', 'Descrição só vale no efeito narrativo')
  }

  const v = b.conditionValue ?? ''
  const conditionOk =
    ((b.conditionKind === 'sempre' || b.conditionKind === 'companhia') && b.conditionValue === null) ||
    (b.conditionKind === 'periodo' && (TrikEffects.PERIODS as readonly string[]).includes(v)) ||
    (b.conditionKind === 'clima'   && (TrikEffects.BONUS_CLIMATES as readonly string[]).includes(v))
  if (!conditionOk) issue('conditionValue', 'Condição inválida pra esse tipo')
})

const TraitBody = z.object({
  kind:   z.enum(TrikEffects.TRAIT_KINDS),
  itemId: z.string().uuid(),
})
const XpGrantBody = z.object({
  xp:     z.number().int().min(1).max(100000),
  reason: z.string().trim().max(200).optional(),
})
// Lançamento manual de maestria (ficha completa). units = treinos/aulas
// (1.0 = cena de 500 chars); 0 só registra o item na ficha. 2 casas = NUMERIC(8,2).
const MasteryGrantBody = z.object({
  kind:   z.enum(TrikMastery.MASTERY_KINDS),
  itemId: z.string().uuid(),
  units:  z.number().min(0).max(1000).multipleOf(0.01),
})
// Inventário (ficha completa, trik_032). Item em texto livre.
const InventoryItemBody = z.object({
  name:     z.string().trim().min(1).max(120),
  quantity: z.number().int().min(1).max(100000).default(1),
  notes:    z.string().trim().max(300).optional(),
})
const InventoryItemParams = z.object({
  id:     z.string().uuid(),
  itemId: z.string().uuid(),
})
const CharacterMasteryParams = z.object({
  id:     z.string().uuid(),
  kind:   z.enum(TrikMastery.MASTERY_KINDS),
  itemId: z.string().uuid(),
})
const AuXpAdjustBody = z.object({
  delta: z.number().int().min(-100000).max(100000).refine(n => n !== 0),
})
const CharacterTraitParams = z.object({
  id:     z.string().uuid(),
  kind:   z.enum(TrikEffects.TRAIT_KINDS),
  itemId: z.string().uuid(),
})

const LocationBody = z.object({
  name:      z.string().trim().min(1).max(100),
  latitude:  z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
})
const ThreadLocationBody = z.object({ locationId: z.string().uuid().nullable() })

// Domingo (semana dom–sáb), YYYY-MM-DD. O CHECK do banco confere de novo.
const GameWeekBody = z.object({
  weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(d => new Date(`${d}T00:00:00Z`).getUTCDay() === 0, 'A semana começa no domingo'),
})

// Categorias que notificam todos os membros a cada post — substituição total.
const NotifyCategoriesBody = z.object({
  categoryIds: z.array(z.string().uuid()).max(500),
})

// /alias-au (trik_013). `]` e quebra de linha fechariam o `@[…]` da menção.
const AuAliasBody = z.object({
  name: z.string().trim().min(1).max(100).refine(n => !/[\]\n]/.test(n), 'O alias não pode ter "]" nem quebra de linha'),
})

// /registro-au (trik_014): mesma restrição de nome do alias AU (vira menção).
const RegistroAuBody = z.object({
  channelId: z.string().uuid(),
  name:      AuAliasBody.shape.name,
  fichaLink: z.string().url().max(500),
})

const AuCharacterEditBody = z.object({
  name:      RegistroAuBody.shape.name,
  fichaLink: RegistroAuBody.shape.fichaLink,
})

const AuNarratorBody = z.object({
  categoryId: z.string().uuid(),
  username:   z.string().trim().min(1).max(100),
})

const AuNarratorParams = z.object({
  categoryId: z.string().uuid(),
  userId:     z.string().uuid(),
})

/** `?category=` das buscas de menção: id inválido/ausente = universo principal. */
async function auContext(category: string | undefined): Promise<boolean> {
  if (!category || !/^[0-9a-f-]{36}$/i.test(category)) return false
  return TrikAu.isAuCategory(category)
}

// ═══════════════════════════════════════════════════════════════════════════
// PLAYER PLUGIN — préfixe /api/v1/trik (requireAuth)
// ═══════════════════════════════════════════════════════════════════════════

const PREVIEW_WINDOW_S = 60
const PREVIEW_MAX      = 30

const ScenePreviewBody = z.object({
  thread_id: z.string().uuid(),
  post_id:   z.string().uuid().optional(),
  content:   z.string().max(200_000),
})

export async function trikPlayerPlugin(app: FastifyInstance) {
  app.addHook('preHandler', requireAuth)

  // Perfil público do bot Trik (avatar + bio) — qualquer membro logado pode
  // ver, não só admin (ao contrário de GET /admin/trik/bot, que também
  // devolve isso mas é só pra tela de edição). Consumido pelo widget de
  // popup ao clicar em "Trik" na sidebar de membros.
  app.get('/bot', async (_request, reply) => {
    const bot = await getTrikBotProfile()
    if (!bot) return reply.code(503).send({ error: 'Bot indisponível' })
    return reply.send({ bot })
  })

  // /teste: comando de teste (sem modal) — o bot Trik marca (@menciona)
  // quem mandou, só pra validar a notificação/link de @menção. Sem gate de
  // canal (trik_channels) de propósito: funciona em qualquer canal — e por
  // isso é só pra admin: aberto a qualquer membro, dava pra fazer o bot postar
  // em canal privado/somente-leitura e disparar notificações sem limite.
  app.post('/teste', {
    preHandler: [adminOnly, validate({ body: TesteBody })],
  }, async (request, reply) => {
    const body = request.body as z.infer<typeof TesteBody>
    await postTrikMessage(body.channelId, `🧪 Teste de marcação: @${request.user!.username}`)
    return reply.send({ ok: true })
  })

  // Prévia ao vivo do editor: o que esta cena renderia (personagem, xp,
  // treino) sem gravar nada. Chamada com debounce enquanto o jogador digita.
  app.post('/scene-preview', {
    preHandler: validate({ body: ScenePreviewBody }),
  }, async (request, reply) => {
    const body = request.body as z.infer<typeof ScenePreviewBody>
    // Limite próprio por usuário (não usa o rateLimit global pra não gastar
    // a cota de navegação do jogador com a prévia).
    try {
      const key = `trik:scene-preview:${request.user!.userId}`
      const n = await redis.incr(key)
      if (n === 1) await redis.expire(key, PREVIEW_WINDOW_S)
      if (n > PREVIEW_MAX) {
        return reply.code(429).header('Retry-After', String(PREVIEW_WINDOW_S)).send({ error: 'muitas prévias, aguarde' })
      }
    } catch { /* redis fora: segue sem limite */ }
    try {
      const preview = await previewScenePost({
        threadId: body.thread_id, postId: body.post_id,
        authorUserId: request.user!.userId, content: body.content,
      })
      return reply.send(preview)
    } catch (err) {
      console.warn('[trik:xp] scene-preview error:', err)
      return reply.code(500).send({ error: 'prévia indisponível' })
    }
  })

  app.get('/players/me', async (request, reply) => {
    const data = await getPlayerAndCharacters(request.user!.userId)
    return reply.send(data)
  })

  app.get('/characters/mine', async (request, reply) => {
    const { characters } = await getPlayerAndCharacters(request.user!.userId)
    return reply.send({ characters })
  })

  // Resumo dos personagens do jogador logado pro widget da página inicial:
  // nível/xp, média das últimas cenas, maestrias e pendências de level up.
  app.get('/characters/mine/summary', async (request, reply) => {
    return reply.send({ characters: await getPlayerSummary(request.user!.userId) })
  })

  // Ficha do personagem, só leitura, pro jogador DONO dele (página
  // /personagens/:id). Personagem de outro jogador responde 404, igual a um
  // inexistente — não confirma que o id existe. Vem junto o catálogo de
  // armas/matérias só pra nomear o alvo dos efeitos (describeEffect).
  app.get('/characters/:id/sheet', {
    preHandler: validate({ params: IdParams }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof IdParams>
    const sheet = await getCharacterSheet(id)
    if (!sheet || sheet.character.player_id !== request.user!.userId) {
      return reply.code(404).send({ error: 'Personagem não encontrado', code: 'NOT_FOUND' })
    }
    const [weapons, knowledges] = await Promise.all([
      TrikMastery.listCatalog('weapon'), TrikMastery.listCatalog('knowledge'),
    ])
    return reply.send({ sheet, weapons, knowledges })
  })

  // GET /api/v1/trik/aliases?q= — alvos mencionáveis por nome de personagem.
  //
  // Alimenta o autocomplete de `@` no chat e no fórum. Cada item traz o par
  // "personagem · jogador" porque é a PESSOA que valida qual jogador quis
  // marcar: se dois jogadores têm um "Kaelen", voltam os dois e ela escolhe.
  //
  // O cliente insere `@[<alias>](<username>)` no texto; quem notifica é
  // resolveMentions() (utils/mentions.ts), que lê o username entre parênteses.
  // Ou seja, este endpoint é só descoberta — nenhuma autorização depende dele.
  app.get('/aliases', async (request, reply) => {
    const communityId = await getCommunityId()
    if (!communityId) return reply.code(503).send({ error: 'Community not configured' })

    const { q, category } = request.query as { q?: string; category?: string }
    // Um `q` longo não é um caso de uso, é um scan de tabela disfarçado.
    const termo = (q ?? '').trim().slice(0, 100)
    // Dentro do AU (trik_013) o personagem não existe: entram os aliases AU.
    const au = await auContext(category)

    const [narrador, imagens, aliases] = await Promise.all([
      TrikModel.narradorAlias(communityId, termo),
      // Personagem com post no álbum Personagens da galeria: marca apontando pro
      // post (`pc:<image id>`), como o @npc, mas notificando o jogador.
      TrikModel.searchCharacterImages(communityId, termo, 8, au),
      au ? TrikAu.searchAuAliases(communityId, termo) : TrikModel.searchMentionableAliases(communityId, termo),
    ])
    // Personagem SEM imagem no álbum continua marcável do jeito antigo (perfil).
    const comImagem = new Set(imagens.map(i => i.alias.toLowerCase()))
    const semImagem = aliases.filter(a => !comImagem.has(a.alias.toLowerCase()))
    const lista = [...imagens, ...semImagem]
    return reply.send({ aliases: narrador ? [narrador, ...lista] : lista })
  })

  // GET /api/v1/trik/npcc?q= — tópicos da categoria NPCC para `@npcc:`.
  //
  // O cliente insere `@[<título>](npcc:<thread id>)`: renderiza como link pro
  // tópico e não notifica ninguém (resolveMentions ignora o prefixo `npcc:`).
  // Só descoberta, como /aliases.
  app.get('/npcc', async (request, reply) => {
    const communityId = await getCommunityId()
    if (!communityId) return reply.code(503).send({ error: 'Community not configured' })

    const { q, category } = request.query as { q?: string; category?: string }
    const termo = (q ?? '').trim().slice(0, 100)

    const npccs = await TrikModel.searchNpccThreads(communityId, termo, 8, await auContext(category), request.user?.userId ?? null)
    return reply.send({ npccs })
  })

  // GET /api/v1/trik/npc?q= — imagens do álbum NPC da galeria para `@npc:`.
  //
  // Mesmo esquema do /npcc: o cliente insere `@[<título>](npc:<image id>)`,
  // que renderiza como link para /galeria/<id> e não notifica ninguém.
  app.get('/npc', async (request, reply) => {
    const communityId = await getCommunityId()
    if (!communityId) return reply.code(503).send({ error: 'Community not configured' })

    const { q, category } = request.query as { q?: string; category?: string }
    const termo = (q ?? '').trim().slice(0, 100)

    const npcs = await TrikModel.searchNpcImages(communityId, termo, 8, await auContext(category))
    return reply.send({ npcs })
  })

  // ── /alias-au (trik_013): aliases livres do AU, sem limite e sem ficha ────

  app.get('/au-aliases', async (request, reply) => {
    return reply.send({ aliases: await TrikAu.listMyAuAliases(request.user!.userId) })
  })

  app.post('/au-aliases', {
    preHandler: validate({ body: AuAliasBody }),
  }, async (request, reply) => {
    const { name } = request.body as z.infer<typeof AuAliasBody>
    const alias = await TrikAu.createAuAlias(request.user!.userId, name)
    if (!alias) return reply.code(409).send({ error: 'Você já tem um alias AU com esse nome', code: 'DUPLICATE' })
    return reply.code(201).send({ alias })
  })

  app.delete('/au-aliases/:id', {
    preHandler: validate({ params: IdParams }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof IdParams>
    const ok = await TrikAu.deleteAuAlias(request.user!.userId, id)
    return ok ? reply.code(204).send() : reply.code(404).send({ error: 'Alias não encontrado', code: 'NOT_FOUND' })
  })

  // Aba AU só leitura (admin usa as rotas de /admin/trik):
  //  - moderação (moderate_members, socle do cargo moderador): o AU inteiro,
  //    todas as raízes, todos os personagens e os narradores;
  //  - narrador (trik_015): só as raízes dele, que são o que autoriza.
  app.get('/au-panel', async (request, reply) => {
    const userId = request.user!.userId
    if (await canInInstance(userId, 'moderate_members')) {
      const communityId = await getCommunityId()
      if (!communityId) return reply.code(503).send({ error: 'Community not configured' })
      const [cats, characters, narrators] = await Promise.all([
        TrikAu.listAuCategories(communityId),
        TrikAu.listAllAuCharacters(),
        TrikAu.listAuNarrators(communityId),
      ])
      const roots = cats.filter(c => c.enabled).map(c => ({ id: c.id, name: c.name }))
      return reply.send({ scope: 'moderator', roots, characters, narrators })
    }
    const roots = await TrikAu.listNarratedRoots(userId)
    if (roots.length === 0) return reply.code(403).send({ error: 'Forbidden', code: 'FORBIDDEN' })
    const characters = await TrikAu.listAuCharactersForRoots(roots.map(r => r.id))
    return reply.send({ scope: 'narrator', roots, characters, narrators: [] })
  })

  // Botão +/- de XP na listagem da aba AU: admin e moderação (moderate_members).
  // Fica no plugin do jogador porque o de admin exige adminOnly.
  app.post('/au-characters/:id/xp', {
    preHandler: validate({ params: IdParams, body: AuXpAdjustBody }),
  }, async (request, reply) => {
    if (!await canInInstance(request.user!.userId, 'moderate_members')) {
      return reply.code(403).send({ error: 'Forbidden', code: 'FORBIDDEN' })
    }
    const { id } = request.params as z.infer<typeof IdParams>
    const { delta } = request.body as z.infer<typeof AuXpAdjustBody>
    const xp = await TrikAu.adjustAuCharacterXp(id, delta)
    if (xp === null) return reply.code(404).send({ error: 'Personagem não encontrado', code: 'NOT_FOUND' })
    return reply.send({ xp })
  })

  // Editar / excluir personagem AU pela aba AU: mesma permissão do ajuste de XP.
  app.patch('/au-characters/:id', {
    preHandler: validate({ params: IdParams, body: AuCharacterEditBody }),
  }, async (request, reply) => {
    if (!await canInInstance(request.user!.userId, 'moderate_members')) {
      return reply.code(403).send({ error: 'Forbidden', code: 'FORBIDDEN' })
    }
    const { id } = request.params as z.infer<typeof IdParams>
    const { name, fichaLink } = request.body as z.infer<typeof AuCharacterEditBody>
    const result = await TrikAu.updateAuCharacter(id, name, fichaLink)
    if (result === 'not_found') return reply.code(404).send({ error: 'Personagem não encontrado', code: 'NOT_FOUND' })
    if (result === 'duplicate') return reply.code(409).send({ error: 'Esse jogador já tem um personagem AU com esse nome', code: 'DUPLICATE_NAME' })
    return reply.send({ character: result })
  })

  app.delete('/au-characters/:id', {
    preHandler: validate({ params: IdParams }),
  }, async (request, reply) => {
    if (!await canInInstance(request.user!.userId, 'moderate_members')) {
      return reply.code(403).send({ error: 'Forbidden', code: 'FORBIDDEN' })
    }
    const { id } = request.params as z.infer<typeof IdParams>
    const ok = await TrikAu.deleteAuCharacter(id)
    return ok ? reply.code(204).send() : reply.code(404).send({ error: 'Personagem não encontrado', code: 'NOT_FOUND' })
  })

  // ── /registro-au (trik_014): personagens AU — nome + ficha, xp sem nível ──

  app.get('/au-characters', async (request, reply) => {
    return reply.send({ characters: await TrikAu.listMyAuCharacters(request.user!.userId) })
  })

  app.post('/registro-au', {
    preHandler: validate({ body: RegistroAuBody }),
  }, async (request, reply) => {
    const body = request.body as z.infer<typeof RegistroAuBody>
    if (!await TrikModel.isChannelPurpose(body.channelId, 'registro-au')) {
      return reply.code(403).send({ error: 'Este canal não está configurado para /registro-au', code: 'FORBIDDEN_CHANNEL' })
    }
    const character = await TrikAu.createAuCharacter(request.user!.userId, body.name, body.fichaLink)
    if (!character) return reply.code(409).send({ error: 'Você já tem um personagem AU com esse nome', code: 'DUPLICATE_NAME' })
    await postTrikMessage(
      body.channelId,
      `✅ <strong>${botSafe(character.name)}</strong> foi registrado(a) no AU por @${request.user!.username}.`
    )
    return reply.code(201).send({ character })
  })

  // Opções dos dropdowns de panteão/vínculo divino do modal de /registro.
  app.get('/pantheons', async (_request, reply) => {
    return reply.send({ pantheons: await TrikModel.listPantheons() })
  })

  app.post('/registro', {
    preHandler: validate({ body: RegistroBody }),
  }, async (request, reply) => {
    const body = request.body as z.infer<typeof RegistroBody>
    // Revalida o gate de canal no servidor — o gate do client (commandRegistry)
    // é só UX, não segurança (ver plans/fase-um.md, seção 3).
    if (!await TrikModel.isChannelPurpose(body.channelId, 'registro')) {
      return reply.code(403).send({ error: 'Este canal não está configurado para /registro', code: 'FORBIDDEN_CHANNEL' })
    }
    const result = await submitRegistro(request.user!.userId, body)
    if (!result.ok) {
      const status = result.code === 'DUPLICATE_NAME' ? 409 : 400
      return reply.code(status).send({ error: result.message, code: result.code })
    }
    await postTrikMessage(
      body.channelId,
      // O nome é digitado pelo jogador: botSafe evita HTML e @menção em massa. O
      // @username do autor é a menção intencional e fica de fora.
      `✅ <strong>${botSafe(result.character.name)}</strong> foi registrado(a) com sucesso por @${request.user!.username}.`
    )
    return reply.code(201).send({ player: result.player, character: result.character })
  })

  app.post('/plaquinha', {
    preHandler: validate({ body: PlaquinhaBody }),
  }, async (request, reply) => {
    const body = request.body as z.infer<typeof PlaquinhaBody>
    if (!await TrikModel.isChannelPurpose(body.channelId, 'plaquinha')) {
      return reply.code(403).send({ error: 'Este canal não está configurado para /plaquinha', code: 'FORBIDDEN_CHANNEL' })
    }
    if (body.universe === 'au') {
      if (!body.templateName.trim() || !body.templateSignature.trim()) {
        return reply.code(400).send({ error: 'Nome e assinatura da plaquinha não podem ficar vazios', code: 'VALIDATION' })
      }
      const character = await TrikAu.updateAuCharacterTemplate(
        request.user!.userId, body.characterId, body.templateName.trim(), body.templateSignature.trim()
      )
      if (!character) return reply.code(404).send({ error: 'Personagem AU não encontrado', code: 'NOT_FOUND' })
      await postTrikMessage(
        body.channelId,
        `🏷️ Plaquinha de <strong>${botSafe(character.name)}</strong> (AU) atualizada: “${botSafe(character.template_name ?? '')}”.`
      )
      return reply.send({ character })
    }
    const result = await submitPlaquinha(request.user!.userId, body.characterId, body.templateName, body.templateSignature)
    if (!result.ok) {
      const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'FORBIDDEN' ? 403 : 400
      return reply.code(status).send({ error: result.message, code: result.code })
    }
    await postTrikMessage(
      body.channelId,
      `🏷️ Plaquinha de <strong>${botSafe(result.character.name)}</strong> atualizada: “${botSafe(result.character.template_name ?? '')}”.`
    )
    return reply.send({ character: result.character })
  })

  // GET /levelup/state: personagens do jogador com pontos disponíveis
  // (Conduct/Principles/Preferences) ou Objetivo desbloqueado (has_goal)
  // ainda não escolhido — os únicos elegíveis a aparecer no modal /levelup.
  app.get('/levelup/state', async (request, reply) => {
    const { characters } = await getPlayerAndCharacters(request.user!.userId)

    const withBudget = await Promise.all(characters.map(async c => {
      const progress = await TrikModel.getOrCreateProgress(c.id)
      const bonuses  = await TrikModel.getCharacterBonuses(c.id)
      return {
        character: c,
        progress,
        bonuses,
        available: {
          conduct:     progress.points_conduct     - progress.spent_conduct,
          principles:  progress.points_principles  - progress.spent_principles,
          preferences: progress.points_preferences - progress.spent_preferences,
          naturalAptitudes:  progress.points_natural_aptitudes  - progress.spent_natural_aptitudes,
          acquiredAptitudes: progress.points_acquired_aptitudes - progress.spent_acquired_aptitudes,
        },
      }
    }))

    const eligible = withBudget.filter(w =>
      w.available.conduct > 0 || w.available.principles > 0 || w.available.preferences > 0 ||
      w.available.naturalAptitudes > 0 || w.available.acquiredAptitudes > 0 ||
      (w.progress.has_goal && !w.bonuses?.goal_id)
    )

    const [preferences, goals, aptitudes] = await Promise.all([
      TrikModel.listPreferences(),
      TrikModel.listGoals(),
      TrikModel.listAptitudes(),
    ])
    return reply.send({ characters: eligible, preferences, goals, aptitudes })
  })

  app.post('/levelup', {
    preHandler: validate({ body: LevelupBody }),
  }, async (request, reply) => {
    const body = request.body as z.infer<typeof LevelupBody>
    if (!await TrikModel.isChannelPurpose(body.channelId, 'levelup')) {
      return reply.code(403).send({ error: 'Este canal não está configurado para /levelup', code: 'FORBIDDEN_CHANNEL' })
    }
    const result = await submitLevelup(request.user!.userId, body)
    if (!result.ok) {
      const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'FORBIDDEN' ? 403 : 400
      return reply.code(status).send({ error: result.message, code: result.code })
    }
    return reply.send({ character: result.character })
  })

  // GET /interesses/state: personagens do jogador com os slots abertos e o
  // interesse atual de cada um, mais as categorias que dá pra escolher.
  app.get('/interesses/state', async (request, reply) => {
    const { characters } = await getPlayerAndCharacters(request.user!.userId)
    const interests = await TrikInterests.listCharacterInterests(characters.map(c => c.id))
    const withSlots = await Promise.all(characters.map(async c => {
      const progress = await TrikModel.getOrCreateProgress(c.id)
      return {
        character: c,
        unlocked: {
          primario:   progress.points_primary_interest   > 0,
          secundario: progress.points_secondary_interest > 0,
        },
        interests: interests[c.id] ?? [],
      }
    }))
    const [weapon, knowledge] = await Promise.all([
      TrikInterests.listCategories('weapon'),
      TrikInterests.listCategories('knowledge'),
    ])
    return reply.send({
      characters: withSlots.filter(w => w.unlocked.primario || w.unlocked.secundario),
      categories: { weapon, knowledge },
      reduction:  TrikInterests.INTEREST_REDUCTION,
    })
  })

  app.post('/interesse', {
    preHandler: validate({ body: InterestBody }),
  }, async (request, reply) => {
    const body = request.body as z.infer<typeof InterestBody>
    if (!await TrikModel.isChannelPurpose(body.channelId, 'levelup')) {
      return reply.code(403).send({ error: 'Este canal não está configurado para /interesse', code: 'FORBIDDEN_CHANNEL' })
    }
    const { characters } = await getPlayerAndCharacters(request.user!.userId)
    if (!characters.some(c => c.id === body.characterId)) {
      return reply.code(403).send({ error: 'Esse personagem não pertence a você', code: 'FORBIDDEN' })
    }
    const result = await TrikInterests.setCharacterInterest(body.characterId, body.slot, body.kind, body.category)
    if (!result.ok) {
      return reply.code(400).send({ error: INTEREST_ERRORS[result.code], code: result.code })
    }
    return reply.send({ interest: result.interest })
  })
}

// ═══════════════════════════════════════════════════════════════════════════
// ADMIN PLUGIN — préfixe /api/v1/admin/trik (adminOnly)
// ═══════════════════════════════════════════════════════════════════════════

export async function trikAdminPlugin(app: FastifyInstance) {
  app.addHook('preHandler', adminOnly)

  // Tabela de registros (só leitura): jogadores → personagens, com a plaquinha
  // e o nível/xp de cada um — o que o /registro e o /plaquinha gravaram.
  app.get('/registros', async (_request, reply) => {
    return reply.send({ players: await TrikModel.listRegistros() })
  })

  // Correção de um registro. O /registro grava uma vez e não reabre
  // (upsertPlayer é DO NOTHING), então sem isto um nome ou um link de ficha
  // digitado errado só se conserta no banco.
  //
  // Os passes (`permitType`/`permitMultiparo`, trik_026) entram pelo patch do
  // jogador: é a única escrita dessas colunas no código todo.
  app.patch('/registros/players/:id', {
    preHandler: validate({ params: RegistroIdParams, body: RegistroPlayerPatch }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof RegistroIdParams>
    const patch = request.body as z.infer<typeof RegistroPlayerPatch>
    const player = await TrikModel.updateRegistroPlayer(id, patch)
    if (!player) return reply.code(404).send({ error: 'Jogador não encontrado', code: 'NOT_FOUND' })
    return reply.send({ player })
  })

  app.patch('/registros/characters/:id', {
    preHandler: validate({ params: RegistroIdParams, body: RegistroCharacterPatch }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof RegistroIdParams>
    const { pantheonId, divineBondId, ...patch } = request.body as z.infer<typeof RegistroCharacterPatch>

    // Mesma validação do /registro (services/trik/registro): a divindade
    // precisa ser desse panteão, e os dois precisam existir no catálogo.
    let divine: TrikModel.DivineChoice | undefined
    if (pantheonId === null) {
      divine = { pantheonId: null, divineBondId: null, pantheon: null, divineBond: null }
    } else if (pantheonId) {
      const choice = await TrikModel.resolvePantheonChoice(pantheonId, divineBondId ?? null)
      if (!choice) return reply.code(400).send({ error: 'Panteão ou divindade fora do catálogo', code: 'VALIDATION' })
      divine = { pantheonId, divineBondId: divineBondId ?? null, pantheon: choice.pantheon, divineBond: choice.deity }
    }

    try {
      const character = await TrikModel.updateRegistroCharacter(id, patch, divine)
      if (!character) return reply.code(404).send({ error: 'Personagem não encontrado', code: 'NOT_FOUND' })
      return reply.send({ character })
    } catch (err: any) {
      // UNIQUE (player_id, name): o mesmo jogador já tem um personagem com
      // esse nome. Dois jogadores PODEM ter homônimos, então não é global.
      if (err?.code === '23505') {
        return reply.code(409).send({ error: 'Esse jogador já tem um personagem com esse nome', code: 'DUPLICATE_NAME' })
      }
      throw err
    }
  })

  app.delete('/registros/characters/:id', {
    preHandler: validate({ params: RegistroIdParams }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof RegistroIdParams>
    if (!await TrikModel.deleteRegistroCharacter(id)) {
      return reply.code(404).send({ error: 'Personagem não encontrado', code: 'NOT_FOUND' })
    }
    return reply.code(204).send()
  })

  app.get('/channels', async (_request, reply) => {
    const communityId = await getCommunityId()
    if (!communityId) return reply.code(503).send({ error: 'Community not configured' })

    const [channels, purposes] = await Promise.all([
      ChannelModel.listByCommunity(communityId),
      TrikModel.getChannelPurposes(),
    ])

    const purposesByChannel = new Map<string, string[]>()
    for (const p of purposes) {
      const list = purposesByChannel.get(p.channel_id) ?? []
      list.push(p.purpose)
      purposesByChannel.set(p.channel_id, list)
    }

    return reply.send({
      channels: channels.map(c => ({
        id: c.id,
        name: c.name,
        purposes: purposesByChannel.get(c.id) ?? [],
      })),
    })
  })

  app.put('/channels', {
    preHandler: validate({ body: ChannelPurposesBody }),
  }, async (request, reply) => {
    const body = request.body as z.infer<typeof ChannelPurposesBody>
    await TrikModel.setChannelPurposes(body.entries, request.user!.userId)
    return reply.send({ ok: true })
  })

  // ── Curva de XP (trik_progression) — consumida por applyXpInTx
  // (models/trik.ts) a cada cena que gera xp. Substituição total da curva
  // do type na mesma transação (DELETE + INSERT), mesmo padrão de
  // setChannelPurposes acima — a curva inteira é pequena, reconciliar
  // linha a linha não compensa a complexidade.

  app.get('/xp-levels', {
    preHandler: validate({ query: XpLevelsQuery }),
  }, async (request, reply) => {
    const query = request.query as z.infer<typeof XpLevelsQuery>
    const levels = await TrikModel.listXpLevels(query.type)
    return reply.send({ levels })
  })

  app.put('/xp-levels', {
    preHandler: validate({ body: XpLevelsBody }),
  }, async (request, reply) => {
    const body = request.body as z.infer<typeof XpLevelsBody>
    const levelNumbers = body.levels.map(l => l.level)
    if (new Set(levelNumbers).size !== levelNumbers.length) {
      return reply.code(400).send({ error: 'Nível repetido na curva', code: 'VALIDATION' })
    }
    try {
      await TrikModel.setXpLevels(body.type, body.levels)
    } catch (err: any) {
      // req_knowledge_id apontando pra matéria que não existe (apagada no meio).
      if (err?.code === '23503') {
        return reply.code(400).send({ error: 'Matéria exigida não existe mais', code: 'VALIDATION' })
      }
      throw err
    }
    return reply.send({ ok: true })
  })

  // ── Catálogo de armas (#treino) / matérias (#aula) ─────────────────────────
  // Só o que estiver cadastrado aqui conta no Fluxo 1: hashtag sem match é
  // ignorada (processScenePost). Duplicata é case/acento-insensitive — o
  // mesmo critério que faz `#espadalonga` bater com "Espada Longa".

  app.get('/catalog', {
    preHandler: validate({ query: CatalogQuery }),
  }, async (request, reply) => {
    const { type } = request.query as z.infer<typeof CatalogQuery>
    return reply.send({ entries: await TrikMastery.listCatalog(type) })
  })

  app.post('/catalog', {
    preHandler: validate({ body: CatalogBody }),
  }, async (request, reply) => {
    const { type, name, category } = request.body as z.infer<typeof CatalogBody>
    const existing = await TrikMastery.findCatalogByName(type, name)
    if (existing) {
      return reply.code(409).send({ error: `Já existe "${existing.name}" no catálogo`, code: 'DUPLICATE_NAME' })
    }
    const entry = await TrikMastery.createCatalogEntry(type, name, category)
    return reply.code(201).send({ entry })
  })

  // trik_030: põe/tira uma categoria de arma de um grupo (ex.: Espadas → Lâminas).
  app.put('/catalog/category-group', {
    preHandler: validate({ body: CategoryGroupBody }),
  }, async (request, reply) => {
    const { category, group } = request.body as z.infer<typeof CategoryGroupBody>
    if (!await TrikMastery.setWeaponCategoryGroup(category, group || null)) {
      return reply.code(404).send({ error: 'Nenhuma arma usa essa categoria', code: 'NOT_FOUND' })
    }
    return reply.send({ ok: true })
  })

  app.put('/catalog/:id/lessons', {
    preHandler: validate({ params: CatalogIdParams, body: RequiredLessonsBody }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof CatalogIdParams>
    const { requiredLessons } = request.body as z.infer<typeof RequiredLessonsBody>
    if (!await TrikMastery.setRequiredLessons(id, requiredLessons)) return reply.code(404).send({ error: 'Matéria não encontrada', code: 'NOT_FOUND' })
    return reply.send({ ok: true })
  })

  app.delete('/catalog/:id', {
    preHandler: validate({ params: CatalogIdParams, query: CatalogQuery }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof CatalogIdParams>
    const { type } = request.query as z.infer<typeof CatalogQuery>
    if (!await TrikMastery.deleteCatalogEntry(type, id)) return reply.code(404).send({ error: 'Item não encontrado', code: 'NOT_FOUND' })
    return reply.code(204).send()
  })

  // ── Catálogo de panteões e divindades (trik_pantheons/trik_deities) ────────
  // Cada panteão/divindade vem com os seus efeitos (trik_effects).

  app.get('/pantheons', async (_request, reply) => {
    const [pantheons, effects] = await Promise.all([TrikModel.listPantheons(), TrikEffects.listPantheonEffects()])
    return reply.send({
      pantheons: pantheons.map(p => ({
        ...p,
        effects: effects[p.id] ?? [],
        deities: p.deities.map(d => ({ ...d, effects: effects[d.id] ?? [] })),
      })),
    })
  })

  app.post('/pantheons', {
    preHandler: validate({ body: PantheonBody }),
  }, async (request, reply) => {
    const { name } = request.body as z.infer<typeof PantheonBody>
    try {
      return reply.code(201).send({ pantheon: { ...await TrikModel.createPantheon(name), effects: [] } })
    } catch (err: any) {
      if (err?.code === '23505') return reply.code(409).send({ error: 'Esse panteão já existe', code: 'DUPLICATE_NAME' })
      throw err
    }
  })

  app.delete('/pantheons/:id', {
    preHandler: validate({ params: PantheonIdParams }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof PantheonIdParams>
    if (!await TrikModel.deletePantheon(id)) return reply.code(404).send({ error: 'Panteão não encontrado', code: 'NOT_FOUND' })
    return reply.code(204).send()
  })

  app.post('/pantheons/:id/deities', {
    preHandler: validate({ params: PantheonIdParams, body: DeityBody }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof PantheonIdParams>
    const { name } = request.body as z.infer<typeof DeityBody>
    try {
      const deity = await TrikModel.createDeity(id, name)
      if (!deity) return reply.code(404).send({ error: 'Panteão não encontrado', code: 'NOT_FOUND' })
      return reply.code(201).send({ deity: { ...deity, effects: [] } })
    } catch (err: any) {
      if (err?.code === '23505') return reply.code(409).send({ error: 'Essa divindade já existe nesse panteão', code: 'DUPLICATE_NAME' })
      throw err
    }
  })

  app.delete('/deities/:id', {
    preHandler: validate({ params: PantheonIdParams }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof PantheonIdParams>
    if (!await TrikModel.deleteDeity(id)) return reply.code(404).send({ error: 'Divindade não encontrada', code: 'NOT_FOUND' })
    return reply.code(204).send()
  })

  // ── Catálogos com efeito (aba Bônus): aptidões, preferências, objetivos e as
  // listas desbloqueáveis (transtornos, distúrbios, habilidades únicas,
  // peculiaridades). Cada item vem com os seus efeitos.

  app.get('/bonus-catalog', {
    preHandler: validate({ query: BonusCatalogQuery }),
  }, async (request, reply) => {
    const { kind } = request.query as z.infer<typeof BonusCatalogQuery>
    return reply.send({ items: await TrikEffects.listBonusCatalog(kind) })
  })

  app.post('/bonus-catalog', {
    preHandler: validate({ body: BonusCatalogBody }),
  }, async (request, reply) => {
    const { kind, name, category } = request.body as z.infer<typeof BonusCatalogBody>
    const duplicate = { error: `Já existe "${name}" nessa lista`, code: 'DUPLICATE_NAME' }
    try {
      const item = await TrikEffects.createBonusCatalogItem(kind, name, category)
      if (!item) return reply.code(409).send(duplicate)
      return reply.code(201).send({ item })
    } catch (err: any) {
      if (err?.code === '23505') return reply.code(409).send(duplicate)
      throw err
    }
  })

  app.patch('/bonus-catalog/:id', {
    preHandler: validate({ params: IdParams, body: BonusCategoryBody }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof IdParams>
    const { kind, category } = request.body as z.infer<typeof BonusCategoryBody>
    if (!await TrikEffects.setBonusCatalogCategory(kind, id, category)) {
      return reply.code(404).send({ error: 'Item não encontrado', code: 'NOT_FOUND' })
    }
    return reply.code(204).send()
  })

  app.delete('/bonus-catalog/:id', {
    preHandler: validate({ params: IdParams, query: BonusCatalogQuery }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof IdParams>
    const { kind } = request.query as z.infer<typeof BonusCatalogQuery>
    try {
      if (!await TrikEffects.deleteBonusCatalogItem(kind, id)) return reply.code(404).send({ error: 'Item não encontrado', code: 'NOT_FOUND' })
    } catch (err: any) {
      // Aptidão/preferência/objetivo escolhidos no /levelup são definitivos
      // (trik_character_bonuses sem ON DELETE): não apaga em uso.
      if (err?.code === '23503') {
        return reply.code(409).send({ error: 'Algum personagem já escolheu esse item no /levelup — não dá pra remover', code: 'IN_USE' })
      }
      throw err
    }
    return reply.code(204).send()
  })

  // ── Efeitos (trik_effects) de qualquer dono, inclusive panteão/divindade.
  // Sem edição: o editor da tela apaga e cria de novo.

  app.post('/effects', {
    preHandler: validate({ body: EffectBody }),
  }, async (request, reply) => {
    const { ownerKind, ownerId, ...input } = request.body as z.infer<typeof EffectBody>
    try {
      const effect = await TrikEffects.createEffect(ownerKind, ownerId, input)
      if (!effect) return reply.code(404).send({ error: 'Item dono do efeito não encontrado', code: 'NOT_FOUND' })
      return reply.code(201).send({ effect })
    } catch (err: any) {
      // 23503 aqui = arma/matéria do alvo não existe; 23514 = CHECK do banco.
      if (err?.code === '23503' || err?.code === '23514') {
        return reply.code(400).send({ error: 'Efeito inválido', code: 'VALIDATION' })
      }
      throw err
    }
  })

  app.delete('/effects/:id', {
    preHandler: validate({ params: IdParams }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof IdParams>
    if (!await TrikEffects.deleteEffect(id)) return reply.code(404).send({ error: 'Efeito não encontrado', code: 'NOT_FOUND' })
    return reply.code(204).send()
  })

  // ── Listas desbloqueadas no personagem (admin/narrador atribui) ────────────

  // Ficha completa de um personagem (aba Registros → "Ficha completa").
  app.get('/characters/:id/sheet', {
    preHandler: validate({ params: IdParams }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof IdParams>
    const sheet = await getCharacterSheet(id)
    if (!sheet) return reply.code(404).send({ error: 'Personagem não encontrado', code: 'NOT_FOUND' })
    return reply.send({ sheet })
  })

  // Vínculo divino secundário/terciário (trik_024) — só pelo admin, na ficha
  // completa. Mesma validação do principal: a divindade precisa ser do panteão.
  app.put('/characters/:id/divine-bonds/:rank', {
    preHandler: validate({ params: ExtraBondParams, body: ExtraBondBody }),
  }, async (request, reply) => {
    const { id, rank } = request.params as z.infer<typeof ExtraBondParams>
    const { pantheonId, divineBondId } = request.body as z.infer<typeof ExtraBondBody>
    if (pantheonId) {
      const choice = await TrikModel.resolvePantheonChoice(pantheonId, divineBondId ?? null)
      if (!choice) return reply.code(400).send({ error: 'Panteão ou divindade fora do catálogo', code: 'VALIDATION' })
    }
    if (!await TrikModel.setExtraDivineBond(id, rank, pantheonId, divineBondId ?? null)) {
      return reply.code(404).send({ error: 'Personagem não encontrado', code: 'NOT_FOUND' })
    }
    return reply.send({ ok: true })
  })

  // Bônus de XP manual (ficha completa). Level up avisa no canal de anúncio
  // igual a uma cena.
  app.post('/characters/:id/xp-grants', {
    preHandler: validate({ params: IdParams, body: XpGrantBody }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof IdParams>
    const { xp, reason } = request.body as z.infer<typeof XpGrantBody>
    const result = await TrikModel.grantXp(id, xp, reason || null, request.user!.userId)
    if (!result) return reply.code(404).send({ error: 'Personagem não encontrado', code: 'NOT_FOUND' })
    if (result.leveledUp) {
      const character = await TrikModel.getCharacterById(id)
      if (character) {
        notifyLevelUp(id, character.name).catch(err => request.log.error(err, 'trik: aviso de level up falhou'))
      }
    }
    return reply.code(201).send({ leveledUp: result.leveledUp, progress: result.progress })
  })

  // Treino/aula lançado à mão. Não gasta teto diário nem aplica redução de
  // requisito. Level up avisa no canal de anúncio igual a uma cena.
  app.post('/characters/:id/mastery-grants', {
    preHandler: validate({ params: IdParams, body: MasteryGrantBody }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof IdParams>
    const { kind, itemId, units } = request.body as z.infer<typeof MasteryGrantBody>
    const notFound = () => reply.code(404).send({ error: 'Personagem ou item não encontrado', code: 'NOT_FOUND' })
    const entry = (await TrikMastery.listCatalog(kind)).find(e => e.id === itemId)
    if (!entry) return notFound()
    let result: TrikMastery.MasteryResult
    try {
      result = await TrikMastery.applyMastery(kind, id, itemId, units)
    } catch (err: any) {
      if (err?.code === '23503') return notFound()
      throw err
    }
    if (result.leveledUp) {
      const character = await TrikModel.getCharacterById(id)
      if (character) {
        notifyMasteryLevelUp(character.name, { kind, name: entry.name, level: result.level })
          .catch(err => request.log.error(err, 'trik: aviso de maestria falhou'))
      }
    }
    return reply.code(201).send(result)
  })

  app.delete('/characters/:id/mastery/:kind/:itemId', {
    preHandler: validate({ params: CharacterMasteryParams }),
  }, async (request, reply) => {
    const { id, kind, itemId } = request.params as z.infer<typeof CharacterMasteryParams>
    if (!await TrikMastery.deleteCharacterMastery(kind, id, itemId)) {
      return reply.code(404).send({ error: 'O personagem não tem esse item', code: 'NOT_FOUND' })
    }
    return reply.code(204).send()
  })

  // Inventário: adicionar e remover itens (ficha completa).
  app.post('/characters/:id/inventory', {
    preHandler: validate({ params: IdParams, body: InventoryItemBody }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof IdParams>
    const { name, quantity, notes } = request.body as z.infer<typeof InventoryItemBody>
    try {
      const { rows } = await db.query(
        `INSERT INTO trik_character_items (character_id, name, quantity, notes, added_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, name, quantity, notes, created_at`,
        [id, name, quantity, notes || null, request.user!.userId]
      )
      return reply.code(201).send({ item: rows[0] })
    } catch (err: any) {
      if (err?.code === '23503') return reply.code(404).send({ error: 'Personagem não encontrado', code: 'NOT_FOUND' })
      throw err
    }
  })

  app.delete('/characters/:id/inventory/:itemId', {
    preHandler: validate({ params: InventoryItemParams }),
  }, async (request, reply) => {
    const { id, itemId } = request.params as z.infer<typeof InventoryItemParams>
    const { rowCount } = await db.query(
      `DELETE FROM trik_character_items WHERE id = $1 AND character_id = $2`, [itemId, id]
    )
    if (!rowCount) return reply.code(404).send({ error: 'Item não encontrado', code: 'NOT_FOUND' })
    return reply.code(204).send()
  })

  app.get('/character-traits', async (_request, reply) => {
    return reply.send({ traits: await TrikEffects.listAllCharacterTraits() })
  })

  app.get('/characters/:id/traits', {
    preHandler: validate({ params: IdParams }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof IdParams>
    return reply.send({ traits: await TrikEffects.listCharacterTraits(id) })
  })

  app.post('/characters/:id/traits', {
    preHandler: validate({ params: IdParams, body: TraitBody }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof IdParams>
    const { kind, itemId } = request.body as z.infer<typeof TraitBody>
    try {
      const created = await TrikEffects.unlockTrait(id, kind, itemId, request.user!.userId)
      return reply.code(created ? 201 : 200).send({ created })
    } catch (err: any) {
      if (err?.code === '23503') return reply.code(404).send({ error: 'Personagem ou item não encontrado', code: 'NOT_FOUND' })
      throw err
    }
  })

  app.delete('/characters/:id/traits/:kind/:itemId', {
    preHandler: validate({ params: CharacterTraitParams }),
  }, async (request, reply) => {
    const { id, kind, itemId } = request.params as z.infer<typeof CharacterTraitParams>
    if (!await TrikEffects.removeTrait(id, kind, itemId)) return reply.code(404).send({ error: 'Não estava desbloqueado', code: 'NOT_FOUND' })
    return reply.code(204).send()
  })

  // ── Regiões (aba Clima) e região do tópico ─────────────────────────────────

  app.get('/locations', async (_request, reply) => {
    return reply.send({ locations: await TrikEffects.listLocations() })
  })

  app.post('/locations', {
    preHandler: validate({ body: LocationBody }),
  }, async (request, reply) => {
    const { name, latitude, longitude } = request.body as z.infer<typeof LocationBody>
    try {
      return reply.code(201).send({ location: await TrikEffects.createLocation(name, latitude, longitude) })
    } catch (err: any) {
      if (err?.code === '23505') return reply.code(409).send({ error: 'Essa região já existe', code: 'DUPLICATE_NAME' })
      throw err
    }
  })

  app.delete('/locations/:id', {
    preHandler: validate({ params: IdParams }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof IdParams>
    if (!await TrikEffects.deleteLocation(id)) return reply.code(404).send({ error: 'Região não encontrada', code: 'NOT_FOUND' })
    return reply.code(204).send()
  })

  app.put('/threads/:id/location', {
    preHandler: validate({ params: IdParams, body: ThreadLocationBody }),
  }, async (request, reply) => {
    const { id } = request.params as z.infer<typeof IdParams>
    const { locationId } = request.body as z.infer<typeof ThreadLocationBody>
    try {
      if (!await TrikEffects.setThreadLocation(id, locationId)) {
        return reply.code(404).send({ error: 'Tópico não está marcado pra contar XP', code: 'NOT_FOUND' })
      }
    } catch (err: any) {
      if (err?.code === '23503') return reply.code(400).send({ error: 'Região não encontrada', code: 'VALIDATION' })
      throw err
    }
    return reply.code(204).send()
  })

  // Alertas saem dos limites do código (não ficam gravados) — a tela só mostra.
  const withAlerts = (days: TrikEffects.TrikWeatherDay[]) => days.map(d => ({ ...d, alerts: dayAlerts(d) }))

  // ── Semana de jogo (aba Clima). Selecionar a semana busca o clima de cada
  // região na Open-Meteo e posta o aviso no canal Clima (services/trik/weather).

  app.get('/game-week', async (_request, reply) => {
    const weekStart = await TrikEffects.getGameWeek()
    const weather = weekStart ? await TrikEffects.listWeatherWeek(weekStart) : []
    return reply.send({ weekStart, weather: withAlerts(weather) })
  })

  app.put('/game-week', {
    preHandler: validate({ body: GameWeekBody }),
  }, async (request, reply) => {
    const { weekStart } = request.body as z.infer<typeof GameWeekBody>
    await TrikEffects.setGameWeek(weekStart, request.user!.userId)
    const { weather, failed, noticeSent } = await syncGameWeek(weekStart)
    return reply.send({ weekStart, weather: withAlerts(weather), failed, noticeSent })
  })

  // ── Categorias que notificam todos os membros (trik_notify_categories) ─────
  // Devolve a lista plana com parent_id; a árvore é montada na tela. O
  // disparo em si é em routes/forums.ts (notificarCategoria).

  app.get('/notify-categories', async (_request, reply) => {
    const communityId = await getCommunityId()
    if (!communityId) return reply.code(503).send({ error: 'Community not configured' })
    return reply.send({ categories: await TrikModel.listNotifyCategories(communityId) })
  })

  app.put('/notify-categories', {
    preHandler: validate({ body: NotifyCategoriesBody }),
  }, async (request, reply) => {
    const communityId = await getCommunityId()
    if (!communityId) return reply.code(503).send({ error: 'Community not configured' })
    const { categoryIds } = request.body as z.infer<typeof NotifyCategoriesBody>
    await TrikModel.setNotifyCategories(categoryIds, communityId, request.user!.userId)
    return reply.send({ ok: true })
  })

  // ── Universo Alternativo (trik_013): raízes AU, herdadas pela subárvore ────

  app.get('/au-categories', async (_request, reply) => {
    const communityId = await getCommunityId()
    if (!communityId) return reply.code(503).send({ error: 'Community not configured' })
    return reply.send({ categories: await TrikAu.listAuCategories(communityId) })
  })

  app.get('/au-characters', async (_request, reply) => {
    return reply.send({ characters: await TrikAu.listAllAuCharacters() })
  })

  app.put('/au-categories', {
    preHandler: validate({ body: NotifyCategoriesBody }),
  }, async (request, reply) => {
    const communityId = await getCommunityId()
    if (!communityId) return reply.code(503).send({ error: 'Community not configured' })
    const { categoryIds } = request.body as z.infer<typeof NotifyCategoriesBody>
    await TrikAu.setAuCategories(categoryIds, communityId, request.user!.userId)
    return reply.send({ ok: true })
  })

  app.get('/au-narrators', async (_request, reply) => {
    const communityId = await getCommunityId()
    if (!communityId) return reply.code(503).send({ error: 'Community not configured' })
    return reply.send({ narrators: await TrikAu.listAuNarrators(communityId) })
  })

  app.post('/au-narrators', {
    preHandler: validate({ body: AuNarratorBody }),
  }, async (request, reply) => {
    const communityId = await getCommunityId()
    if (!communityId) return reply.code(503).send({ error: 'Community not configured' })
    const { categoryId, username } = request.body as z.infer<typeof AuNarratorBody>
    const ok = await TrikAu.addAuNarrator(categoryId, username, communityId, request.user!.userId)
    if (!ok) return reply.code(404).send({ error: 'Membro ou raiz de AU não encontrados', code: 'NOT_FOUND' })
    return reply.code(201).send({ ok: true })
  })

  app.delete('/au-narrators/:categoryId/:userId', {
    preHandler: validate({ params: AuNarratorParams }),
  }, async (request, reply) => {
    const { categoryId, userId } = request.params as z.infer<typeof AuNarratorParams>
    const ok = await TrikAu.removeAuNarrator(categoryId, userId)
    return ok ? reply.code(204).send() : reply.code(404).send({ error: 'Narrador não encontrado', code: 'NOT_FOUND' })
  })

  // ── Xp de narrador — ver models/trikNarrador.ts (trik_009, trik_018) ──────
  // Vários narradores, cada um com a sua tag (#lore, #au...) e o seu pool.

  app.get('/narradores', async (_request, reply) => {
    const narrators = await TrikNarrador.listNarrators()
    const balances  = await Promise.all(narrators.map(n => TrikNarrador.getNarratorBalance(n.user_id)))
    return reply.send({
      narrators: narrators.map((n, i) => ({ ...n, available: balances[i].available })),
    })
  })

  app.post('/narradores', {
    preHandler: validate({ body: NarradorAddBody }),
  }, async (request, reply) => {
    const { username, tag } = request.body as z.infer<typeof NarradorAddBody>
    try {
      return reply.code(201).send({ narrator: await TrikNarrador.addNarrator(username, tag, request.user!.userId) })
    } catch (err) {
      if (err instanceof TrikNarrador.NarratorAdminError) {
        return reply.code(err.code === 'USER_NOT_FOUND' ? 404 : 400).send({ error: err.message, code: err.code })
      }
      throw err
    }
  })

  app.delete('/narradores/:userId', async (request, reply) => {
    const { userId } = request.params as { userId: string }
    if (!/^[0-9a-f-]{36}$/i.test(userId)) return reply.code(404).send({ error: 'Narrador não encontrado', code: 'NOT_FOUND' })
    try {
      const ok = await TrikNarrador.removeNarrator(userId)
      return ok ? reply.code(204).send() : reply.code(404).send({ error: 'Narrador não encontrado', code: 'NOT_FOUND' })
    } catch (err) {
      if (err instanceof TrikNarrador.NarratorAdminError) return reply.code(400).send({ error: err.message, code: err.code })
      throw err
    }
  })

  // trik_020: tags extras do narrador (todas rendem xp pro mesmo pool).
  app.post('/narradores/:userId/tags', {
    preHandler: validate({ body: NarradorTagBody }),
  }, async (request, reply) => {
    const { userId } = request.params as { userId: string }
    const { tag } = request.body as z.infer<typeof NarradorTagBody>
    if (!/^[0-9a-f-]{36}$/i.test(userId)) return reply.code(404).send({ error: 'Narrador não encontrado', code: 'NOT_FOUND' })
    try {
      return reply.send({ tags: await TrikNarrador.addNarratorTags(userId, tag, request.user!.userId) })
    } catch (err) {
      if (err instanceof TrikNarrador.NarratorAdminError) {
        return reply.code(err.code === 'NOT_NARRATOR' ? 404 : 400).send({ error: err.message, code: err.code })
      }
      throw err
    }
  })

  app.delete('/narradores/:userId/tags/:tag', async (request, reply) => {
    const { userId, tag } = request.params as { userId: string; tag: string }
    if (!/^[0-9a-f-]{36}$/i.test(userId)) return reply.code(404).send({ error: 'Narrador não encontrado', code: 'NOT_FOUND' })
    try {
      return reply.send({ tags: await TrikNarrador.removeNarratorTag(userId, tag) })
    } catch (err) {
      if (err instanceof TrikNarrador.NarratorAdminError) {
        const status = err.code === 'NOT_NARRATOR' || err.code === 'TAG_NOT_FOUND' ? 404 : 400
        return reply.code(status).send({ error: err.message, code: err.code })
      }
      throw err
    }
  })

  app.get('/narradores/:userId', async (request, reply) => {
    const { userId } = request.params as { userId: string }
    const narrator = (await TrikNarrador.listNarrators()).find(n => n.user_id === userId)
    if (!narrator) return reply.code(404).send({ error: 'Narrador não encontrado', code: 'NOT_FOUND' })
    const [balance, characters, auCharacters, awards, distributions] = await Promise.all([
      TrikNarrador.getNarratorBalance(userId),
      TrikNarrador.listNarratorCharacters(userId),
      TrikNarrador.listNarratorAuCharacters(userId),
      TrikNarrador.listNarratorAwards(userId),
      TrikNarrador.listNarratorDistributions(userId),
    ])
    return reply.send({ narrator, balance, characters, auCharacters, awards, distributions })
  })

  app.post('/narradores/:userId/distribuir', {
    preHandler: validate({ body: NarradorDistribuirBody }),
  }, async (request, reply) => {
    const { characterId, xp, au } = request.body as z.infer<typeof NarradorDistribuirBody>
    const { userId } = request.params as { userId: string }
    if (!(await TrikNarrador.listNarrators()).some(n => n.user_id === userId)) {
      return reply.code(404).send({ error: 'Narrador não encontrado', code: 'NOT_FOUND' })
    }

    try {
      const result = await TrikNarrador.distributeNarratorXp(userId, characterId, xp, request.user!.userId, !!au)
      if (result.leveledUp) {
        notifyLevelUp(characterId, result.characterName)
          .catch(err => request.log.warn({ err }, '[trik:narrador] notifyLevelUp failed'))
      }
      return reply.send(result)
    } catch (err) {
      if (err instanceof TrikNarrador.NarratorDistributionError) {
        return reply.code(400).send({ error: err.message, code: err.code })
      }
      throw err
    }
  })

  // GET /admin/trik/threads/:id — estado de XP e região (Fase 3) de um tópico.
  // O toggle em si é feito por PATCH /api/v1/forums/threads/:id
  // (is_xp_enabled), restrito a owner/admin — ver routes/forums.ts.
  app.get('/threads/:id', async (request, reply) => {
    const { id } = request.params as { id: string }
    const [enabled, locationId] = await Promise.all([TrikModel.isXpThread(id), TrikEffects.getThreadLocation(id)])
    return reply.send({ enabled, locationId })
  })

  // ── Perfil do bot "Trik" (avatar + bio exibidos no chat/painel de membros) ──

  app.get('/bot', async (_request, reply) => {
    const bot = await getTrikBotProfile()
    if (!bot) return reply.code(503).send({ error: 'Bot indisponível' })
    return reply.send({ bot })
  })

  app.put('/bot', {
    preHandler: validate({ body: BotProfileBody }),
  }, async (request, reply) => {
    const body = request.body as z.infer<typeof BotProfileBody>
    const bot = await updateTrikBotProfile(body)
    if (!bot) return reply.code(503).send({ error: 'Bot indisponível' })
    return reply.send({ bot })
  })

  app.post('/bot/avatar', async (request, reply) => {
    const data = await request.file()
    if (!data) return reply.code(400).send({ error: 'Nenhum arquivo enviado' })
    if (!ALLOWED_MIME_AVATAR.includes(data.mimetype)) {
      return reply.code(400).send({ error: 'Formato não suportado (JPEG, PNG, WebP, GIF)' })
    }

    // Buffer o arquivo pra escanear os magic bytes antes de gravar em disco
    // — mesmo padrão de POST /admin/branding/upload.
    const chunks: Buffer[] = []
    for await (const chunk of data.file) chunks.push(chunk as Buffer)
    const fileBuffer = Buffer.concat(chunks)

    const scan = scanBuffer(fileBuffer, data.mimetype)
    if (!scan.ok) {
      return reply.code(400).send({ error: `Arquivo rejeitado: ${scan.reason}` })
    }

    const ext      = data.mimetype.split('/')[1].replace('jpeg', 'jpg')
    const filename = `${randomUUID()}.${ext}`
    const dir      = path.join(process.cwd(), 'uploads', 'trik-bot')
    mkdirSync(dir, { recursive: true })
    await import('fs/promises').then(fs => fs.writeFile(path.join(dir, filename), fileBuffer))

    return reply.send({ url: `/uploads/trik-bot/${filename}` })
  })
}
