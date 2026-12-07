<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '$app/forms';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	interface Species {
		id: string; name: string; kind: string; icon: string; description: string | null;
		water_window_hours: number; required_waters: number; required_hours: number;
		yield_quantity: number; active: boolean;
	}
	const species = $derived((data.species ?? []) as Species[]);
	const plants = $derived((data.plants ?? []) as any[]);
	const inventory = $derived((data.inventory ?? []) as any[]);
	const withdrawals = $derived((data.withdrawals ?? []) as any[]);
	const err = $derived((form as { error?: string } | null)?.error);

	const KIND: Record<string, string> = { erva: '🌿 Erva', flor: '🌸 Flor', outro: '📦 Outro' };
	const empty: Species = {
		id: '', name: '', kind: 'erva', icon: '🌱', description: '',
		water_window_hours: 24, required_waters: 5, required_hours: 48, yield_quantity: 1, active: true
	};
	let editing = $state<Species>({ ...empty });

	const fmt = (iso: string) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

	const afterSave: SubmitFunction = () => async ({ result, update }) => {
		await update({ reset: false });
		if (result.type === 'success') editing = { ...empty };
	};
	const confirmThen = (text: string): SubmitFunction => ({ cancel }) => {
		if (!confirm(text)) cancel();
	};

	const input = 'rounded-lg bg-gray-800 border border-gray-700 px-3 py-2 text-sm text-white placeholder-gray-600';
	const label = 'flex flex-col gap-1 text-xs text-gray-400';
</script>

