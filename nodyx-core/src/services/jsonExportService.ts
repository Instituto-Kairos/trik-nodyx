/**
 * Export JSON legível (fórum + Trik), empacotado num .zip.
 *
 * Diferente do backup .tar.gz (backupService.ts): não serve para restaurar,
 * é só para ler. Gerado na hora e devolvido direto, sem gravar no disco.
 *
 *   forum-<forum>.json      todas as mensagens, na ordem em que foram
 *                           mandadas, na última versão, com o XP da cena
 *   trik-<personagem>.json  jogador + personagem + tudo ligado a ele
 *
 * As tabelas do personagem são descobertas pelo catálogo do Postgres (toda
 * tabela com FK `character_id → trik_characters`), então uma tabela nova
 * entra no export sem mexer aqui. FKs para catálogos que têm coluna `name`
 * (armas, conhecimentos, bônus…) viram o nome, não o UUID.
 */

import AdmZip from 'adm-zip'
import { db } from '../config/database'
import { DAILY_MASTERY_CAP_UNITS } from './trik/xp/calc'

type Row = Record<string, unknown>

// Tabelas que já entram em xp_history, ou que não são "dados do personagem".
const SKIP_CHARACTER_TABLES = new Set(['trik_scene_awards', 'trik_xp_grants', 'trik_narrator_distributions'])

const quoteIdent = (s: string) => '"' + s.replace(/"/g, '""') + '"'

export function slugifyFilePart(s: string): string {
  const slug = s
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return slug || 'sem-nome'
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))

// ─── Fórum ───────────────────────────────────────────────────────────────────

async function buildForumExport(forumName: string, exportedAt: string) {
  const { rows: cats } = await db.query(`
    SELECT c.id, c.name, c.description, pc.name AS parent
      FROM categories c
      LEFT JOIN categories pc ON pc.id = c.parent_id
     ORDER BY c.position, c.created_at`)

  const { rows: threads } = await db.query(`
    SELECT t.id, t.category_id, t.title, u.username AS author, t.created_at,
           t.is_pinned, t.is_locked, (tt.thread_id IS NOT NULL) AS trik_scene
      FROM threads t
      LEFT JOIN users u        ON u.id = t.author_id
      LEFT JOIN trik_threads tt ON tt.thread_id = t.id
     ORDER BY t.created_at`)

  const { rows: posts } = await db.query(`
    SELECT p.thread_id, u.username AS author, p.created_at, p.updated_at,
           p.is_edited, p.content,
           sa.xp_awarded, sa.game_date, sa.mastery_kind, sa.mastery_awarded,
           sa.mastery_raw, sa.bonus_detail, ch.name AS character,
           COALESCE(w.name, k.name) AS training_target,
           au.xp_awarded AS au_xp, auc.name AS au_character
      FROM posts p
      LEFT JOIN users u               ON u.id = p.author_id
      LEFT JOIN trik_scene_awards sa  ON sa.post_id = p.id
      LEFT JOIN trik_characters ch    ON ch.id = sa.character_id
      LEFT JOIN trik_weapons w        ON w.id = sa.weapon_id
      LEFT JOIN trik_knowledges k     ON k.id = sa.knowledge_id
      LEFT JOIN trik_au_scene_awards au ON au.post_id = p.id
      LEFT JOIN trik_au_characters auc  ON auc.id = au.character_id
     ORDER BY p.created_at, p.id`)

  const postsByThread = new Map<string, Row[]>()
  let xpTotal = 0
  for (const p of posts) {
    const list = postsByThread.get(p.thread_id) ?? []
    let scene: Row | null = null
    if (p.xp_awarded !== null) {
      xpTotal += p.xp_awarded
      const isTraining = !!p.mastery_kind
      scene = {
        type:       isTraining ? 'treino' : 'normal',
        character:  p.character,
        game_date:  p.game_date,
        chars:      (p.content ?? '').length,
        xp_awarded: p.xp_awarded,
        training: isTraining ? {
          kind:            p.mastery_kind,
          target:          p.training_target,
          points_awarded:  num(p.mastery_awarded),
          points_raw:      num(p.mastery_raw),
          daily_cap:       DAILY_MASTERY_CAP_UNITS,
          bonus_detail:    p.bonus_detail ?? null,
        } : null,
      }
    } else if (p.au_xp !== null) {
      xpTotal += p.au_xp
      scene = {
        type: 'au', character: p.au_character,
        chars: (p.content ?? '').length, xp_awarded: p.au_xp, training: null,
      }
    }
    list.push({
      n:          list.length + 1,
      author:     p.author,
      created_at: p.created_at,
      edited:     p.is_edited,
      updated_at: p.is_edited ? p.updated_at : null,
      content:    p.content,
      scene,
    })
    postsByThread.set(p.thread_id, list)
  }

  const threadsByCat = new Map<string, Row[]>()
  for (const t of threads) {
    const list = threadsByCat.get(t.category_id) ?? []
    list.push({
      title: t.title, author: t.author, created_at: t.created_at,
      is_pinned: t.is_pinned, is_locked: t.is_locked, trik_scene: t.trik_scene,
      posts: postsByThread.get(t.id) ?? [],
    })
    threadsByCat.set(t.category_id, list)
  }

  return {
    format: 'nodyx-forum-export', version: 1,
    forum: forumName, exported_at: exportedAt,
    totals: { categories: cats.length, threads: threads.length, posts: posts.length, xp_awarded: xpTotal },
    categories: cats.map(c => ({
      name: c.name, description: c.description, parent: c.parent,
      threads: threadsByCat.get(c.id) ?? [],
    })),
  }
}

