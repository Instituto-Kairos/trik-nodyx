/**
 * Emblemas — rotas admin (prefixo /api/v1/admin/emblemas, adminOnly).
 *
 * Emblema é um asset `badge` da biblioteca (community_assets). São recompensas
 * de evento, então um membro acumula vários: ficam em user_badges (trik_031).
 * Só o admin dá ou tira — o membro não equipa sozinho. A coluna antiga
 * user_profiles.badge_asset_id não é mais escrita.
 */

import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { db } from '../config/database'
import { adminOnly, getInstanceCommunityId } from '../middleware/adminOnly'
import { validate } from '../middleware/validate'

const UserIdParams = z.object({
  userId: z.string().uuid(),
})

const UserBadgeParams = z.object({
  userId:  z.string().uuid(),
  assetId: z.string().uuid(),
})

const GiveBody = z.object({
  badge_asset_id: z.string().uuid(),
})

async function isMember(userId: string) {
  const communityId = await getInstanceCommunityId()
  const member = await db.query(
    `SELECT 1 FROM community_members WHERE community_id = $1 AND user_id = $2`,
    [communityId, userId],
  )
  return !!member.rows[0]
}

export default async function emblemasRoutes(app: FastifyInstance) {
  app.addHook('preHandler', adminOnly)

  // Emblemas disponíveis + membros da comunidade com os emblemas de cada um.
  app.get('/', async (_request, reply) => {
    const communityId = await getInstanceCommunityId()
    if (!communityId) return reply.send({ badges: [], members: [] })

    const [badges, members] = await Promise.all([
      db.query(
        `SELECT id, name, file_path, thumbnail_path
           FROM community_assets
          WHERE asset_type = 'badge' AND is_banned = false
          ORDER BY name ASC`,
      ),
      db.query(
        `SELECT u.id AS user_id, u.username, p.display_name, u.avatar,
                COALESCE((SELECT array_agg(ub.asset_id ORDER BY ub.granted_at)
                            FROM user_badges ub WHERE ub.user_id = u.id), '{}') AS badge_ids
           FROM community_members cm
           JOIN users u ON u.id = cm.user_id
           LEFT JOIN user_profiles p ON p.user_id = u.id
          WHERE cm.community_id = $1 AND u.is_system = false
          ORDER BY lower(u.username) ASC`,
        [communityId],
      ),
    ])

    return reply.send({ badges: badges.rows, members: members.rows })
  })

  // Dá um emblema (idempotente: dar de novo o mesmo não duplica).
  app.post('/:userId', {
    preHandler: validate({ params: UserIdParams, body: GiveBody }),
  }, async (request, reply) => {
    const { userId } = request.params as z.infer<typeof UserIdParams>
    const { badge_asset_id } = request.body as z.infer<typeof GiveBody>

    if (!(await isMember(userId))) {
      return reply.code(404).send({ error: 'Membro não encontrado', code: 'NOT_FOUND' })
    }

    const asset = await db.query(
      `SELECT 1 FROM community_assets
        WHERE id = $1 AND asset_type = 'badge' AND is_banned = false`,
      [badge_asset_id],
    )
    if (!asset.rows[0]) {
      return reply.code(400).send({ error: 'Emblema inválido', code: 'INVALID_BADGE' })
    }

    const grantedBy = (request as any).user?.userId ?? null
    await db.query(
      `INSERT INTO user_badges (user_id, asset_id, granted_by) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, asset_id) DO NOTHING`,
      [userId, badge_asset_id, grantedBy],
    )

    return reply.send({ ok: true })
  })

  // Tira um emblema.
  app.delete('/:userId/:assetId', {
    preHandler: validate({ params: UserBadgeParams }),
  }, async (request, reply) => {
    const { userId, assetId } = request.params as z.infer<typeof UserBadgeParams>
    await db.query(
      `DELETE FROM user_badges WHERE user_id = $1 AND asset_id = $2`,
      [userId, assetId],
    )
    return reply.send({ ok: true })
  })
}
