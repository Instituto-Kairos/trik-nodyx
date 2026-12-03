import type { PageServerLoad, Actions } from './$types';
import { apiFetch } from '$lib/api';
import { error, fail } from '@sveltejs/kit';
import { loadEffectTargets } from '$lib/server/trikEffects';

const TRAIT_KINDS = ['disorder', 'disturbance', 'unique_ability', 'peculiarity'] as const;

// Ficha completa de um personagem: tudo que não cabe no resumo da aba
// Registros (que mostra só o que veio do /registro).
export const load: PageServerLoad = async ({ fetch, cookies, params }) => {
	const token = cookies.get('token');
	const headers = { Authorization: `Bearer ${token}` };
	const [res, targets, pantheonRes, ...catalogRes] = await Promise.all([
		apiFetch(fetch, `/admin/trik/characters/${encodeURIComponent(params.id)}/sheet`, { headers }),
		loadEffectTargets(fetch, token),
		apiFetch(fetch, '/admin/trik/pantheons', { headers }),
		...TRAIT_KINDS.map((kind) => apiFetch(fetch, `/admin/trik/bonus-catalog?kind=${kind}`, { headers }))
	]);
	if (res.status === 404) error(404, 'Personagem não encontrado');
	if (!res.ok) error(500, 'Erro ao carregar a ficha');

	const traitCatalog: Record<string, { id: string; name: string; category: string | null }[]> = {};
	for (const [i, kind] of TRAIT_KINDS.entries()) {
		traitCatalog[kind] = catalogRes[i].ok ? ((await catalogRes[i].json()).items ?? []) : [];
	}
	// Catálogo pros vínculos secundário/terciário (trik_024).
	const pantheons = pantheonRes.ok ? ((await pantheonRes.json()).pantheons ?? []) : [];
	return { sheet: (await res.json()).sheet, traitCatalog, pantheons, ...targets };
};

async function errorOf(res: Response, fallback: string) {
	const json = await res.json().catch(() => ({}));
	return json.error ?? fallback;
}

