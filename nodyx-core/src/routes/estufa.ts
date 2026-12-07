/**
 * Estufa (minigame) — substitui o antigo Jardim (routes/garden.ts).
 * Regras em models/trikEstufa.ts.
 *
 *  - estufaPlayerPlugin : /api/v1/trik/estufa       (requireAuth)
 *  - estufaAdminPlugin  : /api/v1/admin/trik/estufa (adminOnly)
 */

import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { requireAuth } from '../middleware/auth'
import { adminOnly } from '../middleware/adminOnly'
import { rateLimit } from '../middleware/rateLimit'
import { validate } from '../middleware/validate'
import * as Estufa from '../models/trikEstufa'

const IdParams = z.object({ id: z.string().uuid() })

const SpeciesBody = z.object({
  name:               z.string().trim().min(1).max(100),
  kind:               z.enum(['erva', 'flor', 'outro']),
  icon:               z.string().trim().min(1).max(16).default('🌱'),
  description:        z.string().trim().max(500).optional().nullable(),
  water_window_hours: z.coerce.number().int().min(1).max(24 * 365),
  required_waters:    z.coerce.number().int().min(0).max(100000),
  required_hours:     z.coerce.number().int().min(0).max(24 * 365),
  yield_quantity:     z.coerce.number().int().min(1).max(10000).default(1),
  active:             z.boolean().default(true),
})

const PlantBody = z.object({ species_id: z.string().uuid() })

const WithdrawBody = z.object({
  species_id:   z.string().uuid(),
  character_id: z.string().uuid(),
  quantity:     z.coerce.number().int().min(1).max(10000),
})

async function run(reply: FastifyReply, fn: () => Promise<unknown>, okCode = 200) {
  try {
    const out = await fn()
    return reply.code(okCode).send(out ?? { ok: true })
  } catch (err) {
    if (err instanceof Estufa.EstufaError) {
      return reply.code(err.status).send({ error: err.message, code: err.code })
    }
    throw err
  }
}

export async function estufaPlayerPlugin(app: FastifyInstance) {
  app.addHook('preHandler', requireAuth)

  // Tudo que a tela da estufa precisa num pedido só.
  app.get('/', async (req, reply) => {
    const userId = req.user!.userId
    const [species, plants, inventory, withdrawals, me] = await Promise.all([
      Estufa.listSpecies(false),
      Estufa.listPlants(userId),
      Estufa.listInventory(),
      Estufa.listWithdrawals(50),
      Estufa.playerContext(userId),
    ])
    return reply.send({ species, plants, inventory, withdrawals, me })
  })

  app.post('/plants', {
    preHandler: [rateLimit, validate({ body: PlantBody })],
  }, async (req, reply) => {
    const { species_id } = req.body as z.infer<typeof PlantBody>
    return run(reply, () => Estufa.plant(req.user!.userId, species_id), 201)
  })

  app.post('/plants/:id/water', {
    preHandler: [rateLimit, validate({ params: IdParams })],
  }, async (req, reply) => {
    const { id } = req.params as z.infer<typeof IdParams>
    return run(reply, () => Estufa.water(req.user!.userId, id))
  })

  app.post('/plants/:id/harvest', {
    preHandler: [rateLimit, validate({ params: IdParams })],
  }, async (req, reply) => {
    const { id } = req.params as z.infer<typeof IdParams>
    return run(reply, () => Estufa.harvest(req.user!.userId, id))
  })

  // Jogador saca só para os próprios personagens.
  app.post('/withdrawals', {
    preHandler: [rateLimit, validate({ body: WithdrawBody })],
  }, async (req, reply) => {
    const b = req.body as z.infer<typeof WithdrawBody>
    return run(reply, () => Estufa.withdraw({
      userId: req.user!.userId, speciesId: b.species_id, characterId: b.character_id,
      quantity: b.quantity, anyCharacter: false,
    }), 201)
  })
}

export async function estufaAdminPlugin(app: FastifyInstance) {
  app.addHook('preHandler', adminOnly)

  app.get('/', async (_req, reply) => {
    const [species, plants, inventory, withdrawals] = await Promise.all([
      Estufa.listSpecies(true),
      Estufa.listPlants(null),
      Estufa.listInventory(),
      Estufa.listWithdrawals(500),
    ])
    return reply.send({ species, plants, inventory, withdrawals })
  })

  app.post('/species', {
    preHandler: validate({ body: SpeciesBody }),
  }, async (req, reply) => {
    return run(reply, async () => ({ species: await Estufa.createSpecies(req.body as Estufa.SpeciesInput) }), 201)
  })

  app.put('/species/:id', {
    preHandler: validate({ params: IdParams, body: SpeciesBody }),
  }, async (req, reply) => {
    const { id } = req.params as z.infer<typeof IdParams>
    return run(reply, async () => ({ species: await Estufa.updateSpecies(id, req.body as Estufa.SpeciesInput) }))
  })

  app.delete('/species/:id', {
    preHandler: validate({ params: IdParams }),
  }, async (req, reply) => {
    const { id } = req.params as z.infer<typeof IdParams>
    return run(reply, () => Estufa.deleteSpecies(id))
  })

  app.delete('/plants/:id', {
    preHandler: validate({ params: IdParams }),
  }, async (req, reply) => {
    const { id } = req.params as z.infer<typeof IdParams>
    return run(reply, () => Estufa.removePlant(id))
  })
}
