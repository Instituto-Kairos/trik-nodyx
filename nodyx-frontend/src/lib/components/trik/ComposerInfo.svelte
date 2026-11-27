<script lang="ts">
	/**
	 * Faixa abaixo do editor de posts:
	 *  - contador de caracteres, em qualquer fórum (vale xp ou não);
	 *  - em tópico de XP (trik), prévia ao vivo do que a cena renderia —
	 *    POST /api/v1/trik/scene-preview, mesmo cálculo do servidor, sem gravar.
	 */
	import { REJECTION_MESSAGES } from '$lib/trik/sceneMarks';

	interface Props {
		html:       string;
		token?:     string | null;
		threadId?:  string | null;
		postId?:    string | null;
		xpEnabled?: boolean;
		/** Narrador: cena de #lore não exige estrutura, então não dá pra filtrar localmente. */
		isNarrator?: boolean;
	}
	let { html, token = null, threadId = null, postId = null, xpEnabled = false, isNarrator = false }: Props = $props();

	// Mesma conversão do stripTags do servidor (sceneParser.ts): <br> e fim de
	// parágrafo viram quebra de linha antes de tirar as tags.
	function plainText(h: string): string {
		const withBreaks = h.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>\s*<p[^>]*>/gi, '\n');
		const el = document.createElement('textarea');
		el.innerHTML = withBreaks.replace(/<[^>]*>/g, '');
		return el.value.trim();
	}

	const chars = $derived(typeof document === 'undefined' ? 0 : plainText(html ?? '').length);

	type Preview = {
		xpThread: boolean; type: 'scene' | 'au' | 'narrator' | null; structure: boolean; cenaChars: number;
		candidates: { name: string; nameFound: boolean; signatureFound: boolean }[];
		character: string | null; problem: string | null; xp: number; baseXp: number; permitMultiplier: number;
		unknownTag: { activity: string; name: string } | null;
		training: null | { activity: string; target: string; units: number; rawUnits: number; capTotal: number;
			usedToday: number; outcome: string; multiplier: number; gameDate: string | null };
	};

	// ── Alívio de carga ──────────────────────────────────────────────────
	//  1. espera 1.5 s sem digitar antes de perguntar ao servidor;
	//  2. o que dá pra saber aqui (sem estrutura, cena < 500) não vai ao servidor;
	//  3. mesmo conteúdo já consultado não é enviado de novo;
	//  4. requisição anterior em voo é cancelada quando chega uma nova;
	//  5. aba escondida não consulta;
	//  6. 429 do servidor (30/min por usuário) pausa as consultas pelo Retry-After.
	const DEBOUNCE_MS = 1500;
	// Mesmo separador do sceneParser.ts do core.
	const SCENE_SEPARATOR = /(?:<p[^>]*>\s*<\/p>\s*){2,}|(?:<br\s*\/?>\s*){3,}/i;

	let preview = $state<Preview | null>(null);
	let loading = $state(false);
	let lastSent = '';
	let pausedUntil = 0;
	let inflight: AbortController | null = null;

	function localPreview(problem: string, cenaChars = 0): Preview {
		return {
			xpThread: true, type: 'scene', structure: problem !== 'no_structure', cenaChars,
			candidates: [], character: null, problem, xp: 0, baseXp: 0, permitMultiplier: 1,
			unknownTag: null, training: null,
		};
	}

	$effect(() => {
		const content = html ?? '';
		if (!xpEnabled || !threadId || !token) { preview = null; return; }
		if (plainText(content).length === 0) { preview = null; lastSent = ''; return; }

		if (!isNarrator) {
			const parts = content.split(SCENE_SEPARATOR);
			if (parts.length < 2) { preview = localPreview('no_structure'); return; }
			const cena = plainText(parts[1]).length;
			if (cena < 500) { preview = localPreview('below_minimum', cena); return; }
		}
		if (content === lastSent) return;

		loading = true;
		const timer = setTimeout(async () => {
			if (document.hidden || Date.now() < pausedUntil) { loading = false; return; }
			inflight?.abort();
			const ctrl = new AbortController();
			inflight = ctrl;
			try {
				const res = await fetch('/api/v1/trik/scene-preview', {
					method: 'POST',
					signal: ctrl.signal,
					headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
					body: JSON.stringify({ thread_id: threadId, content, ...(postId ? { post_id: postId } : {}) }),
				});
				if (res.status === 429) {
					pausedUntil = Date.now() + (Number(res.headers.get('Retry-After')) || 60) * 1000;
					return;
				}
				lastSent = content;
				preview = res.ok ? await res.json() : null;
			} catch (e) {
				if ((e as Error).name !== 'AbortError') preview = null;
			} finally {
				if (inflight === ctrl) { inflight = null; loading = false; }
			}
		}, DEBOUNCE_MS);
		return () => clearTimeout(timer);
	});

	const problemText = (p: string) =>
		p === 'ambiguous'
			? 'Mais de um personagem seu bate com esse cabeçalho, nenhum seria creditado.'
			: REJECTION_MESSAGES[p] ?? p;

	const fmt = (n: number) => n.toLocaleString('pt-BR');
	const OUTCOME: Record<string, string> = {
		penalized: 'penalizado pelo clima', forbidden: 'proibido pelo clima (alerta vermelho)', zero: 'sem efeito pelo clima',
	};
