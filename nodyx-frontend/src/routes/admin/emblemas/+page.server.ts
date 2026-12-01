import type { PageServerLoad, Actions } from './$types';
import { apiFetch } from '$lib/api';
import { fail } from '@sveltejs/kit';

export const load: PageServerLoad = async ({ fetch, cookies }) => {
	const token = cookies.get('token');
	const res = await apiFetch(fetch, '/admin/emblemas', {
		headers: { Authorization: `Bearer ${token}` }
	});
	const json = res.ok ? await res.json() : { badges: [], members: [] };
	return { badges: json.badges ?? [], members: json.members ?? [] };
};

async function errorOf(res: Response) {
	const j = await res.json().catch(() => ({}));
	return j.error ?? 'Não foi possível salvar';
}

export const actions: Actions = {
	give: async ({ request, fetch, cookies }) => {
		const token = cookies.get('token');
		const form = await request.formData();
		const userId = String(form.get('user_id') ?? '');
		const badgeId = String(form.get('badge_asset_id') ?? '');
		if (!badgeId) return fail(400, { error: 'Escolha um emblema', userId });

		const res = await apiFetch(fetch, `/admin/emblemas/${userId}`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${token}` },
			body: JSON.stringify({ badge_asset_id: badgeId })
		});
		if (!res.ok) return fail(400, { error: await errorOf(res), userId });
		return { ok: true, userId };
	},

	remove: async ({ request, fetch, cookies }) => {
		const token = cookies.get('token');
		const form = await request.formData();
		const userId = String(form.get('user_id') ?? '');
		const badgeId = String(form.get('badge_asset_id') ?? '');

		const res = await apiFetch(fetch, `/admin/emblemas/${userId}/${badgeId}`, {
			method: 'DELETE',
			headers: { Authorization: `Bearer ${token}` }
		});
		if (!res.ok) return fail(400, { error: await errorOf(res), userId });
		return { ok: true, userId };
	}
};
