/**
 * Módulo RPG (trik) — Fase 2, Fluxo 1: orquestra parse → match → cálculo →
 * gravação de XP por post de cena, e o aviso de level up no chat.
 * Ver plans/fase-dois.md ("Fluxo 1"/"Fluxo 2") e
 * plans/fase-dois-passo-a-passo.md, passos 3–5.
 *
 * Convenção da Fase 1 mantida: nunca lança — o chamador (routes/forums.ts)
 * não pode ter a resposta de criar/editar um post derrubada por um erro no
 * RPG. Qualquer falha interna vira log + resultado "not awarded".
 */

import { parseScenePost, parseFooterTags, parseFooterMeta, stripTags } from './sceneParser'
import { computeTraining, periodOf, type AlertOutcome } from './bonusEngine'
import { dayAlerts, addDays, type Climate } from '../weather'
import { matchCharacterByHeader, matchByHeader, explainHeaderMatch } from './matcher'
import {
  calculateSceneXp, calculateTrainingSceneXp, calculateNarratorXp,
  applyPermit, permitMultiplier,
} from './calc'
import {
  getPlayer, isXpThread, getCharactersWithTemplate, applySceneAward, revertSceneAward, listAwardedPostIdsByThread,
  getChannelPurposes, getOrCreateProgress, setSceneRejection, clearSceneRejection, NARRADOR,
  getCharacterOwnerUsername,
} from '../../../models/trik'
import {
  getGameWeek, getThreadWeatherDay, listCharacterEffects, findPartnerCharacters,
} from '../../../models/trikEffects'
import {
  findCatalogByName, getMasteryUsedToday, type CatalogEntry, type MasteryKind,
} from '../../../models/trikMastery'
import {
  getNarratorTagsFor, hasNarratorTag, applyNarratorAward, revertNarratorAward, listNarratorAwardedPostIdsByThread,
} from '../../../models/trikNarrador'
import {
  isAuThread, getAuCharactersWithTemplate, applyAuSceneAward, revertAuSceneAward, listAuAwardedPostIdsByThread,
} from '../../../models/trikAu'
import { postTrikMessage, reactSceneCounted, reactSceneRejected, clearSceneMarks } from '../bot'
import { botSafe, mentionUser } from '../text'

export type SceneRejectionReason = 'no_structure' | 'no_player' | 'no_match' | 'below_minimum' | 'invalid_date'

/** Crédito de maestria de uma cena #treino/#aula (só presente quando a cena
 *  teve tag válida — ver planTraining). */
export interface SceneMasteryResult {
  kind:      MasteryKind
  name:      string
  units:     number
  level:     number
  leveledUp: boolean
}

export type SceneXpResult =
  // already_awarded: o post já tinha prêmio (edições concorrentes) — nada foi creditado de novo.
  | { awarded: false; reason: 'not_xp_thread' | SceneRejectionReason | 'already_awarded' | 'error' }
  | { awarded: true; characterId: string; xp: number; leveledUp: boolean; mastery?: SceneMasteryResult }
  // Cena de narrador (#lore): o xp foi pro pool do narrador, não pra um personagem.
  | { awarded: true; narrator: true; xp: number }
  // Cena no AU (trik_014): xp só acumula no personagem AU — sem nível nem maestria.
  | { awarded: true; au: true; characterId: string; xp: number }

async function getAnnounceChannel(): Promise<string | null> {
  const purposes = await getChannelPurposes()
  return purposes.find(p => p.purpose === 'anuncio')?.channel_id ?? null
}

/** Marca com ❌ (reação do bot Trik no próprio post) quando um post num
 *  tópico XP-elegível não gera xp — mas só pelos motivos "isso deveria ter
 *  funcionado e não funcionou" (nunca pra 'not_xp_thread', que é o caso
 *  normal da maioria das respostas de um fórum). O motivo fica gravado pro
 *  frontend mostrar ao clicar no ❌. */
async function notifySceneRejected(postId: string, reason: SceneRejectionReason): Promise<void> {
  await setSceneRejection(postId, reason)
  await reactSceneRejected(postId)
}