// ─── Trik ────────────────────────────────────────────────────────────────────

interface FkInfo { table: string; column: string; refTable: string; refHasName: boolean }

async function loadForeignKeys(): Promise<FkInfo[]> {
  const { rows } = await db.query(`
    SELECT kcu.table_name AS table, kcu.column_name AS column, ccu.table_name AS ref_table,
           EXISTS (SELECT 1 FROM information_schema.columns ic
                    WHERE ic.table_schema = 'public' AND ic.table_name = ccu.table_name
                      AND ic.column_name = 'name') AS ref_has_name
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
      JOIN information_schema.constraint_column_usage ccu
        ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
     WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'`)
  return rows.map(r => ({ table: r.table, column: r.column, refTable: r.ref_table, refHasName: r.ref_has_name }))
}

/** "trik_character_weapon_progress" → "weapon_progress" */
function sectionName(table: string): string {
  return table.replace(/^trik_character_/, '').replace(/^trik_/, '')
}

/** SELECT da tabela trocando cada FK para catálogo com `name` pelo nome. */
function buildChildQuery(table: string, fks: FkInfo[]): { sql: string; drop: string[] } {
  const selects = ['t.*']
  const joins: string[] = []
  const drop = ['id', 'character_id']
  fks.filter(f => f.table === table && f.column !== 'character_id').forEach((f, i) => {
    drop.push(f.column)
    if (!f.refHasName) return
    const alias = `r${i}`
    const label = f.column.replace(/_id$/, '')
    selects.push(`${alias}.name AS ${quoteIdent(label)}`)
    joins.push(`LEFT JOIN ${quoteIdent(f.refTable)} ${alias} ON ${alias}.id = t.${quoteIdent(f.column)}`)
  })
  const sql = `SELECT ${selects.join(', ')} FROM ${quoteIdent(table)} t ${joins.join(' ')} WHERE t.character_id = $1`
  return { sql, drop }
}

function stripKeys(row: Row, drop: string[]): Row {
  const out: Row = {}
  for (const [k, v] of Object.entries(row)) if (!drop.includes(k)) out[k] = v
  return out
}