export const actions: Actions = {
	// Vínculo divino secundário/terciário (trik_024). Panteão vazio = remove.
	setBond: async ({ request, fetch, cookies, params }) => {
		const form = await request.formData();
		const rank = String(form.get('rank') ?? '');
		if (rank !== 'secondary' && rank !== 'tertiary') return fail(400, { error: 'Vínculo inválido' });
		const pantheonId = String(form.get('pantheonId') ?? '') || null;
		const divineBondId = (pantheonId && String(form.get('divineBondId') ?? '')) || null;
		const res = await apiFetch(fetch, `/admin/trik/characters/${params.id}/divine-bonds/${rank}`, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cookies.get('token')}` },
			body: JSON.stringify({ pantheonId, divineBondId })
		});
		if (!res.ok) return fail(400, { error: await errorOf(res, 'Erro ao salvar o vínculo') });
		return { ok: true };
	},

	// Valor do select: "<kind>:<itemId>".
	unlockTrait: async ({ request, fetch, cookies, params }) => {
		const [kind, itemId] = String((await request.formData()).get('trait') ?? '').split(':');
		if (!kind || !itemId) return fail(400, { error: 'Escolha o item' });
		const res = await apiFetch(fetch, `/admin/trik/characters/${params.id}/traits`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cookies.get('token')}` },
			body: JSON.stringify({ kind, itemId })
		});
		if (!res.ok) return fail(400, { error: await errorOf(res, 'Erro ao desbloquear') });
		return { ok: true };
	},

	grantXp: async ({ request, fetch, cookies, params }) => {
		const form = await request.formData();
		const xp = Number(form.get('xp'));
		const reason = String(form.get('reason') ?? '').trim();
		if (!Number.isInteger(xp) || xp < 1) return fail(400, { error: 'Informe um XP inteiro maior que zero' });
		const res = await apiFetch(fetch, `/admin/trik/characters/${params.id}/xp-grants`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cookies.get('token')}` },
			body: JSON.stringify({ xp, ...(reason && { reason }) })
		});
		if (!res.ok) return fail(400, { error: await errorOf(res, 'Erro ao bonificar') });
		const json = await res.json();
		return { ok: true, granted: xp, leveledUp: Boolean(json.leveledUp) };
	},

	// Lança treinos (arma) ou aulas (matéria) à mão.
	grantMastery: async ({ request, fetch, cookies, params }) => {
		const form = await request.formData();
		const kind = String(form.get('kind') ?? '');
		const itemId = String(form.get('itemId') ?? '');
		const raw = String(form.get('units') ?? '').trim();
		const units = Number(raw);
		if (!itemId) return fail(400, { error: 'Escolha o item' });
		if (!raw || !Number.isFinite(units) || units < 0) return fail(400, { error: 'Informe uma quantidade válida' });
		const res = await apiFetch(fetch, `/admin/trik/characters/${params.id}/mastery-grants`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cookies.get('token')}` },
			body: JSON.stringify({ kind, itemId, units })
		});
		if (!res.ok) return fail(400, { error: await errorOf(res, 'Erro ao lançar') });
		const json = await res.json();
		return { ok: true, mastery: { kind, level: Number(json.level), leveledUp: Boolean(json.leveledUp) } };
	},

	removeMastery: async ({ request, fetch, cookies, params }) => {
		const form = await request.formData();
		const kind = String(form.get('kind') ?? '');
		const itemId = String(form.get('itemId') ?? '');
		if (!kind || !itemId) return fail(400, { error: 'Item inválido' });
		const res = await apiFetch(fetch, `/admin/trik/characters/${params.id}/mastery/${kind}/${itemId}`, {
			method: 'DELETE',
			headers: { Authorization: `Bearer ${cookies.get('token')}` }
		});
		if (!res.ok) return fail(400, { error: await errorOf(res, 'Erro ao remover') });
		return { ok: true };
	},

	addItem: async ({ request, fetch, cookies, params }) => {
		const form = await request.formData();
		const name = String(form.get('name') ?? '').trim();
		const rawQty = String(form.get('quantity') ?? '').trim();
		const quantity = rawQty ? Number(rawQty) : 1;
		const notes = String(form.get('notes') ?? '').trim();
		if (!name) return fail(400, { error: 'Informe o nome do item' });
		if (!Number.isInteger(quantity) || quantity < 1) return fail(400, { error: 'Quantidade inválida' });
		const res = await apiFetch(fetch, `/admin/trik/characters/${params.id}/inventory`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cookies.get('token')}` },
			body: JSON.stringify({ name, quantity, ...(notes && { notes }) })
		});
		if (!res.ok) return fail(400, { error: await errorOf(res, 'Erro ao adicionar o item') });
		return { ok: true };
	},

	removeItem: async ({ request, fetch, cookies, params }) => {
		const itemId = String((await request.formData()).get('itemId') ?? '');
		if (!itemId) return fail(400, { error: 'Item inválido' });
		const res = await apiFetch(fetch, `/admin/trik/characters/${params.id}/inventory/${itemId}`, {
			method: 'DELETE',
			headers: { Authorization: `Bearer ${cookies.get('token')}` }
		});
		if (!res.ok) return fail(400, { error: await errorOf(res, 'Erro ao remover o item') });
		return { ok: true };
	},

	removeTrait: async ({ request, fetch, cookies, params }) => {
		const form = await request.formData();
		const kind = String(form.get('kind') ?? '');
		const itemId = String(form.get('itemId') ?? '');
		if (!kind || !itemId) return fail(400, { error: 'Item inválido' });
		const res = await apiFetch(fetch, `/admin/trik/characters/${params.id}/traits/${kind}/${itemId}`, {
			method: 'DELETE',
			headers: { Authorization: `Bearer ${cookies.get('token')}` }
		});
		if (!res.ok) return fail(400, { error: await errorOf(res, 'Erro ao remover') });
		return { ok: true };
	}
};
