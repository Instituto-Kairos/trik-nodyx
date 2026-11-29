<script lang="ts">
	// Módulo RPG (trik) — versão da ficha completa pro PDF ("Baixar PDF" →
	// window.print). Invisível na tela; na impressão é a única coisa que sai.
	// Página 1 é a ficha; maestrias e matérias vão numa folha auxiliar. Na hora
	// de imprimir (botão ou Ctrl+P), fitOnePage encolhe um pouco a página 1 se
	// precisar.
	// De propósito sem "Últimas cenas" nem XP bonificado: o arquivo pode ir
	// pro jogador.
	import { fitOnePage } from '$lib/trik/fitPage';
	import { describeEffect, type TrikEffect, type CatalogItem } from '$lib/trik/effects';

	interface Props {
		sheet: Record<string, any>;
		weapons?: CatalogItem[];
		knowledges?: CatalogItem[];
	}
	let { sheet, weapons = [], knowledges = [] }: Props = $props();

	interface Entry {
		label: string;
		name: string | null;
		detail?: string | null;
		effects?: TrikEffect[];
	}

	let page: HTMLElement;

	const c = $derived(sheet.character as Record<string, any>);
	const progress = $derived(sheet.progress as Record<string, any> | null);

	const fmtDate = (d: string | null | undefined) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '—');
	const fmtNum = (v: unknown) => String(Number(v)).replace('.', ',');
	const describe = (e: TrikEffect) => describeEffect(e, weapons, knowledges);

	const facts = $derived([
		['Pronomes', c.pronouns || '—'],
		['Nascimento', fmtDate(c.birth_date)],
		['Faceclaim', c.faceclaim_name ? `${c.faceclaim_name}${c.faceclaim_birth_date ? ` (${fmtDate(c.faceclaim_birth_date)})` : ''}` : '—'],
		['Dádiva', c.divine_gift || '—']
	]);

	// Estrela de atributos: Princípios (Corpo, Mente, Coração) e Conduta
	// (Presença, Sangue, Propósito) são dois triângulos sobrepostos.
	// ink = cor do texto sobre o círculo.
	const NODES = [
		{ label: 'Corpo', key: 'principles_corpo', x: 366, y: 107, color: '#ffdd4a', ink: '#1f1b2e' },
		{ label: 'Sangue', key: 'conduct_sangue', x: 581, y: 235, color: '#bd0a0a', ink: '#fff' },
		{ label: 'Coração', key: 'principles_coracao', x: 581, y: 483, color: '#ff6464', ink: '#1f1b2e' },
		{ label: 'Propósito', key: 'conduct_proposito', x: 366, y: 591, color: '#2f5bab', ink: '#fff' },
		{ label: 'Mente', key: 'principles_mente', x: 151, y: 483, color: '#659df2', ink: '#1f1b2e' },
		{ label: 'Presença', key: 'conduct_presenca', x: 151, y: 235, color: '#ef7811', ink: '#fff' }
	];
	const TRIANGLES = ['366,107 151,483 581,483', '151,235 581,235 366,591'];

	const pools = $derived(
		progress
			? [
					['Conduta', 'conduct'],
					['Princípios', 'principles'],
					['Preferências', 'preferences'],
					['Aptidão natural', 'natural_aptitudes'],
					['Aptidão adquirida', 'acquired_aptitudes']
				].map(([label, key]) => [label, (progress[`points_${key}`] ?? 0) - (progress[`spent_${key}`] ?? 0)])
			: []
	);

	const entry = (label: string, item: any): Entry => ({
		label,
		name: item?.name ?? null,
		detail: item?.category,
		effects: item?.effects
	});

	const divine = $derived.by(() => {
		const list: Entry[] = [
			entry('Panteão', sheet.pantheon ?? (c.pantheon ? { name: c.pantheon } : null)),
			entry('Divindade', sheet.deity ?? (!sheet.pantheon && c.divine_bond ? { name: c.divine_bond } : null))
		];
		for (const bond of (sheet.extraBonds ?? []) as any[]) {
			if (!bond.pantheon) continue;
			const rank = bond.rank === 'secondary' ? 'secundário' : 'terciário';
			list.push(entry(`Panteão ${rank}`, bond.pantheon));
			if (bond.deity) list.push(entry(`Divindade ${rank.replace(/o$/, 'a')}`, bond.deity));
		}
		return list;
	});

	const blocks = $derived([
		{
			title: 'Aptidões',
			entries: [
				entry('Natural', sheet.slots.naturalAptitudes[0]),
				entry('Natural', sheet.slots.naturalAptitudes[1]),
				entry('Adquirida', sheet.slots.acquiredAptitudes[0]),
				entry('Adquirida', sheet.slots.acquiredAptitudes[1])
			]
		},
		{
			title: 'Preferências e objetivo',
			entries: [
				entry('Preferência', sheet.slots.preferences[0]),
				entry('Preferência', sheet.slots.preferences[1]),
				entry('Objetivo', sheet.slots.goal)
			]
		},
		{ title: 'Vínculo divino', entries: divine }
	]);

	const traitGroups = $derived(
		[
			['disorder', 'Transtornos'],
			['disturbance', 'Distúrbios'],
			['unique_ability', 'Habilidades únicas'],
			['peculiarity', 'Peculiaridades']
		]
			.map(([kind, title]) => ({
				title,
				entries: ((sheet.traits ?? []) as any[])
					.filter((t) => t.kind === kind)
					.map((t): Entry => ({ label: '', name: t.name, detail: t.category, effects: t.effects }))
			}))
			.filter((g) => g.entries.length > 0)
	);
