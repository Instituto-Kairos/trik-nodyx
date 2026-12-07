<script lang="ts">
	import type { PageData, ActionData } from './$types'
	import { enhance } from '$app/forms'
	import type { SubmitFunction } from '$app/forms'
	import { onMount } from 'svelte'

	let { data, form }: { data: PageData; form: ActionData } = $props()

	interface Species {
		id: string; name: string; kind: 'erva' | 'flor' | 'outro'; icon: string; description: string | null
		water_window_hours: number; required_waters: number; required_hours: number; yield_quantity: number
	}
	interface Plant {
		id: string; species_id: string; name: string; kind: string; icon: string
		planted_at: string; mature_at: string; water_count: number; planter_username: string | null
		water_window_hours: number; required_waters: number; required_hours: number; yield_quantity: number
		ready: boolean; my_waters_in_window: number; next_water_at: string | null
	}
	interface InvItem { species_id: string; name: string; kind: string; icon: string; quantity: number; withdrawable: boolean }
	interface Withdrawal { id: string; species_name: string; quantity: number; character_name: string; created_at: string; withdrawn_by_username: string | null }

	const species = $derived((data.species ?? []) as Species[])
	const plants = $derived((data.plants ?? []) as Plant[])
	const inventory = $derived((data.inventory ?? []) as InvItem[])
	const withdrawals = $derived((data.withdrawals ?? []) as Withdrawal[])
	const characters = $derived((data.me?.characters ?? []) as { id: string; name: string }[])
	const allowance = $derived((data.me?.waters_per_window ?? 0) as number)

	const KIND = { erva: '🌿 Erva', flor: '🌸 Flor', outro: '📦 Outro' } as Record<string, string>

	// relógio para barras e contagens regressivas
	let now = $state(Date.now())
	onMount(() => {
		const t = setInterval(() => (now = Date.now()), 30_000)
		return () => clearInterval(t)
	})

	function progress(p: Plant) {
		const w = p.required_waters === 0 ? 1 : Math.min(p.water_count / p.required_waters, 1)
		const elapsed = (now - new Date(p.planted_at).getTime()) / 3600_000
		const h = p.required_hours === 0 ? 1 : Math.min(elapsed / p.required_hours, 1)
		return { w, h, total: Math.min(w, h) }
	}

	function stage(p: Plant) {
		if (p.ready) return { icon: p.icon, label: 'Pronta para colher' }
		const t = progress(p).total
		if (t < 0.25) return { icon: '🫘', label: 'Semente' }
		if (t < 0.5) return { icon: '🌱', label: 'Broto' }
		if (t < 0.75) return { icon: '🌿', label: 'Muda' }
		return { icon: '🪴', label: 'Quase lá' }
	}

	function until(iso: string | null) {
		if (!iso) return ''
		const ms = new Date(iso).getTime() - now
		if (ms <= 0) return 'agora'
		const m = Math.ceil(ms / 60_000)
		if (m < 60) return `${m} min`
		const h = Math.floor(m / 60)
		return h < 48 ? `${h}h ${m % 60}min` : `${Math.floor(h / 24)}d ${h % 24}h`
	}

	const fmt = (iso: string) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })

	let busy = $state<string | null>(null)
	const act = (key: string): SubmitFunction => () => {
		busy = key
		return async ({ update }) => {
			await update({ reset: false })
			busy = null
		}
	}

	let withdrawFor = $state<InvItem | null>(null)
	let wQty = $state(1)
	let wChar = $state('')
	function openWithdraw(item: InvItem) {
		withdrawFor = item
		wQty = 1
		wChar = characters[0]?.id ?? ''
	}
	const afterWithdraw: SubmitFunction = () => {
		busy = 'withdraw'
		return async ({ result, update }) => {
			await update({ reset: false })
			busy = null
			if (result.type === 'success') withdrawFor = null
		}
	}

	let tab = $state<'estufa' | 'inventario' | 'registro'>('estufa')
	const msg = $derived(form as { ok?: string; error?: string } | null)
</script>

<svelte:head><title>Estufa</title></svelte:head>