async function buildTrikExports(exportedAt: string): Promise<{ name: string; data: unknown }[]> {
  const fks = await loadForeignKeys()
  const childTables = [...new Set(
    fks.filter(f => f.refTable === 'trik_characters' && f.column === 'character_id' && !SKIP_CHARACTER_TABLES.has(f.table))
       .map(f => f.table),
  )].sort()
  const childQueries = childTables.map(t => ({ table: t, ...buildChildQuery(t, fks) }))

  const { rows: pkRows } = await db.query(`
    SELECT tc.table_name
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
     WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = 'public'
     GROUP BY tc.table_name
    HAVING array_agg(kcu.column_name::text) = ARRAY['character_id']`)
  const oneToOne = new Set<string>(pkRows.map(r => r.table_name))

  const { rows: chars } = await db.query(`
    SELECT c.*, u.username,
           p.name AS p_name, p.pronouns AS p_pronouns, p.birth_date AS p_birth_date,
           p.permit_type AS p_permit_type, p.permit_multiparo AS p_permit_multiparo,
           p.created_at AS p_created_at, p.updated_at AS p_updated_at
      FROM trik_characters c
      JOIN trik_players p ON p.id = c.player_id
      LEFT JOIN users u   ON u.id = p.id
     ORDER BY c.created_at`)

  const out: { name: string; data: unknown }[] = []
  for (const c of chars) {
    const sections: Row = {}
    for (const q of childQueries) {
      const { rows } = await db.query(q.sql, [c.id])
      const clean = rows.map(r => stripKeys(r, q.drop))
      // Tabelas 1:1 (character_id é a PK) viram objeto, as outras lista.
      sections[sectionName(q.table)] = oneToOne.has(q.table) ? (clean[0] ?? null) : clean
    }

    const { rows: scenes } = await db.query(`
      SELECT t.title AS thread, p.created_at AS post_at, sa.xp_awarded AS xp,
             sa.game_date, sa.mastery_kind, sa.mastery_awarded
        FROM trik_scene_awards sa
        JOIN posts p   ON p.id = sa.post_id
        JOIN threads t ON t.id = p.thread_id
       WHERE sa.character_id = $1
       ORDER BY p.created_at`, [c.id])
    const { rows: grants } = await db.query(`
      SELECT g.*, u.username AS granted_by_username
        FROM trik_xp_grants g
        LEFT JOIN users u ON u.id = g.granted_by
       WHERE g.character_id = $1
       ORDER BY g.created_at`, [c.id])

    const character = stripKeys(c, ['id', 'player_id', 'username'].concat(Object.keys(c).filter(k => k.startsWith('p_'))))

    out.push({
      name: c.name,
      data: {
        format: 'nodyx-trik-export', version: 1, exported_at: exportedAt,
        player: {
          name: c.p_name, username: c.username, pronouns: c.p_pronouns, birth_date: c.p_birth_date,
          created_at: c.p_created_at, updated_at: c.p_updated_at,
          permits: { type: c.p_permit_type, multiparo: c.p_permit_multiparo },
        },
        character: {
          ...character,
          ...sections,
          xp_history: {
            total_from_scenes: scenes.reduce((s, r) => s + Number(r.xp), 0),
            total_from_grants: grants.reduce((s, r) => s + Number(r.xp), 0),
            scenes: scenes.map(s => ({
              thread: s.thread, post_at: s.post_at, xp: s.xp, game_date: s.game_date,
              training: s.mastery_kind ? { kind: s.mastery_kind, points: num(s.mastery_awarded) } : null,
            })),
            grants: grants.map(g => ({ xp: g.xp, reason: g.reason, granted_by: g.granted_by_username, created_at: g.created_at })),
          },
        },
      },
    })
  }
  return out
}

// ─── Zip ─────────────────────────────────────────────────────────────────────

export async function buildJsonExportZip(): Promise<{ buffer: Buffer; filename: string }> {
  const exportedAt = new Date().toISOString()
  const { rows } = await db.query('SELECT name FROM communities ORDER BY created_at ASC LIMIT 1')
  const forumName: string = rows[0]?.name || 'forum'

  const zip = new AdmZip()
  const forum = await buildForumExport(forumName, exportedAt)
  zip.addFile(`forum-${slugifyFilePart(forumName)}.json`, Buffer.from(JSON.stringify(forum, null, 2), 'utf8'))

  const used = new Set<string>()
  for (const t of await buildTrikExports(exportedAt)) {
    const base = `trik-${slugifyFilePart(t.name)}`
    let name = base, i = 2
    while (used.has(name)) name = `${base}-${i++}`
    used.add(name)
    zip.addFile(`${name}.json`, Buffer.from(JSON.stringify(t.data, null, 2), 'utf8'))
  }

  const stamp = exportedAt.slice(0, 19).replace(/[:T]/g, '-')
  return { buffer: zip.toBuffer(), filename: `export-${slugifyFilePart(forumName)}-${stamp}.zip` }
}