</script>

{#snippet entryList(entries: Entry[])}
	{#each entries as e, i (i)}
		<div class="entry">
			{#if e.label}<span class="label">{e.label}</span>{/if}
			<p class="name" class:empty={!e.name}>
				{e.name ?? '—'}
				{#if e.detail}<small>{e.detail}</small>{/if}
			</p>
			{#if e.effects?.length}
				<ul class="effects">
					{#each e.effects as effect (effect.id)}<li>{describe(effect)}</li>{/each}
				</ul>
			{/if}
		</div>
	{/each}
{/snippet}

<svelte:window onbeforeprint={() => fitOnePage(page)} />

<article id="trik-sheet">
<div bind:this={page}>
	<header>
		<h1>{c.name}</h1>
		<p class="byline">
			<span>Jogador <strong>{sheet.player.name}</strong> (@{sheet.player.username})</span>
			{#if progress}
				<span>Nível <strong>{progress.level}</strong></span>
				<span>
					<strong>{fmtNum(progress.progress_xp)}{sheet.goalXp !== null ? ` / ${sheet.goalXp}` : ''}</strong> XP
					{sheet.goalXp === null ? '(nível máximo)' : ''}
				</span>
			{/if}
		</p>
	</header>

	<div class="overview">
		<div>
			<h2>Atributos</h2>
			<svg class="star" viewBox="91 47 550 604" role="img" aria-label="Atributos do personagem">
				{#each TRIANGLES as points (points)}
					<polygon {points} fill="none" stroke="#8d879e" stroke-width="2" />
				{/each}
				<circle cx="366" cy="360" r="54" fill="#fff" stroke="#8d879e" stroke-width="2" />
				{#each NODES as n (n.key)}
					<circle cx={n.x} cy={n.y} r="58" fill={n.color} />
					<g fill={n.ink} text-anchor="middle">
						<text class="value" x={n.x} y={n.y + 6}>{c[n.key] ?? '—'}</text>
						<text class="node-label" x={n.x} y={n.y + 31}>{n.label}</text>
					</g>
				{/each}
			</svg>
		</div>
		<div>
			<h2>Registro</h2>
			<dl class="facts">
				{#each facts as [label, value] (label)}
					<div>
						<dt>{label}</dt>
						<dd>{value}</dd>
					</div>
				{/each}
			</dl>
			{#if c.ficha_link}
				<p class="link">Ficha original: <a href={c.ficha_link}>{c.ficha_link}</a></p>
			{/if}
			{#if progress}
				<h2>Pontos disponíveis</h2>
				<div class="pools">
					{#each pools as [label, available] (label)}
						<span>{label} <strong>{available}</strong></span>
					{/each}
					<span>Objetivo <strong>{progress.has_goal ? 'desbloqueado' : 'bloqueado'}</strong></span>
				</div>
			{/if}
		</div>
	</div>

	<div class="columns three">
		{#each blocks as block (block.title)}
			<div>
				<h2>{block.title}</h2>
				{@render entryList(block.entries)}
			</div>
		{/each}
	</div>

	{#if traitGroups.length > 0}
		<h2>Desbloqueios</h2>
		<div class="columns four">
			{#each traitGroups as group (group.title)}
				<div>
					<h3>{group.title}</h3>
					{@render entryList(group.entries)}
				</div>
			{/each}
		</div>
	{/if}

</div>

<div class="aux">
	<header class="aux-header">
		<h1>{c.name}</h1>
		<p class="byline"><span>Folha auxiliar · maestrias e matérias</span></p>
	</header>

	<div class="columns two">
		<div>
			<h2>Maestria de armas</h2>
			{#if sheet.mastery.weapons.length > 0}
				<table>
					<thead><tr><th>Arma</th><th>Nível</th><th>Progresso</th></tr></thead>
					<tbody>
						{#each sheet.mastery.weapons as m (m.id)}
							<tr>
								<td>{m.name}{#if m.category}<small>{m.category}</small>{/if}</td>
								<td>{m.level}</td>
								<td>{fmtNum(m.progress)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{:else}
				<p class="empty">Nenhuma ainda.</p>
			{/if}
		</div>
		<div>
			<h2>Matérias</h2>
			{#if sheet.mastery.knowledges.length > 0}
				<table>
					<thead><tr><th>Matéria</th><th>Situação</th><th>Aulas</th></tr></thead>
					<tbody>
						{#each sheet.mastery.knowledges as m (m.id)}
							<tr>
								<td>{m.name}{#if m.category}<small>{m.category}</small>{/if}</td>
								<td>{m.level >= 2 ? 'Concluída' : 'Cursando'}</td>
								<!-- Concluída: o progresso é só a sobra, não o total de aulas. -->
								<td>{m.level >= 2 ? '—' : fmtNum(m.progress)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			{:else}
				<p class="empty">Nenhuma ainda.</p>
			{/if}
		</div>
	</div>
</div>
</article>

<style>
	article {
		--ink: #1f1b2e;
		--soft: #6b657c;
		--line: #ddd8e8;
		--accent: #4b3a86;
		--tint: #f4f2f9;
		/* Fora da tela, mas com layout: o fitOnePage precisa medir a altura. */
		position: absolute;
		top: 0;
		left: -10000px;
		visibility: hidden;
		width: 186mm;
		color: var(--ink);
		font-family: 'Segoe UI', system-ui, sans-serif;
		font-size: 9.5pt;
		line-height: 1.4;
		-webkit-print-color-adjust: exact;
		print-color-adjust: exact;
	}
	article :where(h1, h2, h3, p, dl, dd, ul) {
		margin: 0;
		padding: 0;
	}
	article :is(h1, h2, h3, strong, dd, a, th, td) {
		color: inherit;
	}

	header {
		text-align: center;
		border-bottom: 0.5mm solid var(--ink);
		padding-bottom: 2.5mm;
	}
	h1 {
		font-family: Georgia, 'Times New Roman', serif;
		font-size: 21pt;
		font-weight: 400;
		line-height: 1.2;
	}
	.byline {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 1mm 7mm;
		margin-top: 1mm !important;
		font-size: 8.5pt;
		color: var(--soft);
	}
	.aux {
		break-before: page;
	}
	.aux-header h1 {
		font-size: 15pt;
	}

	.overview {
		display: grid;
		grid-template-columns: 72mm minmax(0, 1fr);
		column-gap: 6mm;
		align-items: start;
	}
	.facts {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 2mm 4mm;
	}
	dt,
	.label,
	th {
		font-size: 7pt;
		font-weight: 600;
		letter-spacing: 0.1em;
		text-transform: uppercase;
		color: var(--soft);
	}
	dd {
		font-weight: 600;
	}
	.link {
		margin-top: 2mm;
		font-size: 8pt;
		color: var(--soft);
		overflow-wrap: anywhere;
	}

	h2 {
		font-family: Georgia, 'Times New Roman', serif;
		font-size: 12pt;
		font-weight: 700;
		color: var(--accent) !important;
		border-bottom: 0.4mm solid var(--accent);
		padding-bottom: 1mm;
		margin: 3.5mm 0 1.5mm;
		break-after: avoid;
	}
	h3 {
		font-size: 9pt;
		font-weight: 700;
		margin-bottom: 1.5mm;
		break-after: avoid;
	}

	.columns {
		display: grid;
		column-gap: 6mm;
		align-items: start;
	}
	.two {
		grid-template-columns: repeat(2, minmax(0, 1fr));
	}
	.three {
		grid-template-columns: repeat(3, minmax(0, 1fr));
	}
	.four {
		grid-template-columns: repeat(4, minmax(0, 1fr));
	}
	.entry,
	tr {
		break-inside: avoid;
	}

	.star {
		display: block;
		width: 100%;
	}
	.star .value {
		font-family: Georgia, serif;
		font-size: 40px;
		font-weight: 700;
	}
	.star .node-label {
		font-size: 17px;
		font-weight: 600;
	}
	.pools {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 1mm 4mm;
		font-size: 8.5pt;
	}

	.entry {
		padding: 1mm 0;
		border-bottom: 0.2mm solid var(--line);
	}
	.name {
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	small {
		margin-left: 1.5mm;
		font-size: 7.5pt;
		font-weight: 400;
		color: var(--soft);
	}
	.effects {
		list-style: none;
	}
	.effects li {
		font-size: 8pt;
		color: var(--soft);
		overflow-wrap: anywhere;
	}
	.effects li::before {
		content: '◆ ';
		font-size: 6pt;
		color: var(--accent);
	}
	.empty {
		font-weight: 400;
		color: var(--soft);
	}

	table {
		width: 100%;
		border-collapse: collapse;
	}
	th,
	td {
		text-align: left;
		vertical-align: top;
		padding: 0.8mm 2mm 0.8mm 0;
		border-bottom: 0.2mm solid var(--line);
	}
	td:not(:first-child) {
		white-space: nowrap;
	}

	@media print {
		@page {
			size: A4;
			margin: 12mm;
		}

		article {
			position: static;
			visibility: visible;
		}

		/* Some com tudo que não é o documento (tela do admin, menus, barras)… */
		:global(body:has(#trik-sheet) *:not(:has(#trik-sheet)):not(#trik-sheet):not(#trik-sheet *)) {
			display: none !important;
		}
		/* …e solta os contêineres em volta, senão o PDF sai cortado numa página só. */
		:global(html:has(#trik-sheet)),
		:global(body:has(#trik-sheet)),
		:global(body:has(#trik-sheet) *:has(#trik-sheet)) {
			display: block !important;
			position: static !important;
			width: auto !important;
			max-width: none !important;
			height: auto !important;
			min-height: 0 !important;
			max-height: none !important;
			overflow: visible !important;
			margin: 0 !important;
			padding: 0 !important;
			transform: none !important;
			background: #fff !important;
		}
	}
</style>