export async function notifyLevelUp(characterId: string, characterName: string): Promise<void> {
  const announceChannel = await getAnnounceChannel()
  if (!announceChannel) return // nenhum canal configurado — não é erro, só não avisa
  await postTrikMessage(announceChannel, `🎉 <strong>${botSafe(characterName)}</strong> subiu de nível!`)

  // Decisão assumida (ver fase-dois-passo-a-passo.md, passo 0): aviso de
  // "pontos disponíveis" reusa o mesmo canal de anúncio.
  const progress = await getOrCreateProgress(characterId)
  const hasAvailablePoints =
    progress.points_conduct     > progress.spent_conduct ||
    progress.points_principles  > progress.spent_principles ||
    progress.points_preferences > progress.spent_preferences ||
    progress.points_natural_aptitudes  > progress.spent_natural_aptitudes ||
    progress.points_acquired_aptitudes > progress.spent_acquired_aptitudes
  if (hasAvailablePoints) {
    const owner = await getCharacterOwnerUsername(characterId)
    await postTrikMessage(
      announceChannel,
      `✨ <strong>${botSafe(characterName)}</strong> tem pontos disponíveis pra distribuir — use /levelup.` +
      (owner ? ` ${mentionUser(owner)}` : '')
    )
  }
}

interface TrainingPlan {
  kind:  MasteryKind
  entry: CatalogEntry
  /** xp de personagem da cena, já com a redução de cena de treino. */
  xp:    number
  /** Unidades creditadas (com bônus/penalidade). */
  units: number
  /** Unidades brutas que gastaram teto (0 = penalizada/proibida). */
  rawUnits:     number
  reqReduction: number
  gameDate:     string | null
  outcome:      AlertOutcome
  /** Tipos de alerta vermelho do dia (aviso de "passando mal"). */
  redAlerts:    string[]
  detail:       Record<string, unknown>
}

type TrainingDecision = TrainingPlan | { rejected: 'invalid_date' } | null

/**
 * Decide se a cena conta como treino/estudo e quanto rende (Fase 3: motor de
 * bônus, plans/fase-tres-bonus.md §2.5). Devolve null (cena normal, sem
 * redução de xp nem crédito de maestria) quando:
 *  - não há tag, ou a tag não tem nome logo depois;
 *  - #treino e #aula aparecem juntos (o plano não define prioridade, então
 *    não inventa uma regra);
 *  - o nome não existe no catálogo (só pré-cadastrado — hashtag solta é
 *    ignorada, não cria arma/matéria);
 *  - o teto diário do personagem nesse tipo (3 + limite_diario, por data
 *    in-game) já foi atingido — a cena vira xp básico.
 * `{ rejected }` quando a Data cai fora da semana em jogo.
 */
