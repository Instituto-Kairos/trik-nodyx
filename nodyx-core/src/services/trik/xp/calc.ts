/**
 * Módulo RPG (trik) — Fluxo 1 (Fase 2): cálculo de XP por tamanho de cena.
 * Ver plans/fase-dois.md, seção "Fluxo 1", item 3 — regra confirmada com o
 * usuário: acima de 800 caracteres a conta INTEIRA usa a taxa 1.8x (não é
 * progressivo, não é "os primeiros 800 numa taxa, o excedente noutra").
 */

export function calculateSceneXp(cenaLength: number): number {
  if (cenaLength < 500) return 0
  const base = (cenaLength / 500) * 10
  return Math.round(cenaLength > 800 ? base * 1.8 : base)
}

// ─── Passes do jogador (trik_026) ───────────────────────────────────────────
// Valem pro xp de cena de todos os personagens do jogador (normal e
// #treino/#aula — AU e narrador não). Um passe "de tipo" no máximo; o
// Multíparo acumula multiplicando em cima (1.5 × 1.4 = 2.1).

export const PERMIT_TYPES = ['estudantil', 'trabalhista_1', 'trabalhista_2'] as const
export type PermitType = typeof PERMIT_TYPES[number]

export const PERMIT_MULTIPLIER: Record<PermitType, number> = {
  estudantil:    1.5,
  trabalhista_1: 1.6,
  trabalhista_2: 1.75,
}
export const MULTIPARO_MULTIPLIER = 1.4

export function permitMultiplier(p: { permit_type: string | null; permit_multiparo: boolean }): number {
  const base = PERMIT_MULTIPLIER[p.permit_type as PermitType] ?? 1
  return base * (p.permit_multiparo ? MULTIPARO_MULTIPLIER : 1)
}

/** xp de cena já calculado × multiplicador do passe, arredondado. */
export function applyPermit(xp: number, multiplier: number): number {
  return multiplier === 1 ? xp : Math.round(xp * multiplier)
}

// ─── Cenas de treino/estudo (#treino / #aula) ───────────────────────────────
// Ver plans/TRIK-PROJECT.md, seção 4 (fluxo do "DETECTAR BUFFS"). Sem
// bônus de aptidão/#com ainda — isso é Fase 3.

/** Caracteres de cena que equivalem a 1.0 unidade de treino ("treino leve"). */
export const MASTERY_UNIT_CHARS = 500
/** 3.0 unidades (1500 chars) = "treino pesado": o máximo que um personagem
 *  pontua POR DIA (buffs não passam disso), somando todas as cenas do dia. */
export const DAILY_MASTERY_CAP_UNITS = 3

const round2 = (n: number) => Math.round(n * 100) / 100

/** Quanto ainda resta do teto diário depois de `usedUnits` já creditadas
 *  hoje (0 = teto atingido). */
export function remainingDailyMastery(usedUnits: number): number {
  return round2(Math.max(0, DAILY_MASTERY_CAP_UNITS - usedUnits))
}

/** Unidades de maestria de uma cena: chars / 500 (842 chars → 1.68), limitadas
 *  ao que ainda resta do teto diário — sozinha, uma cena rende no máximo 3.0. */
export function calculateMasteryUnits(
  cenaLength: number,
  remainingUnits: number = DAILY_MASTERY_CAP_UNITS
): number {
  return round2(Math.max(0, Math.min(cenaLength / MASTERY_UNIT_CHARS, remainingUnits)))
}

/**
 * XP de personagem de uma cena com #treino/#aula válido, em dois blocos:
 *
 *  1. Treino: os caracteres que cabem no que resta do teto diário
 *     (`remainingUnits` × 500). Regra de treino sobre esse bloco: xp base
 *     dele (com 1.8x se o bloco passa de 800) × 0.2 (até 1000 chars) ou
 *     × 0.5 (até 1500).
 *  2. Excedente: o resto da cena, com xp normal (chars/500 × 10). O 1.8x
 *     vale se a cena INTEIRA (treino + excedente) passa de 800 chars.
 *
 * O xp da cena é a soma dos dois. O gate de 500 chars vale pra cena toda.
 */
export function calculateTrainingSceneXp(
  cenaLength: number,
  remainingUnits: number = DAILY_MASTERY_CAP_UNITS
): number {
  if (cenaLength < 500) return 0
  const trainChars  = Math.max(0, Math.min(cenaLength, remainingUnits * MASTERY_UNIT_CHARS))
  const extraChars  = cenaLength - trainChars

  let trainXp = 0
  if (trainChars > 0) {
    const trainBase = Math.round((trainChars / 500) * 10 * (trainChars > 800 ? 1.8 : 1))
    trainXp = Math.round(trainBase * (trainChars <= 1000 ? 0.2 : 0.5))
  }
  const extraXp = Math.round((extraChars / 500) * 10 * (cenaLength > 800 ? 1.8 : 1))
  return trainXp + extraXp
}

// ─── Xp de narrador (#lore) ─────────────────────────────────────────────────
// Ver models/trikNarrador.ts. Proporcional como a cena normal (750 chars =
// 22.5 → 23), mesmo mínimo de 500 caracteres, mas sem a taxa 1.8x.

export const NARRATOR_XP_PER_500 = 15

export function calculateNarratorXp(textLength: number): number {
  if (textLength < 500) return 0
  return Math.round((textLength / 500) * NARRATOR_XP_PER_500)
}
