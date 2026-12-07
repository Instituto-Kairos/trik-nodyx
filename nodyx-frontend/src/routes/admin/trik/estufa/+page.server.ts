import type { PageServerLoad, Actions } from './$types';
import { apiFetch } from '$lib/api';
import { fail } from '@sveltejs/kit';

export const load: PageServerLoad = async ({ fetch, cookies }) => {
	const res = await apiFetch(fetch, '/admin/trik/estufa', {
		headers: { Authorization: `Bearer ${cookies.get('token')}` }
	});
	if (!res.ok) return { species: [], plants: [], inventory: [], withdrawals: [] };
	return await res.json();
};

function speciesBody(form: FormData) {
	const n = (k: string) => Number(String(form.get(k) ?? '').trim());
	return {
		name: String(form.get('name') ?? '').trim(),
		kind: String(form.get('kind') ?? 'erva'),
		icon: String(form.get('icon') ?? '').trim() || '🌱',
		description: String(form.get('description') ?? '').trim() || null,
		water_window_hours: n('water_window_hours'),
		required_waters: n('required_waters'),
		required_hours: n('required_hours'),
		yield_quantity: n('yield_quantity') || 1,
		active: form.get('active') === 'on'
	};
}

async function call(fetch: typeof globalThis.fetch, token: string | undefined, method: string, path: string, body?: unknown) {
	const res = await apiFetch(fetch, path, {
		method,
		headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	if (res.ok) return null;
	const json = await res.json().catch(() => ({}));
	return fail(res.status, { error: json.error ?? 'Erro ao salvar' });
}

export const actions: Actions = {
	save: async ({ request, fetch, cookies }) => {
		const form = await request.formData();
		const id = String(form.get('id') ?? '');
		const body = speciesBody(form);
		if (!body.name) return fail(400, { error: 'Digite o nome da espécie' });
		if (!(body.water_window_hours >= 1)) return fail(400, { error: 'A janela de rega (Y) precisa ser de pelo menos 1 hora' });
		const err = id
			? await call(fetch, cookies.get('token'), 'PUT', `/admin/trik/estufa/species/${encodeURIComponent(id)}`, body)
			: await call(fetch, cookies.get('token'), 'POST', '/admin/trik/estufa/species', body);
		return err ?? { ok: true };
	},

	deleteSpecies: async ({ request, fetch, cookies }) => {
		const id = String((await request.formData()).get('id') ?? '');
		return (await call(fetch, cookies.get('token'), 'DELETE', `/admin/trik/estufa/species/${encodeURIComponent(id)}`)) ?? { ok: true };
	},

	removePlant: async ({ request, fetch, cookies }) => {
		const id = String((await request.formData()).get('id') ?? '');
		return (await call(fetch, cookies.get('token'), 'DELETE', `/admin/trik/estufa/plants/${encodeURIComponent(id)}`)) ?? { ok: true };
	}
};