async function planTraining(p: {
  characterId: string; playerId: string; threadId: string; postId: string; cenaLength: number; footer: string
}): Promise<TrainingDecision> {
  const tags = parseFooterTags(p.footer)
  let kind: MasteryKind
  let name: string
  if (tags.treino && !tags.aula)      { kind = 'weapon';    name = tags.treino }
  else if (tags.aula && !tags.treino) { kind = 'knowledge'; name = tags.aula }
  else return null

  const entry = await findCatalogByName(kind, name)
  if (!entry) return null

  const meta = parseFooterMeta(p.footer)
  const gameDate = meta.gameDate ?? null
  const weekStart = await getGameWeek()
  if (weekStart && gameDate && (gameDate < weekStart || gameDate > addDays(weekStart, 6))) {
    return { rejected: 'invalid_date' }
  }

  const weather = gameDate ? await getThreadWeatherDay(p.threadId, gameDate) : null
  const alerts = weather ? dayAlerts(weather) : []
  const period = weather ? periodOf(meta.gameTime ?? null, weather.sunrise, weather.sunset) : null

  const own = (await listCharacterEffects([p.characterId]))[p.characterId] ?? []
  // Espelho: só personagens de OUTROS jogadores no #com (NPC não conta).
  const partnerIds = own.some(e => e.effect === 'espelho')
    ? await findPartnerCharacters(meta.companions, p.playerId)
    : []
  const partnerEffects = partnerIds.length > 0 ? await listCharacterEffects(partnerIds) : {}

  const activity = kind === 'weapon' ? 'treino' : 'aula'
  const usedRaw = await getMasteryUsedToday(p.characterId, kind, p.postId, gameDate)
  const result = computeTraining(own, partnerIds.map(id => partnerEffects[id] ?? []), {
    activity,
    target:       { id: entry.id, category: entry.category, group: entry.category_group ?? null },
    cenaLength:   p.cenaLength,
    usedRawToday: usedRaw,
    climate:      (weather?.climate as Climate | null) ?? null,
    period,
    hasCompanion: meta.companions.length > 0,
    alerts,
  })

  const blocked = result.outcome === 'forbidden' || result.outcome === 'zero'
  if (!blocked && result.rawUnits <= 0) return null // teto do dia atingido

  const remaining = Math.max(0, result.capTotal - usedRaw)
  return {
    kind, entry,
    // Proibida/zerada: não houve treino de fato — xp de cena cheio.
    xp:           blocked ? calculateSceneXp(p.cenaLength) : calculateTrainingSceneXp(p.cenaLength, remaining),
    units:        result.units,
    rawUnits:     result.consumesCap ? result.rawUnits : 0,
    reqReduction: result.reqReduction,
    gameDate,
    outcome:      result.outcome,
    redAlerts:    alerts.filter(a => a.level === 'vermelho').map(a => a.kind),
    detail: {
      activity, gameDate, gameTime: meta.gameTime ?? null,
      climate: weather?.climate ?? null, period, alerts,
      companions: meta.companions,
      outcome: result.outcome, rawUnits: result.rawUnits, multiplier: result.multiplier,
      penalty: result.penalty, bonusesBlocked: result.bonusesBlocked, capTotal: result.capTotal,
      reqReduction: result.reqReduction, appliedEffects: result.appliedEffects,
      mirroredFrom: result.mirroredFrom === null ? null : partnerIds[result.mirroredFrom],
    },
  }
}

const ALERT_NAME: Record<string, string> = { calor: 'calor extremo', frio: 'frio extremo', umidade: 'ar extremamente seco' }

/** Treino em alerta vermelho: aviso no canal Alertas marcando o narrador. */
async function notifyFeelingSick(characterId: string, characterName: string, redAlerts: string[]): Promise<void> {
  const channelId = (await getChannelPurposes()).find(p => p.purpose === 'alertas')?.channel_id
  if (!channelId) return
  const why = redAlerts.map(k => ALERT_NAME[k] ?? k).join(' e ')
  const owner = await getCharacterOwnerUsername(characterId)
  await postTrikMessage(
    channelId,
    `🤒 <strong>${botSafe(characterName)}</strong> tentou treinar sob alerta vermelho (${why}) e está passando mal. ${owner ? `${mentionUser(owner)} ` : ''}@${NARRADOR.username}`
  )
}

export async function notifyMasteryLevelUp(
  characterName: string, mastery: Pick<SceneMasteryResult, 'kind' | 'name' | 'level'>
): Promise<void> {
  const announceChannel = await getAnnounceChannel()
  if (!announceChannel) return
  const { kind, level } = mastery
  const who  = botSafe(characterName)
  const what = botSafe(mastery.name)
  await postTrikMessage(
    announceChannel,
    kind === 'weapon'
      ? `🗡️ <strong>${who}</strong> subiu de maestria em <strong>${what}</strong> (nível ${level})!`
      : `📚 <strong>${who}</strong> subiu de nível em <strong>${what}</strong> (nível ${level})!`
  )
}

