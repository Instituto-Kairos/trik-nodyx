<script lang="ts">
	// Campo "lista de membros" do builder da home. O valor continua sendo texto,
	// uma pessoa por linha ("usuário | contribuição | link"), então o que já foi
	// digitado à mão segue valendo. Aqui só trocamos a digitação por busca de
	// membros, com avatar, contribuição por pessoa e reordenação.
	interface Props {
		value:    string
		token:    string
		onchange: (v: string) => void
	}
	interface Entry { name: string; what: string; extra: string }
	interface Found { username: string; avatar: string | null; display_name?: string | null }

	let { value, token, onchange }: Props = $props()

	const parse = (raw: string): Entry[] =>
		raw.split(/\r?\n/)
			.map((l) => l.split('|').map((p) => p.trim()))
			.filter((p) => p[0])
			.map((p) => ({ name: p[0], what: p[1] ?? '', extra: p[2] ?? '' }))
	const clean = (s: string) => s.replace(/[|\r\n]+/g, ' ').trim()
	const serialize = (list: Entry[]) =>
		list.map((e) => [clean(e.name), clean(e.what), e.extra ? clean(e.extra) : ''].join(' | ').replace(/( \| )+$/, '')).join('\n')

	const entries = $derived(parse(value))
	const commit = (list: Entry[]) => onchange(serialize(list))

	// Avatares dos já adicionados
	let known = $state<Record<string, Found>>({})
	$effect(() => {
		const missing = entries.map((e) => e.name).filter((n) => !(n in known))
		if (missing.length === 0) return
		let stale = false
		fetch(`/api/v1/users/cards?usernames=${encodeURIComponent(missing.join(','))}`)
			.then((r) => (r.ok ? r.json() : null))
			.then((d: { users: Found[] } | null) => {
				if (stale || !d) return
				const next = { ...known }
				for (const n of missing) next[n] = d.users.find((u) => u.username === n) ?? { username: '', avatar: null }
				for (const u of d.users) next[u.username] = u
				known = next
			})
			.catch(() => {})
		return () => { stale = true }
	})
	const isMember = (n: string) => !!known[n]?.username

	// Busca
	let q = $state('')
	let results = $state<Found[]>([])
	let searching = $state(false)
	let timer: ReturnType<typeof setTimeout> | undefined
	const onInput = () => {
		clearTimeout(timer)
		results = []
		if (q.trim().length < 2) { searching = false; return }
		searching = true
		const term = q.trim()
		timer = setTimeout(async () => {
			try {
				const r = await fetch(`/api/v1/users/search?q=${encodeURIComponent(term)}&include_self=1`, { headers: { Authorization: `Bearer ${token}` } })
				const d = r.ok ? ((await r.json()) as { users: Found[] }) : { users: [] }
				if (term === q.trim()) results = d.users
			} catch { /* sem resultado */ }
			if (term === q.trim()) searching = false
		}, 250)
	}

	const taken = (n: string) => entries.some((e) => e.name.toLowerCase() === n.toLowerCase())
	const add = (u: Found | string) => {
		const name = typeof u === 'string' ? u : u.username
		if (!name.trim() || taken(name)) return
		if (typeof u !== 'string') known = { ...known, [u.username]: u }
		commit([...entries, { name: name.trim(), what: '', extra: '' }])
		q = ''; results = []
	}
	const setWhat = (i: number, what: string) => commit(entries.map((e, j) => (j === i ? { ...e, what } : e)))
	const remove = (i: number) => commit(entries.filter((_, j) => j !== i))
	const move = (i: number, d: -1 | 1) => {
		const j = i + d
		if (j < 0 || j >= entries.length) return
		const list = [...entries]; [list[i], list[j]] = [list[j], list[i]]
		commit(list)
	}
</script>

