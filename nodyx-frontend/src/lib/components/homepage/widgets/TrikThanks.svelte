<script lang="ts">
	// Widget "Agradecimentos" (módulo RPG/trik): vitrine de contribuintes.
	// Carrossel com um card central em destaque (os vizinhos ficam menores e
	// apagados), pontos de navegação e autoplay. Sem backend: a lista vem da
	// config do widget (uma pessoa por linha, "Nome | Contribuição | Link").
	interface Props {
		config:    Record<string, unknown>
		instance?: Record<string, unknown>
		user?:     Record<string, unknown> | null
		title?:    string | null
	}

	let { config, title }: Props = $props()

	type Layout = 'carousel' | 'grid'
	type Size = 'compact' | 'normal' | 'large'
	interface Contributor { name: string; what: string; href: string | null; avatar: string | null; color: string | null; member: boolean }

	const heading  = $derived((config.heading as string) ?? '')
	const intro    = $derived(String(config.intro ?? '').trim())
	const showWhat = $derived((config.show_contribution as boolean) ?? true)
	const autoplay = $derived((config.autoplay as boolean) ?? true)
	const layout   = $derived((config.layout === 'grid' ? 'grid' : 'carousel') as Layout)
	const size     = $derived((['compact', 'normal', 'large'].includes(config.size as string) ? config.size : 'normal') as Size)
	const accent   = $derived(/^#[0-9a-f]{6}$/i.test(String(config.accent_color ?? '')) ? String(config.accent_color) : '')

	const SCALE: Record<Size, number> = { compact: 0.85, normal: 1, large: 1.2 }
	const rootStyle = $derived(`--tt-scale:${SCALE[size]};${accent ? `--tt-accent:${accent};` : ''}`)

	// Só http(s): nada de javascript:/data: num href vindo de texto livre.
	const safeUrl = (raw: string): string | null => {
		try {
			const u = new URL(raw.trim())
			return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null
		} catch { return null }
	}

	// Cada linha é "usuário | contribuição | link". Se "usuário" for um membro do
	// site, o card usa o avatar/nome/cor dele e leva ao perfil; senão vira um card
	// de texto simples (com o link da 3ª coluna, se houver).
	interface Member { username: string; display_name: string | null; avatar: string | null; name_color: string | null }
	let members = $state<Record<string, Member>>({})

	const rows = $derived(
		String(config.contributors ?? '')
			.split(/\r?\n/)
			.map((line) => line.split('|').map((p) => p.trim()))
			.filter((p) => p[0])
	)

	$effect(() => {
		const names = rows.map((r) => r[0])
		if (names.length === 0) return
		let stale = false
		fetch(`/api/v1/users/cards?usernames=${encodeURIComponent(names.join(','))}`)
			.then((res) => (res.ok ? (res.json() as Promise<{ users: Member[] }>) : null))
			.then((d) => {
				if (stale || !d) return
				members = Object.fromEntries(d.users.map((u) => [u.username, u]))
			})
			.catch(() => { /* sem dados de perfil: os cards aparecem só com o texto */ })
		return () => { stale = true }
	})

	const safeColor = (c: string | null | undefined) => (c && /^#[0-9a-f]{6}$/i.test(c) ? c : null)
	const safeAvatar = (a: string | null | undefined) => (a && (a.startsWith('/') || /^https?:\/\//i.test(a)) ? a : null)

	const contributors = $derived.by<Contributor[]>(() =>
		rows.map((p) => {
			const m = members[p[0]]
			return m
				? { name: m.display_name || m.username, what: p[1] ?? '', href: `/users/${encodeURIComponent(m.username)}`, avatar: safeAvatar(m.avatar), color: safeColor(m.name_color), member: true }
				: { name: p[0], what: p[1] ?? '', href: p[2] ? safeUrl(p[2]) : null, avatar: null, color: null, member: false }
		})
	)

	const initial = (name: string) => Array.from(name)[0]?.toUpperCase() ?? '?'

	// ── Carrossel ──
	let scroller = $state<HTMLElement | null>(null)
	let active = $state(0)
	let paused = $state(false)
	let slideEls: HTMLElement[] = []

	// Slide mais próximo do centro do carrossel = o destacado.
	const updateActive = () => {
		if (!scroller) return
		const mid = scroller.scrollLeft + scroller.clientWidth / 2
		let best = 0, dist = Infinity
		slideEls.forEach((el, i) => {
			if (!el) return
			const d = Math.abs(el.offsetLeft + el.offsetWidth / 2 - mid)
			if (d < dist) { dist = d; best = i }
		})
		active = best
	}

	const goTo = (i: number) => {
		const n = contributors.length
		const el = slideEls[((i % n) + n) % n]
		if (!scroller || !el) return
		scroller.scrollTo({ left: el.offsetLeft + el.offsetWidth / 2 - scroller.clientWidth / 2, behavior: 'smooth' })
	}

	$effect(() => {
		if (layout !== 'carousel' || !scroller) return
		contributors.length // reavalia quando a lista muda
		updateActive()
		const ro = new ResizeObserver(updateActive)
		ro.observe(scroller)
		return () => ro.disconnect()
	})

	// Autoplay: avança um card e volta ao primeiro no fim. Pausa com mouse/foco e
	// não roda para quem pede menos movimento.
	$effect(() => {
		if (layout !== 'carousel' || !autoplay || paused || !scroller || contributors.length < 2) return
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
		const id = setInterval(() => goTo(active + 1), 4500)
		return () => clearInterval(id)
	})
</script>

{#snippet cardBody(c: Contributor)}
	<span class="tt-ribbon"><span aria-hidden="true">✦</span> Obrigado <span aria-hidden="true">✦</span></span>
	<span class="tt-avatar" aria-hidden="true">
		{#if c.avatar}<img src={c.avatar} alt="" loading="lazy" />{:else}<span>{initial(c.name)}</span>{/if}
	</span>
	<span class="tt-name" style:color={c.color}>{c.name}</span>
	{#if showWhat && c.what}<span class="tt-what">{c.what}</span>{/if}
	<span class="tt-heart" aria-hidden="true">♥</span>
{/snippet}

{#snippet card(c: Contributor)}
	{#if c.href}
		<a class="tt-card" href={c.href} {...(c.member ? {} : { target: '_blank', rel: 'noopener noreferrer' })}>{@render cardBody(c)}</a>
	{:else}
		<div class="tt-card">{@render cardBody(c)}</div>
	{/if}
{/snippet}

{#if contributors.length > 0}
	<div class="tt-root" style={rootStyle}>
		{#if heading || title}
			<div class="tt-heading"><span>{heading || title}</span></div>
		{/if}
		{#if intro}<p class="tt-intro">{intro}</p>{/if}

		{#if layout === 'grid'}
			<ul class="tt-grid">
				{#each contributors as c}<li>{@render card(c)}</li>{/each}
			</ul>
		{:else}
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
			<div
				class="tt-carousel"
				role="region"
				aria-roledescription="carrossel"
				aria-label={heading || title || 'Agradecimentos'}
				onmouseenter={() => (paused = true)}
				onmouseleave={() => (paused = false)}
				onfocusin={() => (paused = true)}
				onfocusout={() => (paused = false)}
			>
				{#if contributors.length > 1}
					<button class="tt-nav tt-nav--prev" onclick={() => goTo(active - 1)} aria-label="Anterior">‹</button>
					<button class="tt-nav tt-nav--next" onclick={() => goTo(active + 1)} aria-label="Próximo">›</button>
				{/if}
				<ul class="tt-track" bind:this={scroller} onscroll={updateActive}>
					{#each contributors as c, i}
						<li class="tt-slide" class:is-active={i === active} bind:this={slideEls[i]}>{@render card(c)}</li>
					{/each}
				</ul>
				{#if contributors.length > 1}
					<div class="tt-dots">
						{#each contributors as c, i}
							<button class="tt-dot" class:is-active={i === active} onclick={() => goTo(i)} aria-label="Ir para {c.name}" aria-current={i === active}></button>
						{/each}
					</div>
				{/if}
			</div>
		{/if}
	</div>
{/if}

<style>
	.tt-root {
		container-type: inline-size; width: 100%; position: relative; isolation: isolate;
		font-size: calc(1rem * var(--tt-scale, 1)); color: var(--text-primary, #e2e8f0);
		--tt-hl: var(--tt-accent, var(--primary, #a78bfa));
		--tt-hl2: var(--tt-accent, var(--accent, #06b6d4));
		--tt-w: min(15em, 74cqw);
		--tt-gap: .9em;
	}
	/* Aura de fundo atrás do carrossel, para o conjunto ter presença */
	.tt-root::before {
		content: ''; position: absolute; inset: 15% 0 0; z-index: -1; pointer-events: none;
		background: radial-gradient(ellipse 60% 70% at 50% 55%, color-mix(in srgb, var(--tt-hl) 22%, transparent), transparent 70%);
	}

	.tt-heading {
		display: flex; align-items: center; gap: .9em; margin-bottom: .6em;
		font-size: .8em; font-weight: 800; letter-spacing: .22em; text-transform: uppercase;
		color: var(--tt-hl);
	}
	.tt-heading::before, .tt-heading::after {
		content: ''; flex: 1; height: 1px;
		background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--tt-hl) 60%, transparent));
	}
	.tt-heading::after { transform: scaleX(-1); }
	.tt-intro { margin: 0 auto .7em; max-width: 36em; text-align: center; font-size: .9em; font-style: italic; color: var(--text-secondary, #94a3b8); white-space: pre-line; }
	ul { list-style: none; margin: 0; padding: 0; }

	/* Card */
	.tt-card {
		position: relative; display: flex; flex-direction: column; align-items: center; text-align: center;
		gap: .4em; height: 100%; box-sizing: border-box; padding: 1.1em 1em 1.3em; overflow: hidden;
		color: inherit; text-decoration: none; overflow-wrap: anywhere;
		background:
			radial-gradient(circle at 50% 0%, color-mix(in srgb, var(--tt-hl) 30%, transparent), transparent 62%),
			linear-gradient(180deg, color-mix(in srgb, var(--card-bg, #1a1a24) 88%, #fff), var(--card-bg, #14141c));
		border: 1px solid color-mix(in srgb, var(--tt-hl) 35%, var(--border-color, rgba(255,255,255,.1)));
		border-radius: calc(var(--border-radius, 0px) + .6em);
	}
	a.tt-card:focus-visible { outline: 2px solid var(--tt-hl); outline-offset: 3px; }
	.tt-ribbon {
		font-size: .6em; font-weight: 800; letter-spacing: .25em; text-transform: uppercase;
		color: var(--tt-hl); opacity: .95; white-space: nowrap;
	}
	.tt-avatar {
		display: grid; place-items: center; width: 4.2em; height: 4.2em; margin: .35em 0 .3em; padding: 3px; border-radius: 50%;
		background: conic-gradient(from 210deg, var(--tt-hl), var(--tt-hl2), var(--tt-hl));
		box-shadow: 0 0 1.4em color-mix(in srgb, var(--tt-hl) 55%, transparent);
	}
	.tt-avatar > img { width: 100%; height: 100%; border-radius: 50%; object-fit: cover; background: #000; }
	.tt-avatar > span {
		display: grid; place-items: center; width: 100%; height: 100%; border-radius: 50%;
		font-size: 1.7em; font-weight: 800; color: #fff;
		background: linear-gradient(145deg, color-mix(in srgb, var(--tt-hl) 70%, #000), color-mix(in srgb, var(--tt-hl) 25%, #000));
		text-shadow: 0 2px 6px rgba(0,0,0,.4);
	}
	.tt-name { font-size: 1.25em; font-weight: 800; line-height: 1.15; }
	.tt-what {
		margin-top: .15em; padding: .25em .8em; font-size: .8em; line-height: 1.3;
		color: var(--text-secondary, #94a3b8);
		background: color-mix(in srgb, var(--tt-hl) 12%, transparent); border-radius: 999px;
	}
	.tt-heart { margin-top: auto; padding-top: .3em; font-size: 1.1em; color: var(--tt-hl); }

	/* Carrossel: o card do meio é maior e brilha; os vizinhos recuam */
	.tt-carousel { position: relative; }
	.tt-track {
		display: flex; align-items: stretch; gap: var(--tt-gap); overflow-x: auto; padding: 1.1em 0 1em;
		scroll-snap-type: x mandatory; scrollbar-width: none; overscroll-behavior-x: contain;
	}
	.tt-track::-webkit-scrollbar { display: none; }
	/* espaçadores: deixam o primeiro e o último card chegarem ao centro */
	.tt-track::before, .tt-track::after { content: ''; flex: 0 0 calc(50cqw - var(--tt-w) / 2 - var(--tt-gap)); }
	.tt-slide {
		flex: 0 0 var(--tt-w); scroll-snap-align: center;
		transform: scale(.82); opacity: .5; filter: saturate(.7);
		transition: transform .45s cubic-bezier(.2,.8,.2,1), opacity .45s ease, filter .45s ease;
	}
	.tt-slide.is-active { transform: scale(1.04); opacity: 1; filter: none; }
	.tt-slide.is-active .tt-card {
		border-color: var(--tt-hl);
		box-shadow: 0 0 0 1px color-mix(in srgb, var(--tt-hl) 40%, transparent), 0 .9em 2.2em -.6em color-mix(in srgb, var(--tt-hl) 70%, transparent);
	}
	a.tt-card:hover { border-color: var(--tt-hl); }

	.tt-nav {
		position: absolute; top: 46%; transform: translateY(-50%); z-index: 2;
		width: 2.1em; height: 2.1em; line-height: 1; font-size: 1.3em; cursor: pointer;
		display: grid; place-items: center; color: #fff;
		background: color-mix(in srgb, var(--tt-hl) 55%, #000); border: 0; border-radius: 50%;
		box-shadow: 0 .2em .8em rgba(0,0,0,.4); transition: transform .2s ease, background .2s ease;
	}
	.tt-nav:hover { background: var(--tt-hl); transform: translateY(-50%) scale(1.1); }
	.tt-nav--prev { left: .2em; }
	.tt-nav--next { right: .2em; }

	.tt-dots { display: flex; flex-wrap: wrap; justify-content: center; gap: .45em; }
	.tt-dot {
		width: .55em; height: .55em; padding: 0; border: 0; cursor: pointer; border-radius: 999px;
		background: color-mix(in srgb, var(--tt-hl) 30%, transparent); transition: width .3s ease, background .3s ease;
	}
	.tt-dot.is-active { width: 1.8em; background: var(--tt-hl); }

	/* Grade */
	.tt-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 12em), 1fr)); gap: .9em; padding-top: .6em; }

	@media (prefers-reduced-motion: reduce) {
		.tt-slide, .tt-dot, .tt-nav { transition: none; }
	}
</style>