export async function processScenePost(params: {
  threadId: string
  postId: string
  authorUserId: string
  content: string
}): Promise<SceneXpResult> {
  try {
    if (!await isXpThread(params.threadId)) return { awarded: false, reason: 'not_xp_thread' }

    const parsed = parseScenePost(params.content)

    // Cena de narrador: post de um narrador com uma das tags DELE (trik_018,
    // trik_020: #lore, #au...). Não exige estrutura de plaquinha: com estrutura
    // conta só a cena, sem ela o post todo. Autor que não é narrador, ou post
    // sem nenhuma tag dele, segue o fluxo normal de cena.
    const plain = stripTags(params.content)
    const narratorTags = await getNarratorTagsFor(params.authorUserId)
    const usedTags = narratorTags.filter(tag => hasNarratorTag(plain, tag))
    if (usedTags.length > 0) {
      return await processNarratorPost(params.authorUserId, params.postId, parsed?.cena ?? plain, usedTags)
    }

    if (!parsed) {
      await notifySceneRejected(params.postId, 'no_structure')
      return { awarded: false, reason: 'no_structure' }
    }

    if (await isAuThread(params.threadId)) {
      return await processAuScenePost(params.authorUserId, params.postId, parsed.header, parsed.cena.length)
    }

    const player = await getPlayer(params.authorUserId)
    if (!player) {
      await notifySceneRejected(params.postId, 'no_player')
      return { awarded: false, reason: 'no_player' }
    }

    const character = await matchCharacterByHeader(player.id, parsed.header)
    if (!character) {
      await notifySceneRejected(params.postId, 'no_match')
      return { awarded: false, reason: 'no_match' }
    }

    const baseXp = calculateSceneXp(parsed.cena.length)
    if (baseXp <= 0) {
      await notifySceneRejected(params.postId, 'below_minimum')
      return { awarded: false, reason: 'below_minimum' }
    }

    // O gate de 500 caracteres acima vale pra qualquer cena; só depois dele é
    // que o footer importa (cena curta demais já foi rejeitada).
    const decision = await planTraining({
      characterId: character.id, playerId: player.id, threadId: params.threadId,
      postId: params.postId, cenaLength: parsed.cena.length, footer: parsed.footer,
    })
    if (decision && 'rejected' in decision) {
      await notifySceneRejected(params.postId, decision.rejected)
      return { awarded: false, reason: decision.rejected }
    }
    const training = decision
    // Passe do jogador (trik_026): multiplica o xp final da cena, treino incluso.
    const xp = applyPermit(training?.xp ?? baseXp, permitMultiplier(player))

    // Prêmio + xp + maestria numa transação só. null = o post já tinha prêmio
    // (edições concorrentes): não credita de novo nem mexe na reação.
    const applied = await applySceneAward(
      character.id, params.postId, xp,
      training
        ? {
            kind: training.kind, itemId: training.entry.id, units: training.units,
            rawUnits: training.rawUnits, reqReduction: training.reqReduction,
          }
        : undefined,
      training ? { gameDate: training.gameDate, bonusDetail: training.detail } : {}
    )
    if (!applied) return { awarded: false, reason: 'already_awarded' }

    const { leveledUp } = applied
    const mastery: SceneMasteryResult | undefined = training && applied.mastery
      ? {
          kind: training.kind, name: training.entry.name, units: training.units,
          level: applied.mastery.level, leveledUp: applied.mastery.leveledUp,
        }
      : undefined
    await reactSceneCounted(params.postId)

    if (leveledUp) {
      await notifyLevelUp(character.id, character.name)
    }
    if (mastery?.leveledUp) {
      await notifyMasteryLevelUp(character.name, mastery)
    }
    if (training?.outcome === 'forbidden') {
      await notifyFeelingSick(character.id, character.name, training.redAlerts)
    }

    return { awarded: true, characterId: character.id, xp, leveledUp, ...(mastery && { mastery }) }
  } catch (err) {
    console.warn('[trik:xp] processScenePost error:', err)
    return { awarded: false, reason: 'error' }
  }
}

/** Cena no AU: mesmo match de plaquinha e mesma conta de xp de cena, mas sem
 *  #treino/#aula, efeitos nem level up — o xp só acumula. Não exige /registro. */
