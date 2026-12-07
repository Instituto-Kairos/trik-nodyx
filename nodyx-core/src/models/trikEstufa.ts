/**
 * Estufa (minigame) — ver migrations/trik_033_estufa.sql.
 *
 * Regras:
 *  - O admin mantém o catálogo de espécies (Y, Z e tipo).
 *  - Qualquer jogador com pelo menos 1 personagem planta e rega.
 *  - Rega: no máximo X regas do mesmo jogador na mesma planta em qualquer
 *    janela de Y horas, X = nº de personagens do jogador.
 *  - Pronta para colher: water_count >= required_waters E
 *    planted_at + required_hours <= agora.
 *  - Colher põe yield_quantity no inventário comum da estufa.
 *  - Saque (só erva/flor): baixa o inventário e grava o registro. Não envia
 *    nada para trik_character_items.
 */

import type { PoolClient } from 'pg'
import { db } from '../config/database'

export type SpeciesKind = 'erva' | 'flor' | 'outro'
export const WITHDRAWABLE_KINDS: SpeciesKind[] = ['erva', 'flor']

export class EstufaError extends Error {
  constructor(public status: number, message: string, public code = 'ESTUFA') {
    super(message)
  }
}

export interface SpeciesInput {
  name: string
  kind: SpeciesKind
  icon: string
  description?: string | null
  water_window_hours: number
  required_waters: number
  required_hours: number
  yield_quantity: number
  active?: boolean
}

async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const out = await fn(client)
    await client.query('COMMIT')
    return out
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

/** X: quantas regas o jogador pode dar numa planta por janela. */
async function wateringAllowance(c: PoolClient | typeof db, userId: string): Promise<number> {
  const { rows } = await c.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM trik_characters WHERE player_id = $1`, [userId]
  )
  return rows[0]?.n ?? 0
}

// ── Catálogo ──────────────────────────────────────────────────────────────────

export async function listSpecies(includeInactive: boolean) {
  const { rows } = await db.query(
    `SELECT * FROM trik_estufa_species
     ${includeInactive ? '' : 'WHERE active'}
     ORDER BY active DESC, name`
  )
  return rows
}

function uniqueName(err: any): never {
  if (err?.code === '23505') throw new EstufaError(409, 'Já existe uma espécie com esse nome', 'CONFLICT')
  throw err
}

export async function createSpecies(s: SpeciesInput) {
  try {
    const { rows } = await db.query(
      `INSERT INTO trik_estufa_species
         (name, kind, icon, description, water_window_hours, required_waters, required_hours, yield_quantity, active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [s.name, s.kind, s.icon, s.description || null, s.water_window_hours,
       s.required_waters, s.required_hours, s.yield_quantity, s.active ?? true]
    )
    return rows[0]
  } catch (err) { uniqueName(err) }
}

export async function updateSpecies(id: string, s: SpeciesInput) {
  try {
    const { rows } = await db.query(
      `UPDATE trik_estufa_species SET
         name=$2, kind=$3, icon=$4, description=$5, water_window_hours=$6,
         required_waters=$7, required_hours=$8, yield_quantity=$9, active=$10
       WHERE id=$1 RETURNING *`,
      [id, s.name, s.kind, s.icon, s.description || null, s.water_window_hours,
       s.required_waters, s.required_hours, s.yield_quantity, s.active ?? true]
    )
    if (!rows[0]) throw new EstufaError(404, 'Espécie não encontrada', 'NOT_FOUND')
    return rows[0]
  } catch (err) { uniqueName(err) }
}

/** Só apaga espécie que nunca foi plantada; senão, o admin desativa. */
export async function deleteSpecies(id: string) {
  try {
    const { rowCount } = await db.query(`DELETE FROM trik_estufa_species WHERE id = $1`, [id])
    if (!rowCount) throw new EstufaError(404, 'Espécie não encontrada', 'NOT_FOUND')
  } catch (err: any) {
    if (err?.code === '23503') {
      throw new EstufaError(409, 'Essa espécie já foi plantada ou está no inventário. Desative em vez de apagar.', 'IN_USE')
    }
    throw err
  }
}

// ── Estado da estufa ──────────────────────────────────────────────────────────

