import { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { validate } from '../middleware/validate'
import { rateLimit } from '../middleware/rateLimit'
import { requireAuth, optionalAuth } from '../middleware/auth'
import { adminOnly } from '../middleware/adminOnly'
import * as CommunityModel from '../models/community'
import * as GradeModel from '../models/grade'
import { publishGrades, publishGradeHolders } from '../services/presenceGrades'
import { db } from '../config/database'
import { teamCharterBlocks, TEAM_UNSIGNED } from '../services/charter'
import {
  GRADE_PERMISSIONS, getAccess, invalidatePermissions, rankOf,
  type Permission, type MemberAccess,
} from '../services/permissions'

const GradePermissionsBody = z.object(
  Object.fromEntries(GRADE_PERMISSIONS.map(p => [p, z.boolean().optional()])) as Record<Permission, z.ZodOptional<z.ZodBoolean>>
)

const GradeBody = z.object({
  name:        z.string().min(1).max(100),
  color:       z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  position:    z.number().int().optional(),
  permissions: GradePermissionsBody.optional(),
  hoist:       z.boolean().optional(), // separado no painel de membros
  is_secret:   z.boolean().optional(), // secreto: nunca aparece ao público
  mentionable: z.boolean().optional(),
})

// Permissions qu'un grade accorde (clés à true reconnues)
const ROLE_ADMIN_RANK = rankOf('admin')

function grantedBy(perms: Record<string, unknown> | null | undefined): Permission[] {
  return GRADE_PERMISSIONS.filter(p => perms?.[p] === true)
}

// Anti-escalade : on ne crée, ne modifie, ne supprime, n'attribue ni ne retire
// un grade qui accorde une permission que l'on n'a pas soi-même.
function exceeds(actor: MemberAccess, perms: Record<string, unknown> | null | undefined): Permission[] {
  return grantedBy(perms).filter(p => !actor.permissions.includes(p))
}

const PatchGradeBody = GradeBody.partial()

// `grade_ids` : o conjunto completo de cargos do membro (vazio = nenhum).
// `grade_id`  : forma antiga, um cargo só (ou null) : equivale a grade_ids [id] / [].
const AssignGradeBody = z.object({
  grade_id:  z.string().uuid().nullable().optional(),
  grade_ids: z.array(z.string().uuid()).max(50).optional(),
}).refine(b => b.grade_id !== undefined || b.grade_ids !== undefined, { message: 'grade_id or grade_ids is required' })

const CreateBody = z.object({
  name:        z.string().min(2).max(100),
  slug:        z.string().min(2).max(100).regex(/^[a-z0-9-]+$/, 'Slug must be lowercase letters, numbers and hyphens only'),
  description: z.string().max(1000).optional(),
  is_public:   z.boolean().optional(),
})

export default async function communityRoutes(app: FastifyInstance) {
  // GET /api/v1/communities
  app.get('/', {
    preHandler: [rateLimit],
  }, async (request, reply) => {
    const communities = await CommunityModel.list({ public_only: true })
    return reply.send({ communities })
  })

  // POST /api/v1/communities
  // Réservé à l'admin de l'instance : Nodyx est "une instance = une
  // communauté, sans exception" (CLAUDE.md), et TOUT le reste du code
  // résout "la" communauté comme la plus ancienne (cf getInstanceCommunityId).
  // Ouvert à tout utilisateur authentifié jusqu'ici, ça ne servait aucun usage
  // légitime (la vraie création d'instance passe par scripts/seed.ts) et
  // permettait de se fabriquer un rôle 'owner' exploitable ailleurs (fils mis
  // en avant, wiki, trouvé en audit le 16/09).
  app.post('/', {
    preHandler: [rateLimit, adminOnly, validate({ body: CreateBody })],
  }, async (request, reply) => {
    const data = request.body as z.infer<typeof CreateBody>

    const existing = await CommunityModel.findBySlug(data.slug)
    if (existing) {
      return reply.code(409).send({ error: 'Slug already taken', code: 'SLUG_TAKEN' })
    }

    const community = await CommunityModel.create({ ...data, owner_id: request.user!.userId })
    await CommunityModel.addMember(community.id, request.user!.userId, 'owner')

    return reply.code(201).send({ community })
  })

  // GET /api/v1/communities/:slug
  app.get('/:slug', {
    preHandler: [rateLimit],
  }, async (request, reply) => {
    const { slug } = request.params as { slug: string }

    const community = await CommunityModel.findBySlug(slug)
    if (!community) {
      return reply.code(404).send({ error: 'Community not found', code: 'NOT_FOUND' })
    }

    return reply.send({ community })
  })

  // POST /api/v1/communities/:slug/members  — join
  app.post('/:slug/members', {
    preHandler: [rateLimit, requireAuth],
  }, async (request, reply) => {
    const { slug } = request.params as { slug: string }

    const community = await CommunityModel.findBySlug(slug)
    if (!community) {
      return reply.code(404).send({ error: 'Community not found', code: 'NOT_FOUND' })
    }
    if (!community.is_public) {
      return reply.code(403).send({ error: 'This community is private', code: 'FORBIDDEN' })
    }

    const existing = await CommunityModel.getMember(community.id, request.user!.userId)
    if (existing) {
      return reply.code(409).send({ error: 'Already a member', code: 'ALREADY_MEMBER' })
    }

    const { rows: banRows } = await db.query(
      `SELECT 1 FROM community_bans WHERE community_id = $1 AND user_id = $2 LIMIT 1`,
      [community.id, request.user!.userId]
    )
    if (banRows.length > 0) {
      return reply.code(403).send({ error: 'You are banned from this community', code: 'BANNED' })
    }

    await CommunityModel.addMember(community.id, request.user!.userId, 'member')
    return reply.code(201).send({ ok: true })
  })

  // DELETE /api/v1/communities/:slug/members  — leave
  app.delete('/:slug/members', {
    preHandler: [rateLimit, requireAuth],
  }, async (request, reply) => {
    const { slug } = request.params as { slug: string }

    const community = await CommunityModel.findBySlug(slug)
    if (!community) {
      return reply.code(404).send({ error: 'Community not found', code: 'NOT_FOUND' })
    }

    const member = await CommunityModel.getMember(community.id, request.user!.userId)
    if (!member) {
      return reply.code(404).send({ error: 'Not a member', code: 'NOT_FOUND' })
    }
    if (member.role === 'owner') {
      return reply.code(403).send({ error: 'Owner cannot leave their community', code: 'FORBIDDEN' })
    }

    await CommunityModel.removeMember(community.id, request.user!.userId)
    // Ses droits partent avec lui tout de suite (cache de 60 s sinon : un auteur parti gérait encore ses événements)
    await invalidatePermissions(community.id)
    return reply.code(204).send()
  })

  // GET /api/v1/communities/:slug/members
  app.get('/:slug/members', {
    preHandler: [rateLimit],
  }, async (request, reply) => {
    const { slug } = request.params as { slug: string }

    const community = await CommunityModel.findBySlug(slug)
    if (!community) {
      return reply.code(404).send({ error: 'Community not found', code: 'NOT_FOUND' })
    }

    const members = await CommunityModel.getMembers(community.id)
    return reply.send({ members })
  })

  // ── Grade routes ──────────────────────────────────────────

  // GET /api/v1/communities/:slug/grades
  app.get('/:slug/grades', {
    preHandler: [rateLimit, optionalAuth],
  }, async (request, reply) => {
    const { slug } = request.params as { slug: string }

    const community = await CommunityModel.findBySlug(slug)
    if (!community) {
      return reply.code(404).send({ error: 'Community not found', code: 'NOT_FOUND' })
    }

    const all = await GradeModel.listByCommunity(community.id)
    // Cargos secretos : só quem gerencia cargos os vê (nem o nome vaza pro público)
    const canSeeSecret = request.user
      ? (await getAccess(community.id, request.user.userId)).permissions.includes('manage_grades')
      : false
    const grades = canSeeSecret ? all : all.filter(g => !g.is_secret)
    return reply.send({ grades })
  })

  // POST /api/v1/communities/:slug/grades
  app.post('/:slug/grades', {
    preHandler: [rateLimit, requireAuth, validate({ body: GradeBody })],
  }, async (request, reply) => {
    const { slug } = request.params as { slug: string }
    const data = request.body as z.infer<typeof GradeBody>

    const community = await CommunityModel.findBySlug(slug)
    if (!community) {
      return reply.code(404).send({ error: 'Community not found', code: 'NOT_FOUND' })
    }

    const actor = await getAccess(community.id, request.user!.userId)
    if (!actor.permissions.includes('manage_grades')) {
      return reply.code(403).send({ error: 'Missing permission: manage_grades', code: 'FORBIDDEN' })
    }
    if (await teamCharterBlocks(request.user!.userId)) return reply.code(403).send(TEAM_UNSIGNED)
    if (exceeds(actor, data.permissions).length > 0) {
      return reply.code(403).send({ error: 'Cannot grant a permission you do not have', code: 'GRADE_ESCALATION' })
    }

    const grade = await GradeModel.create({ community_id: community.id, ...data })
    return reply.code(201).send({ grade })
  })

  // PATCH /api/v1/communities/:slug/grades/:id
  app.patch('/:slug/grades/:id', {
    preHandler: [rateLimit, requireAuth, validate({ body: PatchGradeBody })],
  }, async (request, reply) => {
    const { slug, id } = request.params as { slug: string; id: string }
    const data = request.body as z.infer<typeof PatchGradeBody>

    const community = await CommunityModel.findBySlug(slug)
    if (!community) {
      return reply.code(404).send({ error: 'Community not found', code: 'NOT_FOUND' })
    }

    const actor = await getAccess(community.id, request.user!.userId)
    if (!actor.permissions.includes('manage_grades')) {
      return reply.code(403).send({ error: 'Missing permission: manage_grades', code: 'FORBIDDEN' })
    }
    if (await teamCharterBlocks(request.user!.userId)) return reply.code(403).send(TEAM_UNSIGNED)
    const current = await GradeModel.findById(id)
    if (!current || current.community_id !== community.id) {
      return reply.code(404).send({ error: 'Grade not found', code: 'NOT_FOUND' })
    }
    // Ni toucher à un grade plus puissant que soi, ni en fabriquer un
    if (exceeds(actor, current.permissions).length > 0 || exceeds(actor, data.permissions).length > 0) {
      return reply.code(403).send({ error: 'Cannot grant a permission you do not have', code: 'GRADE_ESCALATION' })
    }

    const grade = await GradeModel.update(id, community.id, data)
    if (!grade) {
      return reply.code(404).send({ error: 'Grade not found', code: 'NOT_FOUND' })
    }
    if (data.permissions !== undefined) await invalidatePermissions(community.id)
    void publishGradeHolders(community.id, id) // nome, cor, separado ou secreto mudou: o painel relê

    return reply.send({ grade })
  })

  // DELETE /api/v1/communities/:slug/grades/:id
  app.delete('/:slug/grades/:id', {
    preHandler: [rateLimit, requireAuth],
  }, async (request, reply) => {
    const { slug, id } = request.params as { slug: string; id: string }

    const community = await CommunityModel.findBySlug(slug)
    if (!community) {
      return reply.code(404).send({ error: 'Community not found', code: 'NOT_FOUND' })
    }

    const actor = await getAccess(community.id, request.user!.userId)
    if (!actor.permissions.includes('manage_grades')) {
      return reply.code(403).send({ error: 'Missing permission: manage_grades', code: 'FORBIDDEN' })
    }
    if (await teamCharterBlocks(request.user!.userId)) return reply.code(403).send(TEAM_UNSIGNED)
    const current = await GradeModel.findById(id)
    if (!current || current.community_id !== community.id) {
      return reply.code(404).send({ error: 'Grade not found', code: 'NOT_FOUND' })
    }
    if (exceeds(actor, current.permissions).length > 0) {
      return reply.code(403).send({ error: 'Cannot remove a grade more powerful than yours', code: 'GRADE_ESCALATION' })
    }

    const deleted = await GradeModel.remove(id, community.id)
    if (!deleted) {
      return reply.code(404).send({ error: 'Grade not found', code: 'NOT_FOUND' })
    }
    await invalidatePermissions(community.id)

    return reply.code(204).send()
  })

  // PATCH /api/v1/communities/:slug/members/:userId/grade
  app.patch('/:slug/members/:userId/grade', {
    preHandler: [rateLimit, requireAuth, validate({ body: AssignGradeBody })],
  }, async (request, reply) => {
    const { slug, userId } = request.params as { slug: string; userId: string }
    const body = request.body as z.infer<typeof AssignGradeBody>
    const nextIds = [...new Set(body.grade_ids ?? (body.grade_id ? [body.grade_id] : []))]

    const community = await CommunityModel.findBySlug(slug)
    if (!community) {
      return reply.code(404).send({ error: 'Community not found', code: 'NOT_FOUND' })
    }

    const actor = await getAccess(community.id, request.user!.userId)
    if (!actor.permissions.includes('manage_grades')) {
      return reply.code(403).send({ error: 'Missing permission: manage_grades', code: 'FORBIDDEN' })
    }
    if (await teamCharterBlocks(request.user!.userId)) return reply.code(403).send(TEAM_UNSIGNED)

    // La cible : son rang
    const { rows: targetRows } = await db.query<{ role: string }>(
      `SELECT cm.role FROM community_members cm WHERE cm.community_id = $1 AND cm.user_id = $2`,
      [community.id, userId]
    )
    if (!targetRows[0]) {
      return reply.code(404).send({ error: 'Member not found', code: 'NOT_FOUND' })
    }
    // Un modérateur ne touche pas au grade d'un admin ; entre admins (titres
    // honorifiques), c'est permis. On peut toujours se l'attribuer à soi.
    const self = userId === request.user!.userId
    if (!self && actor.rank < ROLE_ADMIN_RANK && rankOf(targetRows[0].role) >= actor.rank) {
      return reply.code(403).send({ error: 'Cannot change the grade of a member of equal or higher rank', code: 'RANK_TOO_LOW' })
    }
    // Ni retirer un grade plus puissant que soi, ni en donner un. Seuls comptent
    // les grades qui changent : ceux que la cible garde ne sont pas touchés.
    const currentGrades = await GradeModel.listForMember(community.id, userId)
    const nextGrades    = await GradeModel.findManyInCommunity(community.id, nextIds)
    if (nextGrades.length !== nextIds.length) {
      return reply.code(404).send({ error: 'Grade not found', code: 'NOT_FOUND' })
    }
    const keep    = new Set(nextIds)
    const had     = new Set(currentGrades.map(g => g.id))
    const removed = currentGrades.filter(g => !keep.has(g.id))
    const added   = nextGrades.filter(g => !had.has(g.id))
    if ([...removed, ...added].some(g => exceeds(actor, g.permissions).length > 0)) {
      return reply.code(403).send({ error: 'Cannot grant or remove a permission you do not have', code: 'GRADE_ESCALATION' })
    }

    const result = await GradeModel.setMemberGrades(community.id, userId, nextIds)
    if (!result.found) {
      return reply.code(404).send({ error: 'Member not found', code: 'NOT_FOUND' })
    }
    if (!result.gradeValid) {
      return reply.code(404).send({ error: 'Grade not found', code: 'NOT_FOUND' })
    }
    await invalidatePermissions(community.id)
    void publishGrades(community.id, userId) // o painel de membros reflete na hora

    return reply.send({ ok: true })
  })
}