<div class="estufa">
	<header class="head">
		<div>
			<h1>🏡 Estufa</h1>
			<p class="sub">
				Plante, regue e colha juntos. Você pode regar cada planta <b>{allowance}×</b> por janela
				(1 rega por personagem seu).
			</p>
		</div>
		<nav class="tabs">
			<button class:on={tab === 'estufa'} onclick={() => (tab = 'estufa')}>Canteiros ({plants.length})</button>
			<button class:on={tab === 'inventario'} onclick={() => (tab = 'inventario')}>Inventário</button>
			<button class:on={tab === 'registro'} onclick={() => (tab = 'registro')}>Registro de saques</button>
		</nav>
	</header>

	{#if data.loadError}
		<p class="alert bad">Não foi possível carregar a estufa.</p>
	{/if}
	{#if msg?.error}<p class="alert bad">{msg.error}</p>{/if}
	{#if msg?.ok}<p class="alert good">{msg.ok}</p>{/if}
	{#if allowance === 0 && !data.loadError}
		<p class="alert bad">Você precisa ter pelo menos um personagem registrado para plantar, regar e colher.</p>
	{/if}

	{#if tab === 'estufa'}
		<section class="card">
			<h2>Plantar</h2>
			{#if species.length === 0}
				<p class="muted">O catálogo de sementes ainda está vazio.</p>
			{:else}
				<div class="seeds">
					{#each species as s (s.id)}
						<form method="POST" action="?/plant" use:enhance={act('plant:' + s.id)} class="seed">
							<input type="hidden" name="species_id" value={s.id} />
							<span class="seed-icon">{s.icon}</span>
							<div class="seed-info">
								<b>{s.name}</b> <span class="muted small">{KIND[s.kind]}</span>
								<span class="muted small">
									💧 {s.required_waters} regas · ⏳ {s.required_hours}h · janela {s.water_window_hours}h · rende {s.yield_quantity}
								</span>
								{#if s.description}<span class="muted small">{s.description}</span>{/if}
							</div>
							<button class="btn" disabled={allowance === 0 || busy === 'plant:' + s.id}>Plantar</button>
						</form>
					{/each}
				</div>
			{/if}
		</section>

		{#if plants.length === 0}
			<p class="muted center">Nenhum canteiro ocupado. Plante a primeira semente!</p>
		{:else}
			<div class="beds">
				{#each plants as p (p.id)}
					{@const st = stage(p)}
					{@const pr = progress(p)}
					{@const left = Math.max(allowance - p.my_waters_in_window, 0)}
					{@const full = p.water_count >= p.required_waters}
					<article class="bed" class:ready={p.ready}>
						<div class="bed-top">
							<span class="bed-icon" title={st.label}>{st.icon}</span>
							<div>
								<b>{p.name}</b>
								<div class="muted small">{st.label} · plantada por {p.planter_username ?? '—'}</div>
							</div>
						</div>

						<div class="meter">
							<span>💧 {p.water_count}/{p.required_waters}</span>
							<div class="track"><div class="fill water" style="width:{pr.w * 100}%"></div></div>
						</div>
						<div class="meter">
							<span>⏳ {pr.h >= 1 ? 'tempo ok' : until(p.mature_at)}</span>
							<div class="track"><div class="fill time" style="width:{pr.h * 100}%"></div></div>
						</div>

						<div class="bed-actions">
							{#if p.ready}
								<form method="POST" action="?/harvest" use:enhance={act('harvest:' + p.id)}>
									<input type="hidden" name="id" value={p.id} />
									<button class="btn primary" disabled={allowance === 0 || busy === 'harvest:' + p.id}>🧺 Colher</button>
								</form>
							{:else if full}
								<span class="muted small">Água completa, falta o tempo</span>
							{:else}
								<form method="POST" action="?/water" use:enhance={act('water:' + p.id)}>
									<input type="hidden" name="id" value={p.id} />
									<button class="btn" disabled={left === 0 || busy === 'water:' + p.id}>💧 Regar</button>
								</form>
								<span class="muted small">
									{#if allowance === 0}
										sem personagens
									{:else if left > 0}
										{left}/{allowance} regas na janela de {p.water_window_hours}h
									{:else}
										próxima rega em {until(p.next_water_at)}
									{/if}
								</span>
							{/if}
						</div>
					</article>
				{/each}
			</div>
		{/if}
	{:else if tab === 'inventario'}
		<section class="card">
			<h2>Inventário da estufa</h2>
			<p class="muted small">Ervas e flores podem ser sacadas para um personagem seu. O saque fica registrado, mas o item não entra automaticamente no inventário do personagem.</p>
			{#if inventory.length === 0}
				<p class="muted">Nada colhido ainda.</p>
			{:else}
				<ul class="inv">
					{#each inventory as item (item.species_id)}
						<li>
							<span class="seed-icon">{item.icon}</span>
							<span class="grow"><b>{item.name}</b> <span class="muted small">{KIND[item.kind]}</span></span>
							<b>{item.quantity}</b>
							{#if item.withdrawable}
								<button class="btn" disabled={characters.length === 0} onclick={() => openWithdraw(item)}>Sacar</button>
							{:else}
								<span class="muted small">não sacável</span>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{:else}
		<section class="card">
			<h2>Registro de saques</h2>
			{#if withdrawals.length === 0}
				<p class="muted">Nenhum saque ainda.</p>
			{:else}
				<table>
					<thead><tr><th>Quando</th><th>Item</th><th>Qtd.</th><th>Personagem</th><th>Por</th></tr></thead>
					<tbody>
						{#each withdrawals as w (w.id)}
							<tr>
								<td>{fmt(w.created_at)}</td><td>{w.species_name}</td><td>{w.quantity}</td>
								<td>{w.character_name}</td><td>{w.withdrawn_by_username ?? '—'}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{/if}
		</section>
	{/if}
</div>

{#if withdrawFor}
	<div class="modal-bg" role="presentation" onclick={(e) => e.target === e.currentTarget && (withdrawFor = null)}>
		<form method="POST" action="?/withdraw" use:enhance={afterWithdraw} class="modal">
			<h2>Sacar {withdrawFor.icon} {withdrawFor.name}</h2>
			<input type="hidden" name="species_id" value={withdrawFor.species_id} />
			<label>Quantidade (máx. {withdrawFor.quantity})
				<input type="number" name="quantity" min="1" max={withdrawFor.quantity} bind:value={wQty} required />
			</label>
			<label>Personagem destino
				<select name="character_id" bind:value={wChar} required>
					{#each characters as c (c.id)}<option value={c.id}>{c.name}</option>{/each}
				</select>
			</label>
			<div class="modal-actions">
				<button type="button" class="btn" onclick={() => (withdrawFor = null)}>Cancelar</button>
				<button class="btn primary" disabled={busy === 'withdraw'}>Registrar saque</button>
			</div>
		</form>
	</div>
{/if}

<style>
	.estufa { flex: 1 0 auto; max-width: 64rem; width: 100%; margin: 0 auto; padding: 1.25rem 1rem 3rem; display: flex; flex-direction: column; gap: 1rem; color: var(--nx-text); }
	.head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem; align-items: flex-end; }
	h1 { font-size: 1.4rem; font-weight: 800; }
	h2 { font-size: 0.95rem; font-weight: 700; margin-bottom: 0.6rem; }
	.sub, .muted { color: var(--nx-text-muted); }
	.small { font-size: 0.75rem; }
	.center { text-align: center; padding: 2rem 0; }
	.grow { flex: 1; min-width: 0; }
	.tabs { display: flex; gap: 0.25rem; flex-wrap: wrap; }
	.tabs button { padding: 0.35rem 0.8rem; border-radius: 999px; font-size: 0.8rem; color: var(--nx-text-muted); border: 1px solid color-mix(in srgb, var(--nx-text) 12%, transparent); }
	.tabs button.on { color: var(--nx-text); border-color: var(--nx-ok); background: color-mix(in srgb, var(--nx-ok) 12%, transparent); }
	.alert { padding: 0.6rem 0.8rem; border-radius: 0.5rem; font-size: 0.85rem; }
	.alert.bad { background: color-mix(in srgb, var(--nx-bad) 14%, transparent); }
	.alert.good { background: color-mix(in srgb, var(--nx-ok) 14%, transparent); }
	.card { background: color-mix(in srgb, var(--nx-text) 4%, transparent); border: 1px solid color-mix(in srgb, var(--nx-text) 8%, transparent); border-radius: 0.75rem; padding: 1rem; }
	.seeds { display: grid; gap: 0.5rem; grid-template-columns: repeat(auto-fill, minmax(18rem, 1fr)); }
	.seed { display: flex; gap: 0.6rem; align-items: center; padding: 0.5rem; border-radius: 0.5rem; background: color-mix(in srgb, var(--nx-text) 4%, transparent); }
	.seed-info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
	.seed-icon { font-size: 1.5rem; line-height: 1; }
	.btn { padding: 0.35rem 0.75rem; border-radius: 0.5rem; font-size: 0.8rem; font-weight: 600; border: 1px solid color-mix(in srgb, var(--nx-text) 15%, transparent); white-space: nowrap; }
	.btn:hover:not(:disabled) { border-color: var(--nx-ok); }
	.btn:disabled { opacity: 0.45; cursor: default; }
	.btn.primary { background: color-mix(in srgb, var(--nx-ok) 22%, transparent); border-color: var(--nx-ok); }
	.beds { display: grid; gap: 0.75rem; grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr)); }
	.bed { display: flex; flex-direction: column; gap: 0.5rem; padding: 0.9rem; border-radius: 0.75rem; background: linear-gradient(to bottom, transparent 60%, color-mix(in srgb, #7c4a1e 22%, transparent)); border: 1px solid color-mix(in srgb, var(--nx-text) 8%, transparent); }
	.bed.ready { border-color: var(--nx-ok); box-shadow: 0 0 0 1px color-mix(in srgb, var(--nx-ok) 30%, transparent); }
	.bed-top { display: flex; gap: 0.6rem; align-items: center; }
	.bed-icon { font-size: 2.2rem; line-height: 1; }
	.meter { display: grid; grid-template-columns: 6.5rem 1fr; align-items: center; gap: 0.5rem; font-size: 0.75rem; }
	.track { height: 6px; border-radius: 3px; background: color-mix(in srgb, var(--nx-text) 10%, transparent); overflow: hidden; }
	.fill { height: 100%; transition: width 0.4s; }
	.fill.water { background: #38bdf8; }
	.fill.time { background: #f59e0b; }
	.bed-actions { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; margin-top: auto; }
	.inv { display: flex; flex-direction: column; gap: 0.4rem; margin-top: 0.75rem; }
	.inv li { display: flex; align-items: center; gap: 0.6rem; padding: 0.5rem; border-radius: 0.5rem; background: color-mix(in srgb, var(--nx-text) 4%, transparent); }
	table { width: 100%; font-size: 0.8rem; border-collapse: collapse; }
	th, td { text-align: left; padding: 0.4rem 0.5rem; border-bottom: 1px solid color-mix(in srgb, var(--nx-text) 8%, transparent); }
	th { color: var(--nx-text-muted); font-weight: 600; }
	.modal-bg { position: fixed; inset: 0; z-index: 60; background: rgba(0, 0, 0, 0.6); display: grid; place-items: center; padding: 1rem; }
	.modal { background: var(--nx-surface); border-radius: 0.75rem; padding: 1.25rem; width: min(24rem, 100%); display: flex; flex-direction: column; gap: 0.75rem; }
	.modal label { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.8rem; color: var(--nx-text-muted); }
	.modal input, .modal select { padding: 0.4rem 0.6rem; border-radius: 0.5rem; background: color-mix(in srgb, var(--nx-text) 6%, transparent); color: var(--nx-text); border: 1px solid color-mix(in srgb, var(--nx-text) 15%, transparent); }
	.modal-actions { display: flex; justify-content: flex-end; gap: 0.5rem; }
	@media (max-width: 640px) { table { font-size: 0.72rem; } th:nth-child(5), td:nth-child(5) { display: none; } }
</style>