/** Plantas crescendo, com o estado da rega do jogador que pediu. */
export async function listPlants(userId: string | null) {
  const { rows } = await db.query(
    `SELECT p.id, p.planted_at, p.water_count, u.username AS planter_username,
            s.id AS species_id, s.name, s.kind, s.icon, s.water_window_hours,
            s.required_waters, s.required_hours, s.yield_quantity,
            p.planted_at + make_interval(hours => s.required_hours) AS mature_at,
            (p.water_count >= s.required_waters
              AND p.planted_at + make_interval(hours => s.required_hours) <= NOW()) AS ready,
            COALESCE(w.n, 0)::int AS my_waters_in_window,
            w.oldest AS my_oldest_in_window
     FROM trik_estufa_plants p
     JOIN trik_estufa_species s ON s.id = p.species_id
     LEFT JOIN users u ON u.id = p.planted_by
     LEFT JOIN LATERAL (
       SELECT COUNT(*) AS n, MIN(watered_at) AS oldest
       FROM trik_estufa_waters
       WHERE plant_id = p.id AND user_id = $1
         AND watered_at > NOW() - make_interval(hours => s.water_window_hours)
     ) w ON $1::uuid IS NOT NULL
     WHERE p.harvested_at IS NULL
     ORDER BY ready DESC, p.planted_at ASC`,
    [userId]
  )
  return rows.map((r) => ({
    ...r,
    // quando a regra libera a próxima rega (a mais antiga sai da janela)
    next_water_at: r.my_oldest_in_window
      ? new Date(new Date(r.my_oldest_in_window).getTime() + r.water_window_hours * 3600_000).toISOString()
      : null,
  }))
}

export async function listInventory() {
  const { rows } = await db.query(
    `SELECT i.species_id, i.quantity, s.name, s.kind, s.icon
     FROM trik_estufa_inventory i
     JOIN trik_estufa_species s ON s.id = i.species_id
     WHERE i.quantity > 0
     ORDER BY s.kind, s.name`
  )
  return rows.map((r) => ({ ...r, withdrawable: WITHDRAWABLE_KINDS.includes(r.kind) }))
}

export async function listWithdrawals(limit = 100) {
  const { rows } = await db.query(
    `SELECT w.id, w.species_name, w.quantity, w.character_id, w.character_name,
            w.created_at, u.username AS withdrawn_by_username
     FROM trik_estufa_withdrawals w
     LEFT JOIN users u ON u.id = w.withdrawn_by
     ORDER BY w.created_at DESC
     LIMIT $1`,
    [limit]
  )
  return rows
}

/** Personagens do jogador (destino do saque) + o X dele. */
export async function playerContext(userId: string) {
  const { rows } = await db.query(
    `SELECT id, name FROM trik_characters WHERE player_id = $1 ORDER BY name`, [userId]
  )
  return { characters: rows, waters_per_window: rows.length }
}

// ── Ações do jogador ──────────────────────────────────────────────────────────

export async function plant(userId: string, speciesId: string) {
  if (await wateringAllowance(db, userId) < 1) {
    throw new EstufaError(403, 'Você precisa ter pelo menos um personagem para usar a estufa', 'NO_CHARACTER')
  }
  const { rows } = await db.query(
    `INSERT INTO trik_estufa_plants (species_id, planted_by)
     SELECT id, $2 FROM trik_estufa_species WHERE id = $1 AND active
     RETURNING id`,
    [speciesId, userId]
  )
  if (!rows[0]) throw new EstufaError(404, 'Espécie não encontrada ou desativada', 'NOT_FOUND')
  return rows[0]
}