</script>

<div class="composer-info" aria-live="polite">
	<span class="count">{fmt(chars)} caracteres</span>

	{#if xpEnabled && threadId}
		{#if preview?.structure}
			<span class="sep">·</span><span>cena: {fmt(preview.cenaChars)}</span>
			{#if preview.cenaChars < 500 && preview.type !== null}
				<span class="warn">(faltam {fmt(500 - preview.cenaChars)} para o mínimo de 500)</span>
			{:else if preview.cenaChars > 800 && preview.type !== 'narrator'}
				<span class="ok">(1.8×)</span>
			{/if}
		{/if}

		{#if loading && !preview}
			<span class="sep">·</span><span class="muted">calculando…</span>
		{:else if preview}
			{#if preview.problem}
				<div class="line warn">⚠️ {problemText(preview.problem)}</div>
			{:else if preview.type === 'narrator'}
				<div class="line ok">📜 Cena de narrador · ≈ {preview.xp} XP de narrador</div>
			{:else}
				<div class="line ok">
					✅ {preview.character}{preview.type === 'au' ? ' (AU)' : ''} · ≈ {preview.xp} XP
					{#if preview.permitMultiplier !== 1}<span class="muted">(passe {preview.permitMultiplier}×)</span>{/if}
				</div>
			{/if}

			{#if preview.problem === 'no_match' || preview.problem === 'ambiguous'}
				{#each preview.candidates as c (c.name)}
					<div class="line muted">
						{c.name}: nome {c.nameFound ? '✓' : '✗'} · assinatura {c.signatureFound ? '✓' : '✗'}
					</div>
				{/each}
			{/if}

			{#if preview.unknownTag}
				<div class="line warn">
					#{preview.unknownTag.activity} #{preview.unknownTag.name}: não existe no catálogo, conta como cena normal.
				</div>
			{/if}

			{#if preview.training}
				{@const t = preview.training}
				<div class="line">
					{t.activity === 'treino' ? '🗡️' : '📚'} {t.target}: +{t.units} pontos
					<span class="muted">
						(teto do dia {t.usedToday + t.rawUnits}/{t.capTotal}{t.gameDate ? ` · ${t.gameDate}` : ''}{t.multiplier !== 1 ? ` · ${t.multiplier}×` : ''})
					</span>
					{#if OUTCOME[t.outcome]}<span class="warn">· {OUTCOME[t.outcome]}</span>{/if}
				</div>
			{/if}
			<div class="line muted">Estimativa: o valor final é calculado ao enviar.</div>
		{/if}
	{/if}
</div>

<style>
	.composer-info { font-size: 0.75rem; color: #9ca3af; padding: 0.25rem 0; line-height: 1.5; }
	.count { font-variant-numeric: tabular-nums; }
	.sep { margin: 0 0.35rem; color: #4b5563; }
	.line { margin-top: 0.15rem; }
	.muted { color: #6b7280; }
	.ok { color: #34d399; }
	.warn { color: #fbbf24; }
</style>