<div class="mf">
	<div class="mf-search">
		<input type="search" bind:value={q} oninput={onInput} placeholder="Buscar membro pelo nome de usuário…" autocomplete="off" />
		{#if q.trim().length >= 2}
			<ul class="mf-results">
				{#each results.filter((u) => !taken(u.username)) as u (u.username)}
					<li><button type="button" onclick={() => add(u)}>
						{#if u.avatar}<img src={u.avatar} alt="" />{:else}<span class="mf-ph">{u.username[0]?.toUpperCase()}</span>{/if}
						<span>{u.username}</span><span class="mf-add">+ adicionar</span>
					</button></li>
				{/each}
				{#if !searching && results.length === 0}
					<li class="mf-none">Nenhum membro encontrado.</li>
				{/if}
				{#if !taken(q.trim())}
					<li><button type="button" class="mf-plain" onclick={() => add(q.trim())}>Adicionar “{q.trim()}” como nome avulso (sem perfil)</button></li>
				{/if}
			</ul>
		{/if}
	</div>

	{#if entries.length === 0}
		<div class="mf-empty">Ninguém ainda. Busque um membro acima.</div>
	{/if}
	<ul class="mf-list">
		{#each entries as e, i (e.name)}
			<li class="mf-row">
				<div class="mf-top">
					{#if known[e.name]?.avatar}<img src={known[e.name].avatar} alt="" />{:else}<span class="mf-ph">{e.name[0]?.toUpperCase()}</span>{/if}
					<span class="mf-name">{e.name}{#if !isMember(e.name) && e.name in known}<em title="Não é um membro: aparece só o texto"> · avulso</em>{/if}</span>
					<button type="button" onclick={() => move(i, -1)} disabled={i === 0} aria-label="Subir">↑</button>
					<button type="button" onclick={() => move(i, 1)} disabled={i === entries.length - 1} aria-label="Descer">↓</button>
					<button type="button" onclick={() => remove(i)} aria-label="Remover {e.name}">✕</button>
				</div>
				<input type="text" value={e.what} placeholder="Contribuição (ex.: Arte dos mapas)" maxlength="120"
					oninput={(ev) => setWhat(i, (ev.currentTarget as HTMLInputElement).value)} />
			</li>
		{/each}
	</ul>
</div>

<style>
	.mf { display: flex; flex-direction: column; gap: .5rem; }
	.mf-search { position: relative; }
	.mf-search input { width: 100%; box-sizing: border-box; }
	.mf-results {
		position: absolute; z-index: 5; left: 0; right: 0; margin: 2px 0 0; padding: 4px; list-style: none;
		background: var(--card-bg, #1a1a24); border: 1px solid var(--border-color, rgba(255,255,255,.15)); border-radius: 6px;
		box-shadow: 0 8px 24px rgba(0,0,0,.45); max-height: 14rem; overflow-y: auto;
	}
	.mf-results button {
		display: flex; align-items: center; gap: .5rem; width: 100%; padding: 5px 6px; text-align: left;
		background: transparent; border: 0; border-radius: 4px; color: inherit; cursor: pointer; font: inherit;
	}
	.mf-results button:hover { background: rgba(255,255,255,.08); }
	.mf-add { margin-left: auto; font-size: .75em; opacity: .7; }
	.mf-none { padding: 6px; font-size: .8em; opacity: .7; }
	.mf-plain { font-size: .8em; opacity: .85; }
	.mf-empty { font-size: .8em; opacity: .65; }
	.mf-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: .4rem; }
	.mf-row { display: flex; flex-direction: column; gap: .3rem; padding: .45rem; border: 1px solid var(--border-color, rgba(255,255,255,.1)); border-radius: 6px; }
	.mf-top { display: flex; align-items: center; gap: .45rem; }
	.mf-top button { padding: 2px 7px; cursor: pointer; background: transparent; color: inherit; border: 1px solid var(--border-color, rgba(255,255,255,.15)); border-radius: 4px; }
	.mf-top button:disabled { opacity: .3; cursor: default; }
	.mf-name { flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.mf-name em { font-weight: 400; font-size: .8em; opacity: .65; }
	img, .mf-ph { width: 1.7rem; height: 1.7rem; border-radius: 50%; object-fit: cover; flex: none; }
	.mf-ph { display: grid; place-items: center; font-size: .8rem; font-weight: 700; background: rgba(255,255,255,.12); }
</style>