export async function water(userId: string, plantId: string) {
  return tx(async (c) => {
    // trava a planta: duas regas simultâneas do mesmo jogador não furam o limite
    const { rows } = await c.query(
      `SELECT p.id, p.water_count, p.harvested_at, s.water_window_hours, s.required_waters
       FROM trik_estufa_plants p JOIN trik_estufa_species s ON s.id = p.species_id
       WHERE p.id = $1 FOR UPDATE OF p`,
      [plantId]
    )
    const p = rows[0]
    if (!p) throw new EstufaError(404, 'Planta não encontrada', 'NOT_FOUND')
    if (p.harvested_at) throw new EstufaError(409, 'Essa planta já foi colhida', 'HARVESTED')
    if (p.water_count >= p.required_waters) {
      throw new EstufaError(409, 'Essa planta já recebeu toda a água de que precisa', 'FULL')
    }

    const allowance = await wateringAllowance(c, userId)
    if (allowance < 1) {
      throw new EstufaError(403, 'Você precisa ter pelo menos um personagem para usar a estufa', 'NO_CHARACTER')
    }
    const { rows: used } = await c.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM trik_estufa_waters
       WHERE plant_id = $1 AND user_id = $2
         AND watered_at > NOW() - make_interval(hours => $3)`,
      [plantId, userId, p.water_window_hours]
    )
    if (used[0].n >= allowance) {
      throw new EstufaError(429,
        `Você já regou essa planta ${allowance}x nas últimas ${p.water_window_hours}h`, 'WINDOW_FULL')
    }

    await c.query(`INSERT INTO trik_estufa_waters (plant_id, user_id) VALUES ($1, $2)`, [plantId, userId])
    const { rows: upd } = await c.query(
      `UPDATE trik_estufa_plants SET water_count = water_count + 1 WHERE id = $1 RETURNING water_count`,
      [plantId]
    )
    return { water_count: upd[0].water_count as number }
  })
}

export async function harvest(userId: string, plantId: string) {
  return tx(async (c) => {
    const { rows } = await c.query(
      `SELECT p.id, p.harvested_at, s.id AS species_id, s.name, s.yield_quantity,
              (p.water_count >= s.required_waters
                AND p.planted_at + make_interval(hours => s.required_hours) <= NOW()) AS ready
       FROM trik_estufa_plants p JOIN trik_estufa_species s ON s.id = p.species_id
       WHERE p.id = $1 FOR UPDATE OF p`,
      [plantId]
    )
    const p = rows[0]
    if (!p) throw new EstufaError(404, 'Planta não encontrada', 'NOT_FOUND')
    if (p.harvested_at) throw new EstufaError(409, 'Essa planta já foi colhida', 'HARVESTED')
    if (!p.ready) throw new EstufaError(409, 'A planta ainda não está pronta', 'NOT_READY')
    if (await wateringAllowance(c, userId) < 1) {
      throw new EstufaError(403, 'Você precisa ter pelo menos um personagem para usar a estufa', 'NO_CHARACTER')
    }

    await c.query(
      `UPDATE trik_estufa_plants SET harvested_at = NOW(), harvested_by = $2 WHERE id = $1`,
      [plantId, userId]
    )
    await c.query(
      `INSERT INTO trik_estufa_inventory (species_id, quantity) VALUES ($1, $2)
       ON CONFLICT (species_id) DO UPDATE
         SET quantity = trik_estufa_inventory.quantity + EXCLUDED.quantity, updated_at = NOW()`,
      [p.species_id, p.yield_quantity]
    )
    return { species: p.name as string, quantity: p.yield_quantity as number }
  })
}

/**
 * Saque de erva/flor para um personagem. `anyCharacter` = admin pode mandar
 * para qualquer personagem; jogador só para os próprios.
 */
export async function withdraw(opts: {
  userId: string
  speciesId: string
  characterId: string
  quantity: number
  anyCharacter: boolean
}) {
  return tx(async (c) => {
    const { rows: ch } = await c.query(
      `SELECT id, name FROM trik_characters
       WHERE id = $1 AND ($2::boolean OR player_id = $3)`,
      [opts.characterId, opts.anyCharacter, opts.userId]
    )
    if (!ch[0]) throw new EstufaError(404, 'Personagem não encontrado', 'NOT_FOUND')

    const { rows } = await c.query(
      `SELECT i.quantity, s.name, s.kind
       FROM trik_estufa_inventory i JOIN trik_estufa_species s ON s.id = i.species_id
       WHERE i.species_id = $1 FOR UPDATE OF i`,
      [opts.speciesId]
    )
    const item = rows[0]
    if (!item || item.quantity < 1) throw new EstufaError(404, 'Esse item não está no inventário', 'NOT_FOUND')
    if (!WITHDRAWABLE_KINDS.includes(item.kind)) {
      throw new EstufaError(400, 'Só ervas e flores podem ser sacadas', 'NOT_WITHDRAWABLE')
    }
    if (opts.quantity > item.quantity) {
      throw new EstufaError(409, `Só há ${item.quantity} no inventário`, 'NOT_ENOUGH')
    }

    await c.query(
      `UPDATE trik_estufa_inventory SET quantity = quantity - $2, updated_at = NOW() WHERE species_id = $1`,
      [opts.speciesId, opts.quantity]
    )
    const { rows: log } = await c.query(
      `INSERT INTO trik_estufa_withdrawals
         (species_id, species_name, quantity, character_id, character_name, withdrawn_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, created_at`,
      [opts.speciesId, item.name, opts.quantity, ch[0].id, ch[0].name, opts.userId]
    )
    return { ...log[0], species_name: item.name, character_name: ch[0].name, quantity: opts.quantity }
  })
}

/** Admin: arranca uma planta (sem ir pro inventário). */
export async function removePlant(plantId: string) {
  const { rowCount } = await db.query(`DELETE FROM trik_estufa_plants WHERE id = $1`, [plantId])
  if (!rowCount) throw new EstufaError(404, 'Planta não encontrada', 'NOT_FOUND')
}