<div class="space-y-8">
	{#if err}<p class="rounded-lg bg-red-900/40 px-3 py-2 text-sm text-red-300">{err}</p>{/if}

	<section class="space-y-3">
		<h2 class="text-lg font-semibold text-white">{editing.id ? `Editar ${editing.name}` : 'Nova espécie'}</h2>
		<p class="text-xs text-gray-500">
			<b>Y</b> = janela de rega: cada jogador rega a mesma planta até X vezes a cada Y horas, onde X é o número de personagens dele.
			<b>Z</b> = regas necessárias <b>e</b> horas desde o plantio: as duas condições precisam estar cumpridas para a planta poder ser colhida.
			Só <b>ervas</b> e <b>flores</b> podem ser sacadas do inventário.
		</p>
		<form method="POST" action="?/save" use:enhance={afterSave} class="grid gap-3 sm:grid-cols-4">
			<input type="hidden" name="id" value={editing.id} />
			<label class="{label} sm:col-span-2">Nome<input class={input} name="name" bind:value={editing.name} required maxlength="100" /></label>
			<label class={label}>Tipo
				<select class={input} name="kind" bind:value={editing.kind}>
					<option value="erva">Erva</option><option value="flor">Flor</option><option value="outro">Outro</option>
				</select>
			</label>
			<label class={label}>Ícone (emoji)<input class={input} name="icon" bind:value={editing.icon} maxlength="16" /></label>
			<label class={label}>Y · janela de rega (h)<input class={input} type="number" min="1" name="water_window_hours" bind:value={editing.water_window_hours} required /></label>
			<label class={label}>Z · regas necessárias<input class={input} type="number" min="0" name="required_waters" bind:value={editing.required_waters} required /></label>
			<label class={label}>Z · horas necessárias<input class={input} type="number" min="0" name="required_hours" bind:value={editing.required_hours} required /></label>
			<label class={label}>Rendimento por colheita<input class={input} type="number" min="1" name="yield_quantity" bind:value={editing.yield_quantity} required /></label>
			<label class="{label} sm:col-span-3">Descrição<input class={input} name="description" bind:value={editing.description} maxlength="500" /></label>
			<label class="flex items-center gap-2 text-sm text-gray-300"><input type="checkbox" name="active" bind:checked={editing.active} /> Disponível para plantar</label>
			<div class="flex gap-2 sm:col-span-4">
				<button class="rounded-lg bg-green-700 px-4 py-2 text-sm font-medium text-white hover:bg-green-600">Salvar</button>
				{#if editing.id}
					<button type="button" class="rounded-lg bg-gray-700 px-4 py-2 text-sm text-white" onclick={() => (editing = { ...empty })}>Cancelar</button>
				{/if}
			</div>
		</form>
	</section>

	<section class="space-y-2">
		<h2 class="text-lg font-semibold text-white">Catálogo ({species.length})</h2>
		<div class="overflow-x-auto rounded-lg border border-gray-800">
			<table class="w-full text-sm">
				<thead class="bg-gray-900 text-xs text-gray-400">
					<tr><th class="px-3 py-2 text-left">Espécie</th><th class="px-3 py-2 text-left">Tipo</th><th class="px-3 py-2">Y</th><th class="px-3 py-2">Z regas</th><th class="px-3 py-2">Z horas</th><th class="px-3 py-2">Rende</th><th></th></tr>
				</thead>
				<tbody class="divide-y divide-gray-800">
					{#each species as s (s.id)}
						<tr class={s.active ? '' : 'opacity-50'}>
							<td class="px-3 py-2 text-white">{s.icon} {s.name}{s.active ? '' : ' (desativada)'}</td>
							<td class="px-3 py-2 text-gray-400">{KIND[s.kind]}</td>
							<td class="px-3 py-2 text-center text-gray-300">{s.water_window_hours}h</td>
							<td class="px-3 py-2 text-center text-gray-300">{s.required_waters}</td>
							<td class="px-3 py-2 text-center text-gray-300">{s.required_hours}h</td>
							<td class="px-3 py-2 text-center text-gray-300">{s.yield_quantity}</td>
							<td class="px-3 py-2">
								<div class="flex justify-end gap-2">
									<button class="rounded bg-gray-700 px-2 py-1 text-xs text-white" onclick={() => (editing = { ...s, description: s.description ?? '' })}>Editar</button>
									<form method="POST" action="?/deleteSpecies" use:enhance={confirmThen(`Apagar "${s.name}"? Só funciona se ela nunca foi plantada.`)}>
										<input type="hidden" name="id" value={s.id} />
										<button class="rounded bg-red-900/50 px-2 py-1 text-xs text-red-300">Apagar</button>
									</form>
								</div>
							</td>
						</tr>
					{:else}
						<tr><td colspan="7" class="px-3 py-4 text-center text-gray-500">Nenhuma espécie cadastrada.</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>

	<section class="space-y-2">
		<h2 class="text-lg font-semibold text-white">Canteiros ({plants.length})</h2>
		{#each plants as p (p.id)}
			<div class="flex items-center gap-3 rounded-lg bg-gray-900/60 px-3 py-2 text-sm">
				<span class="flex-1 text-white">{p.icon} {p.name} <span class="text-xs text-gray-500">por {p.planter_username ?? '—'} em {fmt(p.planted_at)}</span></span>
				<span class="text-xs text-gray-400">💧 {p.water_count}/{p.required_waters}{p.ready ? ' · pronta' : ''}</span>
				<form method="POST" action="?/removePlant" use:enhance={confirmThen(`Arrancar ${p.name}? Ela some sem ir pro inventário.`)}>
					<input type="hidden" name="id" value={p.id} />
					<button class="rounded bg-red-900/50 px-2 py-1 text-xs text-red-300">Arrancar</button>
				</form>
			</div>
		{:else}
			<p class="text-sm text-gray-500">Nenhuma planta crescendo.</p>
		{/each}
	</section>

	<section class="space-y-2">
		<h2 class="text-lg font-semibold text-white">Inventário da estufa</h2>
		<p class="text-sm text-gray-300">
			{#each inventory as i, idx (i.species_id)}{idx ? ' · ' : ''}{i.icon} {i.name}: <b>{i.quantity}</b>{:else}<span class="text-gray-500">vazio</span>{/each}
		</p>
	</section>

	<section class="space-y-2">
		<h2 class="text-lg font-semibold text-white">Registro de saques</h2>
		<p class="text-xs text-gray-500">Os itens sacados não entram automaticamente na ficha. Use este registro para lançar no inventário do personagem.</p>
		<div class="overflow-x-auto rounded-lg border border-gray-800">
			<table class="w-full text-sm">
				<thead class="bg-gray-900 text-xs text-gray-400">
					<tr><th class="px-3 py-2 text-left">Quando</th><th class="px-3 py-2 text-left">Item</th><th class="px-3 py-2">Qtd.</th><th class="px-3 py-2 text-left">Personagem</th><th class="px-3 py-2 text-left">Por</th></tr>
				</thead>
				<tbody class="divide-y divide-gray-800 text-gray-300">
					{#each withdrawals as w (w.id)}
						<tr>
							<td class="px-3 py-2 text-xs">{fmt(w.created_at)}</td><td class="px-3 py-2">{w.species_name}</td>
							<td class="px-3 py-2 text-center">{w.quantity}</td><td class="px-3 py-2">{w.character_name}</td>
							<td class="px-3 py-2">{w.withdrawn_by_username ?? '—'}</td>
						</tr>
					{:else}
						<tr><td colspan="5" class="px-3 py-4 text-center text-gray-500">Nenhum saque.</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>
</div>
