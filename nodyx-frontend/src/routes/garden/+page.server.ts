import type { PageServerLoad, Actions } from './$types'
import { fail, redirect } from '@sveltejs/kit'
import { apiFetch } from '$lib/api'

// Estufa (minigame). Regras em nodyx-core/src/models/trikEstufa.ts.
export const load: PageServerLoad = async ({ fetch, cookies }) => {
	const token = cookies.get('token')
	if (!token) redirect(303, '/auth/login')

	const res = await apiFetch(fetch, '/trik/estufa', { headers: { Authorization: `Bearer ${token}` } })
	if (!res.ok) {
		return { species: [], plants: [], inventory: [], withdrawals: [], me: { characters: [], waters_per_window: 0 }, loadError: true }
	}
	return { ...(await res.json()), loadError: false }
}

async function post(fetch: typeof globalThis.fetch, token: string | undefined, path: string, body?: unknown) {
	const res = await apiFetch(fetch, path, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
		body: JSON.stringify(body ?? {}),
	})
	const json = await res.json().catch(() => ({}))
	return { res, json }
}

const str = (form: FormData, k: string) => String(form.get(k) ?? '')

export const actions: Actions = {
	plant: async ({ fetch, request, cookies }) => {
		const form = await request.formData()
		const { res, json } = await post(fetch, cookies.get('token'), '/trik/estufa/plants', { species_id: str(form, 'species_id') })
		if (!res.ok) return fail(res.status, { error: json.error ?? 'Erro ao plantar' })
		return { ok: 'Semente plantada 🌱' }
	},

	water: async ({ fetch, request, cookies }) => {
		const id = str(await request.formData(), 'id')
		const { res, json } = await post(fetch, cookies.get('token'), `/trik/estufa/plants/${encodeURIComponent(id)}/water`)
		if (!res.ok) return fail(res.status, { error: json.error ?? 'Erro ao regar' })
		return { ok: 'Regada 💧' }
	},

	harvest: async ({ fetch, request, cookies }) => {
		const id = str(await request.formData(), 'id')
		const { res, json } = await post(fetch, cookies.get('token'), `/trik/estufa/plants/${encodeURIComponent(id)}/harvest`)
		if (!res.ok) return fail(res.status, { error: json.error ?? 'Erro ao colher' })
		return { ok: `Colheita: ${json.quantity}× ${json.species} foi para o inventário da estufa` }
	},

	withdraw: async ({ fetch, request, cookies }) => {
		const form = await request.formData()
		const quantity = Number(str(form, 'quantity'))
		if (!Number.isInteger(quantity) || quantity < 1) return fail(400, { error: 'Quantidade inválida' })
		if (!str(form, 'character_id')) return fail(400, { error: 'Escolha o personagem' })
		const { res, json } = await post(fetch, cookies.get('token'), '/trik/estufa/withdrawals', {
			species_id: str(form, 'species_id'),
			character_id: str(form, 'character_id'),
			quantity,
		})
		if (!res.ok) return fail(res.status, { error: json.error ?? 'Erro ao sacar' })
		return { ok: `Saque registrado: ${json.quantity}× ${json.species_name} → ${json.character_name}` }
	},
}