async function processAuScenePost(userId: string, postId: string, header: string, cenaLength: number): Promise<SceneXpResult> {
  const character = matchByHeader(await getAuCharactersWithTemplate(userId), header, userId)
  if (!character) {
    await notifySceneRejected(postId, 'no_match')
    return { awarded: false, reason: 'no_match' }
  }
  const xp = calculateSceneXp(cenaLength)
  if (xp <= 0) {
    await notifySceneRejected(postId, 'below_minimum')
    return { awarded: false, reason: 'below_minimum' }
  }
  if (!await applyAuSceneAward(character.id, postId, xp)) return { awarded: false, reason: 'already_awarded' }
  await reactSceneCounted(postId)
  return { awarded: true, au: true, characterId: character.id, xp }
}

async function processNarratorPost(narratorId: string, postId: string, text: string, tags: string[]): Promise<SceneXpResult> {
  const xp = calculateNarratorXp(text.length)
  if (xp <= 0) {
    await notifySceneRejected(postId, 'below_minimum')
    return { awarded: false, reason: 'below_minimum' }
  }
  if (!await applyNarratorAward(narratorId, postId, xp, tags)) return { awarded: false, reason: 'already_awarded' }
  await reactSceneCounted(postId)
  return { awarded: true, narrator: true, xp }
}

/**
 * Desfaz o prêmio de um post. Chamadores (routes/forums.ts):
 *  - PUT /posts/:id: `await` o revert ANTES de reprocessar (o reprocesso põe
 *    ✅ ou ❌ de novo conforme a nova versão — aqui só tira as duas);
 *  - DELETE /posts/:id: ANTES de apagar o post — trik_scene_awards tem
 *    ON DELETE CASCADE, e com o post já removido não sobra linha pra reverter.
 * Nunca lança (convenção do módulo): erro vira log.
 */
export async function revertScenePost(postId: string): Promise<void> {
  try {
    await revertSceneAward(postId)
    await revertNarratorAward(postId)
    await revertAuSceneAward(postId)
    await clearSceneRejection(postId)
    await clearSceneMarks(postId)
  } catch (err) {
    console.warn('[trik:xp] revertScenePost error:', err)
  }
}

/** Desfaz o prêmio de TODOS os posts de um tópico — chamar antes de apagar o
 *  tópico (o CASCADE apaga os posts e, com eles, os prêmios). Nunca lança. */
export async function revertThreadScenes(threadId: string): Promise<void> {
  try {
    const postIds = new Set([
      ...await listAwardedPostIdsByThread(threadId),
      ...await listNarratorAwardedPostIdsByThread(threadId),
      ...await listAuAwardedPostIdsByThread(threadId),
    ])
    for (const postId of postIds) {
      await revertScenePost(postId)
    }
  } catch (err) {
    console.warn('[trik:xp] revertThreadScenes error:', err)
  }
}

// ─── Prévia ao vivo (editor) ────────────────────────────────────────────────
// Roda o MESMO caminho de processScenePost (parse → match → treino → passe),
// mas só lendo: nada é gravado, nenhuma reação, nenhum aviso. O editor chama
// com debounce enquanto o jogador escreve. É estimativa: outra cena postada
// antes desta (mesmo dia in-game) muda o teto.

const NO_POST = '00000000-0000-0000-0000-000000000000'

export interface ScenePreview {
  xpThread:   boolean
  type:       'scene' | 'au' | 'narrator' | null
  structure:  boolean
  cenaChars:  number
  /** Por candidato: o que foi achado no cabeçalho. */
  candidates: Array<{ name: string; nameFound: boolean; signatureFound: boolean }>
  character:  string | null
  /** Por que não renderia xp (mesmos códigos do ❌), null = renderia. */
  problem:    SceneRejectionReason | 'ambiguous' | null
  xp:         number
  baseXp:     number
  permitMultiplier: number
  /** Tag #treino/#aula com nome que não existe no catálogo (vira cena normal). */
  unknownTag: { activity: 'treino' | 'aula'; name: string } | null
  training: null | {
    activity: 'treino' | 'aula'; target: string; units: number; rawUnits: number
    capTotal: number; usedToday: number; outcome: string; multiplier: number; gameDate: string | null
  }
}

