<script lang="ts">
	import { enhance } from '$app/forms';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	type Badge = { id: string; name: string; file_path: string; thumbnail_path: string | null };
	type Member = {
		user_id: string;
		username: string;
		display_name: string | null;
		avatar: string | null;
		badge_ids: string[];
	};

	const badges = $derived(data.badges as Badge[]);
	const members = $derived(data.members as Member[]);
	const badgeById = $derived(new Map(badges.map((b) => [b.id, b])));

	let search = $state('');
	let onlyWithBadge = $state(false);

	const filtered = $derived(
		members.filter((m) => {
			if (onlyWithBadge && m.badge_ids.length === 0) return false;
			const q = search.trim().toLowerCase();
			if (!q) return true;
			return m.username.toLowerCase().includes(q) || (m.display_name ?? '').toLowerCase().includes(q);
		})
	);

	let saving = $state<string | null>(null);

	// Trava a linha do membro enquanto salva e recarrega os dados no fim.
	function submitting(userId: string) {
		return () => {
			saving = userId;
			return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => {
				await update({ reset: true });
				saving = null;
			};
		};
	}

	function badgeSrc(b: Badge) {
		return `/uploads/${b.thumbnail_path ?? b.file_path}`;
	}
</script>

<svelte:head><title>Admin: Emblemas</title></svelte:head>

<div class="space-y-6">
	<div>
		<h1 class="text-xl font-bold text-white">Emblemas</h1>
		<p class="text-sm text-gray-400 mt-0.5">
			Emblemas são recompensas de evento e aparecem na vitrine do perfil. Cada membro pode ter vários; só o admin dá ou tira.
		</p>
	</div>

	<!-- Emblemas disponíveis -->
	<section class="rounded-xl border border-gray-800 bg-gray-900/40 p-4">
		<div class="flex items-center justify-between gap-3 mb-3">
			<h2 class="text-sm font-semibold text-gray-300">Disponíveis ({badges.length})</h2>
			<a href="/library?type=badge" target="_blank" class="text-xs text-indigo-400 hover:underline">
				Subir emblema nos assets →
			</a>
		</div>
		{#if badges.length === 0}
			<p class="text-sm text-gray-500">
				Nenhum emblema ainda. Suba um nos assets escolhendo o tipo "Emblemas".
			</p>
		{:else}
			<div class="flex flex-wrap gap-3">
				{#each badges as b (b.id)}
					<div class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-gray-800/60 border border-gray-700/60">
						<img src={badgeSrc(b)} alt={b.name} class="w-6 h-6 object-contain" />
						<span class="text-xs text-gray-300">{b.name}</span>
					</div>
				{/each}
			</div>
		{/if}
	</section>

	<!-- Membros -->
	<section class="space-y-3">
		<div class="flex flex-wrap items-center gap-3">
			<input
				type="search"
				bind:value={search}
				placeholder="Buscar membro…"
				class="flex-1 min-w-0 sm:max-w-xs px-3 py-2 rounded-lg bg-gray-900 border border-gray-700 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-indigo-500"
			/>
			<label class="flex items-center gap-2 text-sm text-gray-400">
				<input type="checkbox" bind:checked={onlyWithBadge} class="accent-indigo-500" />
				Só quem tem emblema
			</label>
		</div>

		{#if filtered.length === 0}
			<p class="text-sm text-gray-500">Nenhum membro encontrado.</p>
		{:else}
			<div class="rounded-xl border border-gray-800 divide-y divide-gray-800 overflow-hidden">
				{#each filtered as m (m.user_id)}
					{@const owned = m.badge_ids.map((id) => badgeById.get(id)).filter((b): b is Badge => !!b)}
					{@const available = badges.filter((b) => !m.badge_ids.includes(b.id))}
					<div class="flex flex-wrap items-center gap-3 px-4 py-3 bg-gray-900/40">
						<div class="flex items-center gap-3 flex-1 min-w-[10rem]">
							{#if m.avatar}
								<img src={m.avatar} alt="" class="w-8 h-8 rounded-full object-cover" />
							{:else}
								<div class="w-8 h-8 rounded-full bg-gray-800 flex items-center justify-center text-xs text-gray-400">
									{m.username.slice(0, 1).toUpperCase()}
								</div>
							{/if}
							<div class="min-w-0">
								<a href="/users/{m.username}" target="_blank" class="block text-sm text-white hover:text-indigo-300 truncate">
									{m.display_name ?? m.username}
								</a>
								<p class="text-xs text-gray-500 truncate">@{m.username}</p>
							</div>
						</div>

						<!-- Emblemas que o membro já tem: × tira -->
						<div class="flex flex-wrap items-center gap-1.5">
							{#each owned as b (b.id)}
								<form method="POST" action="?/remove" use:enhance={submitting(m.user_id)}
									class="flex items-center gap-1 pl-1.5 pr-1 py-0.5 rounded-md bg-gray-800/70 border border-gray-700/60">
									<input type="hidden" name="user_id" value={m.user_id} />
									<input type="hidden" name="badge_asset_id" value={b.id} />
									<img src={badgeSrc(b)} alt="" class="w-5 h-5 object-contain" />
									<span class="text-xs text-gray-300">{b.name}</span>
									<button type="submit" disabled={saving === m.user_id}
										title="Tirar {b.name}" aria-label="Tirar {b.name}"
										class="ml-0.5 w-5 h-5 rounded text-gray-500 hover:text-red-400 hover:bg-gray-700 disabled:opacity-50">×</button>
								</form>
							{/each}
						</div>

						<!-- Dar mais um -->
						{#if available.length > 0}
							<form method="POST" action="?/give" use:enhance={submitting(m.user_id)}
								class="flex items-center gap-2 w-full sm:w-auto">
								<input type="hidden" name="user_id" value={m.user_id} />
								<select name="badge_asset_id" required
									class="flex-1 sm:w-44 px-2 py-1.5 rounded-lg bg-gray-900 border border-gray-700 text-sm text-white focus:outline-none focus:border-indigo-500">
									<option value="">Dar emblema…</option>
									{#each available as b (b.id)}
										<option value={b.id}>{b.name}</option>
									{/each}
								</select>
								<button type="submit" disabled={saving === m.user_id}
									class="px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 transition-colors">
									{saving === m.user_id ? '…' : 'Dar'}
								</button>
							</form>
						{/if}

						{#if form?.userId === m.user_id && !form?.ok}
							<p class="w-full text-xs text-red-400">{form?.error}</p>
						{/if}
					</div>
				{/each}
			</div>
		{/if}
	</section>
</div>