export async function previewScenePost(params: {
  threadId: string; authorUserId: string; content: string; postId?: string
}): Promise<ScenePreview> {
  const out: ScenePreview = {
    xpThread: false, type: null, structure: false, cenaChars: 0, candidates: [], character: null,
    problem: null, xp: 0, baseXp: 0, permitMultiplier: 1, unknownTag: null, training: null,
  }
  if (!await isXpThread(params.threadId)) return out
  out.xpThread = true

  const parsed = parseScenePost(params.content)
  const plain  = stripTags(params.content)

  const narratorTags = await getNarratorTagsFor(params.authorUserId)
  if (narratorTags.some(tag => hasNarratorTag(plain, tag))) {
    const text = parsed?.cena ?? plain
    out.type = 'narrator'; out.structure = !!parsed; out.cenaChars = text.length
    out.xp = out.baseXp = calculateNarratorXp(text.length)
    if (out.xp <= 0) out.problem = 'below_minimum'
    return out
  }

  if (!parsed) { out.problem = 'no_structure'; return out }
  out.structure = true
  out.cenaChars = parsed.cena.length
  out.baseXp    = calculateSceneXp(parsed.cena.length)

  const pickOne = <T extends { name: string; template_name: string | null; template_signature: string | null }>(list: T[], ownerId: string) => {
    out.candidates = explainHeaderMatch(list, parsed.header).map(e => ({
      name: e.character.name, nameFound: e.nameFound, signatureFound: e.signatureFound,
    }))
    const hits = out.candidates.filter(c => c.nameFound && c.signatureFound).length
    if (hits > 1) { out.problem = 'ambiguous'; return null }
    return matchByHeader(list, parsed.header, ownerId)
  }

  if (await isAuThread(params.threadId)) {
    out.type = 'au'
    const ch = pickOne(await getAuCharactersWithTemplate(params.authorUserId), params.authorUserId)
    if (!ch) { out.problem ??= 'no_match'; return out }
    out.character = ch.name
    out.xp = out.baseXp
    if (out.xp <= 0) out.problem = 'below_minimum'
    return out
  }

  out.type = 'scene'
  const player = await getPlayer(params.authorUserId)
  if (!player) { out.problem = 'no_player'; return out }
  const character = pickOne(await getCharactersWithTemplate(player.id), player.id)
  if (!character) { out.problem ??= 'no_match'; return out }
  out.character = character.name
  if (out.baseXp <= 0) { out.problem = 'below_minimum'; return out }

  const tags = parseFooterTags(parsed.footer)
  const tagged = tags.treino && !tags.aula ? { activity: 'treino' as const, kind: 'weapon' as MasteryKind, name: tags.treino }
               : tags.aula && !tags.treino ? { activity: 'aula'   as const, kind: 'knowledge' as MasteryKind, name: tags.aula }
               : null
  if (tagged && !await findCatalogByName(tagged.kind, tagged.name)) {
    out.unknownTag = { activity: tagged.activity, name: tagged.name }
  }

  const postId = params.postId ?? NO_POST
  const decision = await planTraining({
    characterId: character.id, playerId: player.id, threadId: params.threadId,
    postId, cenaLength: parsed.cena.length, footer: parsed.footer,
  })
  if (decision && 'rejected' in decision) { out.problem = decision.rejected; return out }

  out.permitMultiplier = permitMultiplier(player)
  out.xp = applyPermit(decision?.xp ?? out.baseXp, out.permitMultiplier)
  if (decision) {
    const d = decision.detail as { activity: 'treino' | 'aula'; capTotal: number; multiplier: number }
    out.training = {
      activity: d.activity, target: decision.entry.name, units: decision.units, rawUnits: decision.rawUnits,
      capTotal: d.capTotal, multiplier: d.multiplier, outcome: decision.outcome, gameDate: decision.gameDate,
      usedToday: await getMasteryUsedToday(character.id, decision.kind, postId, decision.gameDate),
    }
  }
  return out
}
