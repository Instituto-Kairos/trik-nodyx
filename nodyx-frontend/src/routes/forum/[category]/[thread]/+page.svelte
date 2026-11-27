<script lang="ts">
	import GradePicker from '$lib/components/GradePicker.svelte'
	import { scramble } from '$lib/actions/scramble'
	import { renderSpoilers } from '$lib/spoiler'
	import { loadCustomEmojis, renderCustomEmojis, customEmojisStore } from '$lib/customEmojis'
	// Les scrapers OG (Discord, Twitter, Facebook) exigent des URLs absolues
	// et lisent le HTML SSR : l'origin vient de page.url, jamais de window.
	// Les bannières/logos sont stockés en chemins relatifs (/uploads/...).
	function absolutize(url: string | null | undefined, origin: string): string | null {
		if (!url) return null
		if (/^https?:\/\//.test(url)) return url
		return origin + url
	}

	// JSON-LD sûr (texte de membre échappé) : $lib/jsonLd, partagé avec l'accueil et les événements.
	import { jsonLdScript, plainText } from '$lib/jsonLd'

	import { enhance, applyAction } from '$app/forms';
	import { untrack } from 'svelte';
	import { invalidateAll, goto, afterNavigate } from '$app/navigation';
	import ThreadPager from '$lib/components/ThreadPager.svelte';
	import { POSTS_PER_PAGE } from '$lib/forumPagination';
	import { page } from '$app/state';
	import type { PageData } from './$types';
	import ProfileCard from '$lib/components/ProfileCard.svelte';
	import NodyxEditor from '$lib/components/editor/NodyxEditor.svelte';
	import ComposerInfo from '$lib/components/trik/ComposerInfo.svelte';
	import { renderAliasMentions } from '$lib/linkify';
	import PostReactions from '$lib/components/PostReactions.svelte';
	import CollapsiblePost from '$lib/components/CollapsiblePost.svelte';
	import PollCard from '$lib/components/PollCard.svelte';
	import PollCreator from '$lib/components/PollCreator.svelte';
	import { t, locale } from '$lib/i18n';
	import { tagBadgeStyle, tagTextColor } from '$lib/tagStyle';
	import Breadcrumb, { type Crumb } from '$lib/components/Breadcrumb.svelte';
	import { apiFetch } from '$lib/api';
	import { replyCount, isOne } from '$lib/forumCounts';
	import { can, isAdminRole } from '$lib/permissions';
	import { openReport } from '$lib/report';
	import { octoguardMessage } from '$lib/octoguardMessages';
	import HeldBlock from '$lib/components/octoguard/HeldBlock.svelte';
	import NudgeBanner from '$lib/components/octoguard/NudgeBanner.svelte';
	import ShieldBanner from '$lib/components/octoguard/ShieldBanner.svelte';
	import { precheckMessage, type Nudge } from '$lib/octoguard/nudge';
	import LinkCards from '$lib/components/LinkCards.svelte'
	import { mentionChips } from '$lib/actions/mentionChips'
	import { placeChips } from '$lib/actions/placeChips'
	// D40 : réponses réduites à leur carte (le message n'est QUE le lien)
	let soleIds = $state(new Set<string>())
	function setSole(id: string, sole: boolean) {
		if (soleIds.has(id) === sole) return
		const next = new Set(soleIds)
		if (sole) next.add(id); else next.delete(id)
		soleIds = next
	}

	const tFn = $derived($t)

	let { data, form }: { data: PageData; form?: { replyError?: string } | null } = $props();

	// ── Réactivité ────────────────────────────────────────────────────────
	const thread = $derived(data.thread);
	const posts  = $derived(data.posts);

	// Fil d'Ariane : racine → lignée de catégories → sujet courant. La lignée
	// peut avoir n'importe quelle profondeur (`On > EUA > Nova Orleans >
	// Instituto Kairos`), le composant colapse le milieu sur mobile. Le dernier
	// degré, le titre du sujet, n'est pas un lien : on y est déjà.
	const trail  = $derived(((data as any).trail ?? []) as { id: string; name: string; slug: string | null }[]);
	const crumbs = $derived<Crumb[]>([
		{ label: tFn('nav.home'), href: '/' },
		...trail.map(c => ({ label: c.name, href: `/forum/${c.slug ?? c.id}` })),
		{ label: thread.title, href: null },
	]);
	// Image de partage : bannière de l'article (1re image du post) → bannière de
	// communauté → logo → og-image par défaut. Toujours une seule og:image.
	const shareImage = $derived(
		absolutize(
			data.ogImagePath ?? page.data.communityBannerUrl ?? page.data.communityLogoUrl,
			page.url.origin,
		) ?? `${page.url.origin}/og-image.jpg`,
	);
	// post_count compte le message d'ouverture : ce n'est PAS un nombre de
	// réponses. Voir $lib/forumCounts.
	const replies = $derived(replyCount(thread.post_count));

	// ── Référencement (revu le 14/11) ──
	// La description : le début du VRAI message, pas « Discussion par X · 0 réponses ».
	const opening = $derived(posts?.[0] ?? null);
	const seoDescription = $derived(
		plainText(opening?.content, 160)
		|| tFn('seo.desc_thread_fallback', { author: thread.author_username ?? '', name: page.data.communityName ?? 'Nodyx', title: thread.title })
	);
	// Une seule adresse par sujet : sans ?highlight= ni autre paramètre.
	const canonicalUrl = $derived(page.url.origin + page.url.pathname);
	const profileUrl = (u: string | null | undefined) => (u ? `${page.url.origin}/users/${encodeURIComponent(u)}` : undefined);
	// schema.org DiscussionForumPosting : Google EXIGE le texte (`text`), et lit les
	// réponses (`comment`). Avant, ni l'un ni l'autre, et un isPartOf mal typé.
	const seoPosting = $derived({
		'@context': 'https://schema.org',
		'@type': 'DiscussionForumPosting',
		headline: thread.title,
		text: plainText(opening?.content, 5000),
		url: canonicalUrl,
		mainEntityOfPage: canonicalUrl,
		author: { '@type': 'Person', name: thread.author_username, ...(profileUrl(thread.author_username) ? { url: profileUrl(thread.author_username) } : {}) },
		datePublished: thread.created_at,
		dateModified: thread.updated_at ?? thread.created_at,
		...(shareImage ? { image: shareImage } : {}),
		commentCount: replies,
		interactionStatistic: [
			{ '@type': 'InteractionCounter', interactionType: 'https://schema.org/ViewAction', userInteractionCount: thread.views ?? 0 },
			{ '@type': 'InteractionCounter', interactionType: 'https://schema.org/CommentAction', userInteractionCount: replies },
		],
		comment: (posts ?? []).slice(1, 51).map((p: any) => ({
			'@type': 'Comment',
			text: plainText(p.content, 2000),
			datePublished: p.created_at,
			author: { '@type': 'Person', name: p.author_username, ...(profileUrl(p.author_username) ? { url: profileUrl(p.author_username) } : {}) },
		})),
		isPartOf: { '@type': 'WebSite', name: page.data.communityName ?? 'Nodyx', url: page.url.origin + '/' },
	});
	const user   = $derived(data.user);
	// Modérer le contenu (modifier, supprimer, épingler, verrouiller) : permission
	// moderate_content, socle du modérateur + grade (lib/permissions.ts). Mettre
	// en avant sur la vitrine reste réservé aux admins de l'instance.
	const isMod   = $derived(can(user, 'moderate_content'));
	const canAdmin = $derived(isAdminRole(user));
	// Módulo RPG (trik): o toggle de XP por tópico continua só para admin/owner.

	// ── État local ────────────────────────────────────────────────────────
	let replyKey      = $state(0);
	let editingPostId = $state<string | null>(null);
	let editHtml      = $state('');
	let replyHtml     = $state('');
	let deletingPostId = $state<string | null>(null);
	let confirmDeleteThread = $state(false);
	let editingTitle  = $state(false);
	let titleInput    = $state('');
	let submitting    = $state(false);
	// « Tu es sûr ? » (OctoGuard, lot 5) avant de publier une réponse. « Publier
	// quand même » ne vaut que pour le texte annoncé : modifié, il est revérifié.
	let replyNudge = $state<{ n: Nudge; content: string } | null>(null)
	let replyAnyway: string | null = null
	let replyForm = $state<HTMLFormElement | null>(null)

	// ── Sondage du thread ─────────────────────────────────────────────────
	let threadPoll     = $state(untrack(() => data.poll ?? null));
	let showPollCreator = $state(false);

	const canAddPoll = $derived(
		user && !threadPoll && (user.id === thread.author_id || isMod)
	);

	// ── Partage du sujet ──────────────────────────────────────────────────
	// Le bouton existait depuis toujours SANS aucun gestionnaire : une pure
	// décoration. `navigator.share` ouvre la feuille de partage du système,
	// le seul geste qui ait du sens sur un téléphone ; ailleurs elle n'existe
	// pas et on retombe sur le presse-papier.
	let shareState = $state<'idle' | 'copied' | 'failed'>('idle');
	let shareTimer: ReturnType<typeof setTimeout> | null = null;

	function flashShare(next: 'copied' | 'failed') {
		shareState = next;
		if (shareTimer) clearTimeout(shareTimer);
		shareTimer = setTimeout(() => { shareState = 'idle' }, 2500);
	}

	async function shareThread() {
		const url = page.url.href;

		if (typeof navigator !== 'undefined' && navigator.share) {
			try {
				await navigator.share({ title: thread.title, url });
				return;
			} catch (err) {
				// Fermer la feuille de partage n'est pas un échec : on ne
				// bascule PAS sur le presse-papier dans ce cas, sinon annuler
				// un partage copierait quand même le lien dans le dos de
				// l'utilisateur.
				if ((err as Error)?.name === 'AbortError') return;
			}
		}

		try {
			await navigator.clipboard.writeText(url);
			flashShare('copied');
		} catch {
			// Presse-papier refusé (contexte non sécurisé, permission). On le
			// dit plutôt que de laisser le bouton muet, ce qui était justement
			// le défaut d'origine.
			flashShare('failed');
		}
	}

	// ── Lien vers un message précis ───────────────────────────────────────
	// L'ancre #post-… n'existe que sur la page qui porte le message : le lien
	// doit donc embarquer ?page=N, sinon il ouvrirait la page 1 sans rien
	// trouver où sauter.
	let postLinkState = $state<{ id: string; state: 'copied' | 'failed' } | null>(null);
	let postLinkTimer: ReturnType<typeof setTimeout> | null = null;

	async function copyPostLink(postId: string) {
		const query = data.page > 1 ? `?page=${data.page}` : '';
		const url = `${page.url.origin}${page.url.pathname}${query}#post-${postId}`;
		let next: 'copied' | 'failed' = 'copied';
		try {
			await navigator.clipboard.writeText(url);
		} catch {
			next = 'failed';
		}
		postLinkState = { id: postId, state: next };
		if (postLinkTimer) clearTimeout(postLinkTimer);
		postLinkTimer = setTimeout(() => { postLinkState = null }, 2500);
	}

	// ── Fio de cena (módulo RPG trik) ─────────────────────────────────────
	// Dois jogadores podem cenar no mesmo tópico sem estarem juntos : cada
	// resposta pode apontar a mensagem que ela continua. « Responder » numa
	// mensagem arma o vínculo na caixa de resposta ; a API devolve em
	// `post.scene` o breadcrumb (para trás) e as continuações (para frente).
	// Vale para QUALQUER tópico ; só o vocabulário muda : « cena » num tópico
	// marcado para XP, « conversa / resposta » num tópico comum.
	const isScene = $derived(data.xpEnabled === true);
	type SceneRef = { id: string; author_username: string; post_index: number };
	let replyTo = $state<(SceneRef & { excerpt: string }) | null>(null);

	// A página de um post vem do seu rang global, como nas notificações. Na
	// página atual basta a âncora : nada de recarregar.
	function postHref(ref: { id: string; post_index: number }): string {
		const target = Math.floor(ref.post_index / POSTS_PER_PAGE) + 1;
		if (target === data.page) return `#post-${ref.id}`;
		return `${page.url.pathname}${target > 1 ? `?page=${target}` : ''}#post-${ref.id}`;
	}

	function excerptOf(html: string): string {
		const text = html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
		return text.length > 140 ? `${text.slice(0, 140)}…` : text;
	}

	function startReply(post: any, postIndex: number) {
		replyTo = {
			id:              post.id,
			author_username: post.author_username,
			post_index:      postIndex,
			excerpt:         excerptOf(post.content ?? ''),
		};
		document.getElementById('reply-box')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
	}

	// Repli des actions de modération sur mobile : quatre boutons de plus sur
	// une ligne de 375 px reproduiraient l'encombrement qu'on vient d'enlever.
	let showModActions = $state(false);

	// L'équipe change les tags d'un sujet sur place (l'auteur, lui, ne change que le titre)
	// La liste des tags n'est chargée qu'à l'ouverture du panneau : un lecteur
	// ordinaire (la quasi-totalité des vues) ne paie pas cette requête.
	let allTags     = $state<Array<{ id: string; name: string; slug: string; color: string; category_ids?: string[] }> | null>(null);
	let tagsEditing = $state(false);
	let tagsPick    = $state<string[]>([]);
	let tagsBusy    = $state(false);
	let tagsError   = $state<string | null>(null);
	async function openTags() {
		tagsPick = (thread.tags ?? []).map((t: { id: string }) => t.id);
		tagsError = null; tagsEditing = true;
		if (allTags) return;
		try {
			const res = await apiFetch(fetch, '/instance/tags');
			// Só as que valem na categoria do tópico (migration 144)
			allTags = res.ok ? ((await res.json()).tags ?? []).filter((t: { category_ids?: string[] }) =>
				!t.category_ids?.length || t.category_ids.includes(thread.category_id)) : [];
			if (!res.ok) tagsError = tFn('forum.tags_err_load');
		} catch { allTags = []; tagsError = tFn('forum.tags_err_load'); }
	}
	// Cargos que veem o tópico (trik_025): a equipe muda aqui. As opções só são
	// buscadas ao abrir o painel, como os tags.
	let gradeOptions  = $state<Array<{ id: string; name: string; color: string }> | null>(null);
	let gradesEditing = $state(false);
	let gradesPick    = $state<string[]>([]);
	let gradesBusy    = $state(false);
	let gradesError   = $state<string | null>(null);
	async function openGrades() {
		gradesPick = (thread.grades ?? []).map((g: { id: string }) => g.id);
		gradesError = null; gradesEditing = true;
		if (gradeOptions) return;
		try {
			const res = await apiFetch(fetch, `/forums/grade-options?category_id=${thread.category_id}`, {
				headers: data.token ? { Authorization: `Bearer ${data.token}` } : {},
			});
			gradeOptions = res.ok ? ((await res.json()).grades ?? []) : [];
			if (!res.ok) gradesError = tFn('private.err_load');
		} catch { gradeOptions = []; gradesError = tFn('private.err_load'); }
	}

	function togglePick(id: string) {
		if (tagsPick.includes(id)) tagsPick = tagsPick.filter((x) => x !== id);
		else if (tagsPick.length < 5) tagsPick = [...tagsPick, id];
	}

	function startEditTitle() {
		titleInput   = thread.title;
		editingTitle = true;
	}

	function formatDate(iso: string) {
		return new Date(iso).toLocaleDateString([], {
			day: '2-digit', month: 'short', year: 'numeric',
			hour: '2-digit', minute: '2-digit'
		});
	}

	const canEditTitle = $derived(user && (user.id === thread.author_id || isMod));
	function canEdit(post: any)   { return user && (user.id === post.author_id || isMod); }
	function canDelete(post: any) { return user && (user.id === post.author_id || isMod); }
	// Signaler : tout membre connecté, sauf son propre message (le serveur refuse aussi)
	function canReport(post: any) { return !!user && user.id !== post.author_id; }
	let editFailure = $state<string | null>(null)
	let replyFailure = $state<string | null>(null);
	
	// ── Dernier posteur ───────────────────────────────────────────────────
	// Dernier message du SUJET : n'est connu que sur la dernière page.
	const lastPost = $derived(data.page === data.totalPages && posts.length > 0 ? posts[posts.length - 1] : null);
	// Rang global du premier message de la page (numérotation « Réponse #n »).
	const pageOffset = $derived((data.page - 1) * POSTS_PER_PAGE);

	// Changer de page (ou revenir dessus) : on repart du haut du sujet. Le scroll
	// est dans <main>, que SvelteKit ne remet pas à zéro tout seul. Avec une ancre
	// (#post-…), SvelteKit fait déjà le saut : on n'y touche pas.
	afterNavigate(({ to, type }) => {
		if (type === 'enter' || type === 'popstate' || to?.url.hash) return;
		document.getElementById('thread-top')?.scrollIntoView();
	});

	// Emojis da instância (:atalho:) nos posts; carrega uma vez, com cache.
	$effect(() => { loadCustomEmojis() })
</script>

<svelte:head>
	<title>{thread.title} · {page.data.communityName ?? 'Nodyx'}</title>
	<meta name="description" content={seoDescription} />
	<link rel="canonical" href={canonicalUrl} />
	<meta property="og:title"       content="{thread.title} · {page.data.communityName ?? 'Nodyx'}" />
	<meta property="og:description" content={seoDescription} />
	<meta property="og:type"        content="article" />
	<meta property="og:url"         content={canonicalUrl} />
	<meta property="article:published_time" content={thread.created_at} />
	<!-- Pas de og:image:width/height ici : l'image de tête d'un article a des
	     dimensions variables (le pipeline d'upload re-encode/redimensionne).
	     Déclarer une taille fixe fausserait l'aperçu. Les scrapers lisent la
	     vraie taille de l'image. -->
	<meta property="og:image"        content={shareImage} />
	<meta name="twitter:image"       content={shareImage} />
	{@html jsonLdScript(seoPosting)}
</svelte:head>

<div id="thread-top"></div>

<!-- ── En-tête du thread avec avatar créateur ─────────────────────────────── -->
<div class="mb-8">
	<!-- Fil d'Ariane -->
	<!-- Les boutons Partager et Suivre vivaient ici. Partager descend dans la
	     barre d'actions sous la carte, où il est enfin câblé. Suivre est retiré :
	     la fonctionnalité n'existe pas côté nodyx-core (aucune route, aucune
	     table), et un bouton qui ne fait rien ment à l'utilisateur. -->
	<div class="mb-4">
		<Breadcrumb items={crumbs} />
	</div>

	<!-- Carte d'identité du thread avec avatar du créateur -->
	<div class="relative overflow-hidden border border-[color-mix(in_srgb,var(--nx-text)_6%,transparent)] bg-[var(--nx-surface)] p-6">
		<!-- Effet de glow subtil -->
		<div class="absolute top-0 left-0 right-0 h-px bg-gradient-to-r from-transparent via-indigo-500/50 to-transparent"></div>

		<div class="flex items-start gap-3 sm:gap-6">
			<!-- Avatar du créateur (grand cercle) -->
			<div class="relative flex-shrink-0">
				{#if thread.author_avatar}
					<img
						src={thread.author_avatar}
						alt={thread.author_username}
						class="w-12 h-12 sm:w-20 sm:h-20 rounded-full object-cover ring-4 ring-indigo-500/20 shadow-2xl"
					/>
				{:else}
					<div class="w-12 h-12 sm:w-20 sm:h-20 rounded-full bg-gradient-to-br from-indigo-600 to-violet-600
								flex items-center justify-center text-3xl font-bold text-white
								ring-4 ring-indigo-500/20 shadow-2xl">
						{thread.author_username.charAt(0).toUpperCase()}
					</div>
				{/if}
			</div>

			<!-- Infos principales -->
			<div class="flex-1 min-w-0">
				<!-- Badges du thread -->
				<div class="flex flex-wrap items-center gap-2 mb-2">
					{#if thread.is_pinned}
						<span class="inline-flex items-center gap-1 text-xs font-medium text-[var(--nx-header-accent)] bg-[rgb(var(--nx-accent-rgb)/0.1)] border border-indigo-800/50 px-2 py-0.5">
							📌 {tFn('common.pinned')}
						</span>
					{/if}
					{#if thread.is_locked}
						<span class="inline-flex items-center gap-1 text-xs font-medium text-[var(--nx-text-muted)] bg-[var(--nx-surface-raised)] border border-[var(--nx-border)] px-2 py-0.5">
							🔒 {tFn('common.locked')}
						</span>
					{/if}
					{#if thread.is_featured}
						<span class="inline-flex items-center gap-1 text-xs font-medium text-[var(--nx-warn)] bg-[color-mix(in_srgb,var(--nx-warn)_12%,transparent)] border border-[color-mix(in_srgb,var(--nx-warn)_40%,transparent)] px-2 py-0.5">
							⭐ {tFn('common.featured')}
						</span>
					{/if}
					{#if data.xpEnabled}
						<span class="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 bg-emerald-900/30 border border-emerald-800/50 px-2 py-0.5">
							⚔️ XP ativo
						</span>
					{/if}
					{#each (thread.tags ?? []) as tag (tag.id)}
						<!-- Un tag mène aux autres sujets qui le portent, dans cette catégorie -->
						<a href="/forum/{thread.category_slug ?? thread.category_id}?tag={tag.slug}"
							title={tFn('forum.tag_see_all', { name: tag.name })}
							class="inline-flex items-center px-2 py-0.5 text-xs font-medium no-underline hover:brightness-110 transition"
							style={tagBadgeStyle(tag.color)}>
							{tag.name}
						</a>
					{/each}
					{#if (thread.grades ?? []).length}
						<!-- Tópico restrito a cargos (trik_025) -->
						<span class="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 border border-[var(--nx-border)] text-[var(--nx-text-muted)]"
							title={tFn('private.thread_badge_tip')}>
							🔒 {(thread.grades ?? []).map((g: { name: string }) => g.name).join(', ')}
						</span>
					{/if}
					{#if isMod && !gradesEditing}
						<button type="button" onclick={openGrades} class="tags-edit-btn" title={tFn('private.thread_edit_tip')}>
							🔒 {tFn('private.thread_edit')}
						</button>
					{/if}
					{#if isMod && !tagsEditing}
						<button type="button" onclick={openTags} class="tags-edit-btn" title={tFn('forum.tags_edit_tip')}>
							<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" /></svg>
							{(thread.tags ?? []).length ? tFn('forum.tags_edit') : tFn('forum.tags_add')}
						</button>
					{/if}
				</div>

				{#if isMod && tagsEditing}
					<form method="POST" action="?/setTags" class="tags-panel"
						use:enhance={() => { tagsBusy = true; tagsError = null; return async ({ result, update }) => {
							tagsBusy = false;
							if (result.type === 'failure') { tagsError = tFn(String(result.data?.tagsErrorKey ?? 'forum.tags_err_save')); return; }
							await update({ reset: false });
							if (result.type === 'success') tagsEditing = false;
						} }}>
						<div class="tags-panel-head">
							<b id="tags-panel-title">{tFn('forum.tags_panel_title')}</b>
							<span>{tFn('forum.tags_pick_hint', { n: tagsPick.length })}</span>
						</div>
						{#if allTags === null}
							<p class="tags-panel-note" aria-live="polite">{tFn('common.loading')}</p>
						{:else if allTags.length === 0 && !tagsError}
							<p class="tags-panel-note">{tFn('forum.tags_none_yet')}{#if canAdmin} <a href="/admin/tags">{tFn('forum.tags_none_admin')}</a>{/if}</p>
						{:else}
							<div class="tags-panel-list" role="group" aria-labelledby="tags-panel-title">
								{#each allTags as tag (tag.id)}
									{@const on = tagsPick.includes(tag.id)}
									<button type="button" class="tags-pick" style="--tc:{tag.color}; --ink:{tagTextColor(tag.color)}" aria-pressed={on}
										disabled={!on && tagsPick.length >= 5} onclick={() => togglePick(tag.id)}>
										{#if on}<span aria-hidden="true">✓</span>{/if}{tag.name}
									</button>
								{/each}
							</div>
						{/if}
						{#each tagsPick as id (id)}<input type="hidden" name="tag_ids" value={id} />{/each}
						<p class="tags-panel-note">{tFn('forum.tags_panel_note')}</p>
						{#if tagsError}<p class="tags-panel-err" role="alert">{tagsError}</p>{/if}
						<div class="tags-panel-actions">
							<button type="button" class="tags-btn" onclick={() => (tagsEditing = false)}>{tFn('common.cancel')}</button>
							<button type="submit" class="tags-btn tags-btn--primary" disabled={tagsBusy || !allTags || allTags.length === 0}>{tFn('common.save')}</button>
						</div>
					</form>
				{/if}

				{#if isMod && gradesEditing}
					<form method="POST" action="?/setGrades" class="tags-panel"
						use:enhance={() => { gradesBusy = true; gradesError = null; return async ({ result, update }) => {
							gradesBusy = false;
							if (result.type === 'failure') { gradesError = tFn(String(result.data?.gradesErrorKey ?? 'private.err_save')); return; }
							await update({ reset: false });
							if (result.type === 'success') gradesEditing = false;
						} }}>
						{#if gradeOptions === null}
							<p class="tags-panel-note" aria-live="polite">{tFn('common.loading')}</p>
						{:else if gradeOptions.length === 0 && !gradesError}
							<p class="tags-panel-note">{tFn('private.no_grades')}{#if canAdmin} <a href="/admin/grades">{tFn('private.no_grades_admin')}</a>{/if}</p>
						{:else}
							<GradePicker grades={gradeOptions} bind:selected={gradesPick} label={tFn('private.thread_label')} id="thread-grades" />
						{/if}
						{#if gradesError}<p class="tags-panel-err" role="alert">{gradesError}</p>{/if}
						<div class="tags-panel-actions">
							<button type="button" class="tags-btn" onclick={() => (gradesEditing = false)}>{tFn('common.cancel')}</button>
							<button type="submit" class="tags-btn tags-btn--primary" disabled={gradesBusy || !gradeOptions}>{tFn('common.save')}</button>
						</div>
					</form>
				{/if}

				<!-- Titre avec édition -->
				{#if editingTitle}
					<form method="POST" action="?/editTitle"
						use:enhance={() => {
							return async ({ update }) => {
								editingTitle = false;
								await update({ reset: false });
							}
						}}
						class="flex items-center gap-2 mt-1"
					>
						<input
							type="text"
							name="title"
							bind:value={titleInput}
							maxlength="300"
							required
							class="flex-1 bg-[var(--nx-surface-raised)] border border-indigo-600 px-3 py-2 text-[var(--nx-text)] text-xl font-bold focus:outline-none focus:border-indigo-400"
						/>
						<button type="submit"
							class="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-sm font-semibold text-white transition-colors">
							{tFn('common.save')}
						</button>
						<button type="button" onclick={() => editingTitle = false}
							class="px-4 py-2 bg-[var(--nx-border)] hover:bg-[var(--nx-border)] text-sm text-[var(--nx-text)] transition-colors">
							{tFn('common.cancel')}
						</button>
					</form>
				{:else}
					<div class="flex items-start gap-2 group/title">
						<h1 class="text-xl sm:text-3xl font-bold text-[var(--nx-text)] leading-tight">{thread.title}</h1>
						{#if canEditTitle}
							<button
								type="button"
								onclick={startEditTitle}
								class="opacity-0 group-hover/title:opacity-100 transition-opacity mt-1 p-1.5 text-[var(--nx-text-muted)] hover:text-[var(--nx-text)] hover:bg-[var(--nx-surface-raised)]"
								title={tFn('forum.edit_title')}
							>
								<svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
									<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
									<path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
								</svg>
							</button>
						{/if}
					</div>
				{/if}

				<!-- Métadonnées enrichies -->
				<div class="mt-3 flex flex-wrap items-center gap-4 text-sm">
					<!-- Auteur et date -->
					<div class="flex items-center gap-1.5 text-[var(--nx-text-muted)]">
						<svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
							<path stroke-linecap="round" stroke-linejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
						</svg>
						<span class="font-medium text-[var(--nx-text)]">{thread.author_username}</span>
						<span class="text-[var(--nx-text-muted)]">·</span>
						<span>{formatDate(thread.created_at)}</span>
					</div>

					<!-- Statistiques -->
					<!-- `flex-wrap` : sans lui les trois encarts (vues, reponses,
					     dernier posteur) tiennent sur une seule ligne quoi qu'il arrive,
					     et le troisieme se fait couper au bord de l'ecran sur un
					     telephone. Le conteneur PARENT en avait un, pas celui-ci. -->
					<div class="flex flex-wrap items-center gap-3">
						<!-- Vues -->
						<div class="flex items-center gap-1.5 text-[var(--nx-text-muted)] bg-[var(--nx-surface-raised)]/60 px-3 py-1 border border-[var(--nx-border)]">
							<svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
								<path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
								<path stroke-linecap="round" stroke-linejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
							</svg>
							<span class="font-medium text-[var(--nx-text)]">{thread.views}</span>
							<span class="text-[var(--nx-text-muted)] text-xs">{tFn(isOne(thread.views ?? 0, $locale) ? 'forum.views_one' : 'forum.views')}</span>
						</div>

						<!-- Réponses -->
						<div class="flex items-center gap-1.5 text-[var(--nx-text-muted)] bg-[var(--nx-surface-raised)]/60 px-3 py-1 border border-[var(--nx-border)]">
							<svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
								<path stroke-linecap="round" stroke-linejoin="round" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
							</svg>
							<span class="font-medium text-[var(--nx-text)]">{replies}</span>
							<span class="text-[var(--nx-text-muted)] text-xs">{tFn(isOne(replies, $locale) ? 'forum.replies_one' : 'forum.replies_label')}</span>
						</div>

						<!-- Dernier posteur (si existe) -->
						{#if lastPost && lastPost.author_username !== thread.author_username}
							<div class="flex items-center gap-1.5 text-[var(--nx-text-muted)] bg-[var(--nx-surface-raised)]/60 px-3 py-1 border border-[var(--nx-border)]">
								<svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
									<path stroke-linecap="round" stroke-linejoin="round" d="M17 8h2a2 2 0 012 2v6a2 2 0 01-2 2h-2v4l-4-4H9a1.994 1.994 0 01-1.414-.586m0 0L11 14h4a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2v4l.586-.586z" />
								</svg>
								<span class="text-xs text-[var(--nx-text-muted)]">{tFn('forum.last_poster')}</span>
								<div class="flex items-center gap-1">
									{#if lastPost.author_avatar}
										<img src={lastPost.author_avatar} alt="" class="w-5 h-5 rounded-full object-cover ring-1 ring-indigo-500/30" />
									{:else}
										<div class="w-5 h-5 rounded-full bg-indigo-700 flex items-center justify-center text-[8px] font-bold text-white">
											{lastPost.author_username.charAt(0).toUpperCase()}
										</div>
									{/if}
									<span class="font-medium text-[var(--nx-text)] text-xs">{lastPost.author_username}</span>
								</div>
							</div>
						{/if}
					</div>
				</div>
			</div>
		</div>
	</div>

	<!-- ── Barre d'actions du sujet ──────────────────────────────────────────── -->
	<!-- Ces boutons formaient une TROISIÈME colonne dans la ligne du titre, en
	     `flex-shrink-0` et sans `flex-wrap` : sur un écran de 375 px, l'avatar
	     et cette colonne ne laissaient qu'environ 215 px au titre. Descendus ici,
	     ils ont leur propre ligne et le titre reprend toute la largeur.
	     Les deux zones restent séparées à dessein : coller « Supprimer » contre
	     « Ajouter un sondage » fabrique le mauvais clic sur l'action la moins
	     réversible de la page. -->
	<div class="mt-3 flex flex-wrap items-center justify-between gap-2">

		<!-- Ce que le lecteur et l'auteur peuvent faire -->
		<div class="flex flex-wrap items-center gap-2">
			<button type="button" onclick={shareThread}
				class="inline-flex items-center gap-2 px-3 py-1.5 border border-[var(--nx-border)] text-xs font-medium text-[var(--nx-text-muted)] hover:text-[var(--nx-header-accent)] hover:border-indigo-700 transition-colors">
				<svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
					<path stroke-linecap="round" stroke-linejoin="round" d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
				</svg>
				{tFn('forum.action_share')}
			</button>

			{#if shareState !== 'idle'}
				<span role="status" class="text-xs {shareState === 'copied' ? 'text-[var(--nx-header-accent)]' : 'text-[var(--nx-warn)]'}">
					{shareState === 'copied' ? tFn('forum.share_copied') : tFn('forum.share_failed')}
				</span>
			{/if}

			{#if canAddPoll}
				<button type="button" onclick={() => showPollCreator = true}
					class="inline-flex items-center gap-2 px-3 py-1.5 border border-dashed border-[var(--nx-border)] text-xs font-medium text-[var(--nx-text-muted)] hover:text-[var(--nx-header-accent)] hover:border-indigo-700 transition-colors">
					<span>📊</span>
					{tFn('forum.add_poll_thread')}
				</button>
			{/if}
		</div>

		<!-- Ce que seule la modération peut faire -->
		{#if isMod}
			<div class="w-full sm:w-auto">
				<!-- Sur mobile les quatre actions sont repliées : les remettre en
				     ligne sur 375 px reproduirait l'encombrement qu'on vient d'ôter. -->
				<button type="button" onclick={() => showModActions = !showModActions}
					aria-expanded={showModActions}
					class="sm:hidden inline-flex items-center gap-2 px-3 py-1.5 border border-[var(--nx-border)] text-xs font-medium text-[var(--nx-text-muted)] hover:text-[var(--nx-text)] transition-colors">
					<svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
						<path stroke-linecap="round" stroke-linejoin="round" d="M12 3l7 4v5c0 4.418-2.867 7.75-7 9-4.133-1.25-7-4.582-7-9V7l7-4z" />
					</svg>
					{tFn('forum.moderate')}
				</button>

				<div class="{showModActions ? 'flex' : 'hidden'} sm:flex flex-wrap items-center gap-2 mt-2 sm:mt-0">
					{#if canAdmin}
					<!-- Edição de título + tags (trik) : tela própria, admin-only -->
					<a href="/forum/{thread.category_slug ?? thread.category_id}/{thread.slug ?? thread.id}/edit"
						class="px-3 py-1.5 border border-gray-700 text-xs font-medium text-gray-400 hover:text-indigo-400 hover:border-indigo-700 transition-colors">
						✎ Editar
					</a>
					{/if}

					<!-- Épingler/Désépingler -->
					<form method="POST" action="?/pinThread" use:enhance={() => {
						return async ({ update }) => { await update({ reset: false }) }
					}}>
						<input type="hidden" name="is_pinned" value={!thread.is_pinned} />
						<button type="submit"
							class="px-3 py-1.5 border text-xs font-medium transition-colors
							{thread.is_pinned
								? 'border-indigo-700 text-[var(--nx-header-accent)] bg-[rgb(var(--nx-accent-rgb)/0.08)] hover:bg-[rgb(var(--nx-accent-rgb)/0.14)]'
								: 'border-[var(--nx-border)] text-[var(--nx-text-muted)] hover:text-[var(--nx-header-accent)] hover:border-indigo-700'}">
							{thread.is_pinned ? tFn('forum.unpin') : tFn('forum.pin')}
						</button>
					</form>

					<!-- Verrouiller/Déverrouiller -->
					<form method="POST" action="?/lockThread" use:enhance={() => {
						return async ({ update }) => { await update({ reset: false }) }
					}}>
						<input type="hidden" name="is_locked" value={!thread.is_locked} />
						<button type="submit"
							class="px-3 py-1.5 border text-xs font-medium transition-colors
							{thread.is_locked
								? 'border-[color-mix(in_srgb,var(--nx-warn)_40%,transparent)] text-[var(--nx-warn)] bg-[color-mix(in_srgb,var(--nx-warn)_10%,transparent)] hover:bg-[color-mix(in_srgb,var(--nx-warn)_15%,transparent)]'
								: 'border-[var(--nx-border)] text-[var(--nx-text-muted)] hover:text-[var(--nx-warn)] hover:border-[color-mix(in_srgb,var(--nx-warn)_40%,transparent)]'}">
							{thread.is_locked ? tFn('forum.unlock') : tFn('forum.lock')}
						</button>
					</form>

					<!-- Promouvoir / rétrograder : vitrine publique, admins seulement -->
					{#if canAdmin}
					<form method="POST" action="?/featureThread" use:enhance={() => {
						return async ({ update }) => { await update({ reset: false }) }
					}}>
						<input type="hidden" name="is_featured" value={!thread.is_featured} />
						<button type="submit"
							class="px-3 py-1.5 border text-xs font-medium transition-colors
							{thread.is_featured
								? 'border-[color-mix(in_srgb,var(--nx-warn)_40%,transparent)] text-[var(--nx-warn)] bg-[color-mix(in_srgb,var(--nx-warn)_10%,transparent)] hover:bg-[color-mix(in_srgb,var(--nx-warn)_15%,transparent)]'
								: 'border-[var(--nx-border)] text-[var(--nx-text-muted)] hover:text-[var(--nx-warn)] hover:border-[color-mix(in_srgb,var(--nx-warn)_40%,transparent)]'}">
							{thread.is_featured ? tFn('forum.unfeature') : tFn('forum.feature')}
						</button>
					</form>
					{/if}

					<!-- Módulo RPG (trik) : elegibilidade de XP — admin-only, mesmo
					     guard do servidor (isAdmin em routes/forums.ts, exposto aqui como canAdmin), por isso o
					     if aninhado em vez de reusar o isMod do bloco inteiro. -->
					{#if canAdmin}
						<form method="POST" action="?/toggleXp" use:enhance={() => {
							return async ({ update }) => { await update({ reset: false }) }
						}}>
							<input type="hidden" name="is_xp_enabled" value={!data.xpEnabled} />
							<button type="submit"
								class="px-3 py-1.5 border text-xs font-medium transition-colors
								{data.xpEnabled
									? 'border-emerald-700 text-emerald-400 bg-emerald-900/20 hover:bg-emerald-900/40'
									: 'border-gray-700 text-gray-400 hover:text-emerald-400 hover:border-emerald-700'}">
								{data.xpEnabled ? 'Desativar XP' : 'Ativar XP'}
							</button>
						</form>
						{#if data.trikRegion}
							<form method="POST" action="?/setTrikRegion" use:enhance={() => {
								return async ({ update }) => { await update({ reset: false }) }
							}}>
								<input type="hidden" name="threadId" value={thread.id} />
								<select name="locationId"
									onchange={(e) => e.currentTarget.form?.requestSubmit()}
									aria-label="Região do tópico (clima)"
									title="Região do tópico: define clima, horário e alertas das cenas"
									class="px-2 py-1.5 border border-gray-700 bg-gray-900 text-xs text-gray-300">
									<option value="" selected={!data.trikRegion.locationId}>🌦️ Sem região</option>
									{#each data.trikRegion.locations as loc (loc.id)}
										<option value={loc.id} selected={loc.id === data.trikRegion.locationId}>🌦️ {loc.name}</option>
									{/each}
								</select>
							</form>
						{/if}
					{/if}

					<!-- Supprimer le thread -->
					{#if !confirmDeleteThread}
						<button type="button"
							onclick={() => confirmDeleteThread = true}
							class="px-3 py-1.5 border border-[color-mix(in_srgb,var(--nx-bad)_40%,transparent)] text-xs font-medium text-[var(--nx-bad)] hover:bg-[color-mix(in_srgb,var(--nx-bad)_10%,transparent)] transition-colors">
							🗑 {tFn('common.delete')}
						</button>
					{:else}
						<div class="inline-flex items-center gap-2">
							<span class="text-xs text-[var(--nx-bad)]">{tFn('forum.confirm')}</span>
							<form method="POST" action="?/deleteThread"
								use:enhance={() => async ({ result }) => {
									// Invalide TOUS les caches de chargement (home, catégorie...)
									// pour que le thread supprimé disparaisse sans refresh manuel.
									if (result.type === 'redirect') await goto(result.location, { invalidateAll: true });
									else { await applyAction(result); await invalidateAll(); }
								}}>
								<button type="submit" class="px-2 py-1 bg-red-700 hover:bg-red-600 text-xs text-white font-medium">
									{tFn('forum.delete_confirm_yes')}
								</button>
							</form>
							<button type="button" onclick={() => confirmDeleteThread = false}
								class="px-2 py-1 bg-[var(--nx-border)] text-xs text-[var(--nx-text)] hover:bg-[var(--nx-border)]">
								{tFn('common.cancel')}
							</button>
						</div>
					{/if}
				</div>
			</div>
		{/if}
	</div>
</div>

<!-- ── Sondage du thread ────────────────────────────────────────────────────── -->
{#if threadPoll}
	<div class="mb-6">
		<PollCard
			pollId={threadPoll.id}
			inline={false}
			token={data.token}
			socket={null}
		/>
	</div>
{/if}
<!-- Le bouton « Ajouter un sondage » vivait ici ; il a rejoint la barre
     d'actions sous l'en-tête, avec les autres gestes de l'auteur. -->

{#if showPollCreator}
	<PollCreator
		token={data.token}
		channelId={null}
		threadId={thread.id}
		onCreated={(poll) => { threadPoll = poll; showPollCreator = false; }}
		onClose={() => showPollCreator = false}
	/>
{/if}

<!-- ── Liste des posts (inchangée, mais on peut ajouter des séparateurs visuels) ── -->
<div class="mt-6">
	<ThreadPager page={data.page} totalPages={data.totalPages} position="top" />
</div>

<div class="space-y-4 mt-2">
	{#each posts as post, index (post.id)}
		<!-- Séparateur visuel pour les réponses (tout sauf le tout premier message du sujet) -->
		{#if pageOffset + index > 0}
			<div class="relative flex justify-center my-2">
				<div class="absolute inset-0 flex items-center">
					<div class="w-full border-t border-[var(--nx-border)]"></div>
				</div>
				<div class="relative bg-[var(--nx-surface)] px-4 text-xs text-[var(--nx-text-muted)]">
					{tFn('forum.reply_number', { n: String(pageOffset + index + 1) })}
				</div>
			</div>
		{/if}

		<article id="post-{post.id}" data-mention-scope class="scroll-mt-4 flex flex-col sm:flex-row gap-4 border border-[color-mix(in_srgb,var(--nx-text)_6%,transparent)] bg-[var(--nx-surface)]/60 p-4 hover:border-indigo-900/50 transition-colors duration-200">
			<!-- Profil auteur -->
			<ProfileCard
				username={post.author_username}
				avatarUrl={post.author_avatar ?? undefined}
				nameColor={post.author_name_color ?? null}
				nameGlow={post.author_name_glow ?? null}
				nameGlowIntensity={post.author_name_glow_intensity ?? null}
				nameAnimation={post.author_name_animation ?? null}
				nameFontFamily={post.author_name_font_family ?? null}
				nameFontUrl={post.author_name_font_url ?? null}
				points={post.author_points}
				tags={post.author_tags ?? []}
				memberSince={post.author_member_since}
				grade={post.author_grade_name ? { name: post.author_grade_name, color: post.author_grade_color ?? '#99AAB5' } : null}
				grades={post.author_grades}
				variant="forum"
			/>

			<!-- Contenu du post -->
			<div class="flex-1 min-w-0">
				<!-- Fio de cena : de onde esta mensagem vem (mais antiga → mais próxima) -->
				{#if post.scene?.chain?.length}
					<nav aria-label={isScene ? tFn('forum.scene_trail') : tFn('forum.thread_trail')} class="mb-2 flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs text-gray-500">
						<span aria-hidden="true">{isScene ? '🎭' : '💬'}</span>
						{#each post.scene.chain as ref, i (ref.id)}
							{#if i === 1 && post.scene.chain_length > post.scene.chain.length}
								<span title={isScene
									? tFn('forum.scene_trail_omitted', { n: String(post.scene.chain_length - post.scene.chain.length) })
									: tFn('forum.thread_trail_omitted', { n: String(post.scene.chain_length - post.scene.chain.length) })}>…</span>
								<span aria-hidden="true" class="text-gray-700">›</span>
							{/if}
							<a href={postHref(ref)} class="hover:text-indigo-400 transition-colors">#{ref.post_index + 1} @{ref.author_username}</a>
							<span aria-hidden="true" class="text-gray-700">›</span>
						{/each}
						<span class="text-gray-400">#{pageOffset + index + 1}</span>
					</nav>
				{/if}

				<!-- Méta + actions -->
				<!-- Mobile : ações em cima, data/editado/número embaixo. sm+ : uma linha só -->
				<div class="flex flex-col-reverse gap-1 mb-3 sm:flex-row sm:items-center sm:justify-between sm:gap-2">
					<div class="flex flex-wrap items-center gap-2">
						<span class="text-xs text-[var(--nx-text-muted)]">{formatDate(post.created_at)}</span>
						{#if post.is_edited}
							<span class="text-xs text-[var(--nx-text-muted)] italic">{tFn('forum.edited')}</span>
						{/if}
						
						<!-- Numéro de post pour référence (rang global, pas celui de la page) -->
						<a href="#post-{post.id}" class="text-xs text-[var(--nx-text-muted)] hover:text-[var(--nx-header-accent)] ml-2">#{pageOffset + index + 1}</a>
					</div>

					<div class="flex flex-wrap items-center gap-1 pb-2 border-b border-gray-800/60 sm:pb-0 sm:border-0">
						<!-- Continuar a cena a partir desta mensagem -->
						{#if user && !thread.is_locked}
							<button type="button"
								onclick={() => startReply(post, pageOffset + index)}
								class="px-2.5 py-1.5 sm:px-2 sm:py-1 bg-gray-800/40 sm:bg-transparent text-xs text-gray-400 sm:text-gray-500 hover:text-indigo-400 hover:bg-indigo-900/20 transition-colors"
								title={isScene ? tFn('forum.scene_reply_title') : tFn('forum.thread_reply_title')}
								aria-label={isScene ? tFn('forum.scene_reply_title') : tFn('forum.thread_reply_title')}>
								↩ {tFn('forum.scene_reply')}
							</button>
						{/if}

						<!-- Lien vers ce message (visible de tous) -->
						{#if postLinkState && postLinkState.id === post.id}
							<span role="status" class="text-xs {postLinkState.state === 'copied' ? 'text-indigo-400' : 'text-amber-400'}">
								{postLinkState.state === 'copied' ? tFn('forum.share_copied') : tFn('forum.share_failed')}
							</span>
						{/if}
						<button type="button"
							onclick={() => copyPostLink(post.id)}
							class="px-2.5 py-1.5 sm:px-2 sm:py-1 bg-gray-800/40 sm:bg-transparent text-xs text-gray-400 sm:text-gray-500 hover:text-indigo-400 hover:bg-indigo-900/20 transition-colors"
							title={tFn('forum.copy_post_link_title')}
							aria-label={tFn('forum.copy_post_link_title')}>
							🔗 <span>{tFn('forum.copy_post_link')}</span>
						</button>

						<!-- Signaler (upstream) -->
						{#if canReport(post)}
							<button type="button"
								onclick={() => openReport({ type: 'post', id: post.id, label: tFn('report.label_post', { name: post.author_username ?? '' }) })}
								class="inline-flex items-center gap-1 px-2.5 py-1.5 sm:px-2 sm:py-1 bg-gray-800/40 sm:bg-transparent text-xs text-[var(--nx-text-muted)] hover:text-[var(--nx-bad)] hover:bg-[color-mix(in_srgb,var(--nx-bad)_10%,transparent)] transition-colors"
								title={tFn('report.action')}>
								<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 21V4m0 0h11l-1.5 4L15 12H4"/></svg>
								<span class="max-sm:sr-only">{tFn('report.action')}</span>
							</button>
						{/if}

					<!-- Boutons Edit / Delete (auteur ou mod) -->
					{#if canEdit(post) || canDelete(post)}
							{#if canEdit(post) && editingPostId !== post.id}
								<button type="button"
									onclick={() => { editHtml = post.content ?? ''; editingPostId = post.id; deletingPostId = null }}
									class="px-2.5 py-1.5 sm:px-2 sm:py-1 bg-[var(--nx-surface-raised)]/40 sm:bg-transparent text-xs text-[var(--nx-text-muted)] hover:text-[var(--nx-header-accent)] hover:bg-[rgb(var(--nx-accent-rgb)/0.08)] transition-colors"
									title={tFn('forum.edit_message_title')}>
									✏️ {tFn('common.edit')}
								</button>
							{/if}
							{#if canDelete(post)}
								{#if deletingPostId !== post.id}
									<button type="button"
										onclick={() => { deletingPostId = post.id; editingPostId = null }}
										class="px-2.5 py-1.5 sm:px-2 sm:py-1 bg-[var(--nx-surface-raised)]/40 sm:bg-transparent text-xs text-[var(--nx-text-muted)] hover:text-[var(--nx-bad)] hover:bg-[color-mix(in_srgb,var(--nx-bad)_10%,transparent)] transition-colors"
										title={tFn('forum.delete_message_title')}>
										🗑 {tFn('common.delete')}
									</button>
								{:else}
									<!-- Confirmation suppression -->
									<span class="text-xs text-[var(--nx-bad)]">{tFn('forum.confirm')}</span>
									<form method="POST" action="?/deletePost" use:enhance={() => {
										return async ({ update }) => {
											deletingPostId = null
											await update()
										}
									}} class="inline-flex items-center gap-1 ml-1">
										<input type="hidden" name="post_id" value={post.id} />
										<button type="submit"
											class="px-2 py-1 bg-red-700 hover:bg-red-600 text-xs text-white font-medium">
											Oui
										</button>
										<button type="button" onclick={() => deletingPostId = null}
											class="px-2 py-1 bg-[var(--nx-border)] text-xs text-[var(--nx-text)] hover:bg-[var(--nx-border)]">
											Non
										</button>
									</form>
								{/if}
							{/if}
					{/if}
					</div>
				</div>

				<!-- Mode édition inline -->
				{#if editingPostId === post.id}
					<form method="POST" action="?/editPost"
						use:enhance={() => {
							editFailure = null
							return async ({ result, update }) => {
								// Refus (OctoGuard, sourdine, contenu interdit) : l'éditeur reste
								// ouvert avec le texte, et on dit pourquoi. Avant, il se fermait
								// sans un mot et la modification était perdue.
								if (result.type === 'failure') {
									const d = (result.data ?? {}) as { editCode?: string | null; ogKey?: string | null }
									editFailure = d.editCode === 'OCTOGUARD_BLOCKED' || d.editCode === 'OCTOGUARD_HELD_LIMIT'
										? `${octoguardMessage(tFn, d.ogKey)} ${tFn('forum.text_kept')}`
										: d.editCode === 'MUTED' ? tFn('forum.err_muted')
										: d.editCode === 'CONTENT_BLOCKED' ? `${tFn('forum.err_forbidden_content')} ${tFn('forum.text_kept')}`
										: tFn('forum.err_reply')
									return
								}
								editingPostId = null
								await update()
							}
						}}
						class="space-y-2"
					>
						<input type="hidden" name="post_id" value={post.id} />
						<NodyxEditor mentions customEmojis scramble={!!(data.user as { is_narrator?: boolean } | null)?.is_narrator} mentionCategory={thread.category_id}
							name="content"
							initialContent={post.content}
							compact={true}
							onchange={(h) => editHtml = h}
						/>
						<ComposerInfo html={editHtml} token={data.token} threadId={thread.id} postId={post.id} xpEnabled={data.xpEnabled} isNarrator={!!(data.user as { is_narrator?: boolean } | null)?.is_narrator} />
						<div class="flex gap-2">
							<button type="submit"
								class="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white transition-colors">
								{tFn('common.save')}
							</button>
							<button type="button"
								onclick={() => { editingPostId = null; editFailure = null }}
								class="px-3 py-1.5 bg-[var(--nx-border)] hover:bg-[var(--nx-border)] text-xs text-[var(--nx-text)] transition-colors">
								{tFn('common.cancel')}
							</button>
						</div>
						{#if editFailure}<p class="text-sm text-[var(--nx-bad)]" role="alert">{editFailure}</p>{/if}
					</form>
				{:else}
					<!-- Contenu HTML rendu -->
					<CollapsiblePost>
						<div class="nodyx-prose" hidden={soleIds.has(post.id)} use:scramble={{ content: post.content, canReveal: user?.role === 'owner' }} use:mentionChips={{ html: post.content ?? '', token: data.token ?? null, me: user?.id ?? null }} use:placeChips={{ html: post.content ?? '', token: data.token ?? null }}>
							{@html renderCustomEmojis(renderAliasMentions(renderSpoilers(post.content)), $customEmojisStore)}
						</div>
						<!-- Cartes « Nodyx relié » : sujets, réponses, événements de cette instance -->
						<LinkCards html={post.content ?? ''} token={data.token} onsole={(v) => setSole(post.id, v)} />
					</CollapsiblePost>
					<!-- Réactions + Merci -->
					<PostReactions
						postId={post.id}
						reactions={post.reactions ?? []}
						thanksCount={post.thanks_count ?? 0}
						userThanked={post.user_thanked ?? false}
						isOwnPost={user?.id === post.author_id}
						isLoggedIn={!!user}
						token={data.token}
						trikRejection={post.trik_rejection ?? null}
					/>
					<!-- Fio de cena : quem continua esta mensagem -->
					{#if post.scene?.replies?.length}
						<div class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-gray-500">
							<span>{isScene ? tFn('forum.scene_continued_in') : tFn('forum.thread_replied_in')}</span>
							{#each post.scene.replies as ref (ref.id)}
								<a href={postHref(ref)} class="hover:text-indigo-400 transition-colors">↳ #{ref.post_index + 1} @{ref.author_username}</a>
							{/each}
						</div>
					{/if}
				{/if}
			</div>
		</article>
	{/each}
	{#each (data.heldMine ?? []) as h (h.id)}
		<HeldBlock kind={h.kind} content={h.content} />
	{/each}
</div>

<div class="mt-4">
	<ThreadPager page={data.page} totalPages={data.totalPages} position="bottom" />
</div>

<!-- ── Formulaire de réponse (inchangé) ───────────────────────────────────── -->
{#if !thread.is_locked}
	{#if user}
		<div id="reply-box" class="mt-8 border-t border-[var(--nx-border)] pt-6">
			<h2 class="text-sm font-semibold text-[var(--nx-text-muted)] mb-3 flex items-center gap-2">
				<svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
					<path stroke-linecap="round" stroke-linejoin="round" d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6" />
				</svg>
				{tFn('forum.reply_to')}
			</h2>
			<form method="POST" action="?/reply" bind:this={replyForm}
				use:enhance={async ({ formData, cancel }) => {
					if (submitting) { cancel(); return }
					const content = String(formData.get('content') ?? '')
					const forced = replyAnyway !== null && replyAnyway === content
					replyAnyway = null
					if (!forced) {
						submitting = true
						const n = await precheckMessage(data.token as string | null, 'forum', content)
						submitting = false
						if (n) { replyNudge = { n, content }; cancel(); return }
					}
					replyNudge = null
					submitting = true
					replyFailure = null
					return async ({ result, update }) => {
						submitting = false
						if (result.type === 'failure') {
							// Refus : on GARDE le texte (avant, l'éditeur était vidé et
							// aucune erreur ne s'affichait) et on dit pourquoi.
							const d = (result.data ?? {}) as { replyCode?: string | null; mutedUntil?: string | null; ogKey?: string | null }
							replyFailure = d.replyCode === 'MUTED'
								? (d.mutedUntil ? tFn('forum.err_muted_until', { date: new Date(d.mutedUntil).toLocaleString() }) : tFn('forum.err_muted'))
								: d.replyCode === 'OCTOGUARD_BLOCKED' || d.replyCode === 'OCTOGUARD_HELD_LIMIT' ? `${octoguardMessage(tFn, d.ogKey)} ${tFn('forum.text_kept')}`
								: d.replyCode === 'CONTENT_BLOCKED' ? `${tFn('forum.err_forbidden_content')} ${tFn('forum.text_kept')}`
								: d.replyCode === 'BANNED' ? tFn('forum.err_banned')
								: d.replyCode === 'THREAD_LOCKED' ? tFn('forum.err_locked')
								: tFn('forum.err_reply')
							return
						}
						replyKey++    // Vide l'éditeur en le remontant
						replyTo = null // fio de cena (trik): a cena armada se fecha com o envio
						replyHtml = ''
						await update({ reset: false })
					}
				}}
				class="space-y-3"
			>
				{#if replyTo}
					<input type="hidden" name="reply_to_id" value={replyTo.id} />
					<div class="flex items-start gap-2 border-l-2 border-indigo-500 bg-indigo-950/30 px-3 py-2 text-xs">
						<div class="flex-1 min-w-0">
							<div class="text-gray-400">
								↩ {isScene ? tFn('forum.scene_continuing') : tFn('forum.thread_replying_to')}
								<a href={postHref(replyTo)} class="text-indigo-400 hover:underline">#{replyTo.post_index + 1} @{replyTo.author_username}</a>
							</div>
							{#if replyTo.excerpt}
								<p class="mt-0.5 text-gray-500 truncate">{replyTo.excerpt}</p>
							{/if}
						</div>
						<button type="button" onclick={() => replyTo = null}
							class="px-1 text-gray-500 hover:text-red-400"
							title={tFn('forum.scene_cancel')}
							aria-label={tFn('forum.scene_cancel')}>✕</button>
					</div>
				{/if}
				{#if form?.replyError}
					<p role="alert" class="text-xs text-amber-400">{form.replyError}</p>
				{/if}
				{#key replyKey}
					<NodyxEditor mentions customEmojis scramble={!!(data.user as { is_narrator?: boolean } | null)?.is_narrator} mentionCategory={thread.category_id}
						name="content"
						placeholder={tFn('forum.reply_placeholder')}
						compact={true}
						onchange={(h) => replyHtml = h}
					/>
				{/key}
				<ComposerInfo html={replyHtml} token={data.token} threadId={thread.id} xpEnabled={data.xpEnabled} isNarrator={!!(data.user as { is_narrator?: boolean } | null)?.is_narrator} />
				<ShieldBanner token={data.token} surface="forum" space="0.5rem 0 0" />
				{#if replyNudge}
					<NudgeBanner nudge={replyNudge.n} busy={submitting} publish
						onReformulate={() => { replyNudge = null; replyForm?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus() }}
						onSendAnyway={() => { if (replyNudge) { replyAnyway = replyNudge.content; replyForm?.requestSubmit() } }} />
				{/if}
				<button
					type="submit"
					disabled={submitting}
					class="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white transition-colors"
				>
					{submitting ? tFn('common.publishing') : tFn('forum.publish_reply')}
				</button>
				{#if replyFailure}
					<p class="text-sm text-[var(--nx-bad)]" role="alert">{replyFailure}</p>
				{/if}
			</form>
		</div>
	{:else}
		<div class="mt-8 border-t border-[var(--nx-border)] pt-6 text-center">
			<p class="text-sm text-[var(--nx-text-muted)] mb-3">{tFn('forum.must_login_reply')}</p>
			<a href="/auth/login" class="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-sm font-semibold text-white transition-colors">
				{tFn('common.login')}
			</a>
		</div>
	{/if}
{:else}
	<p class="mt-6 text-sm text-[var(--nx-text-muted)] border-t border-[var(--nx-border)] pt-4 flex items-center gap-2">
		<svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
			<path stroke-linecap="round" stroke-linejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
		</svg>
		{tFn('forum.thread_locked')}
	</p>
{/if}
<div id="thread-end"></div>

<style>
	.tags-edit-btn { display: inline-flex; align-items: center; gap: 0.3rem; padding: 0.125rem 0.5rem; font-size: 0.75rem; font-weight: 600; color: var(--nx-text-muted); border: 1px dashed var(--nx-border); background: none; cursor: pointer; transition: color 0.15s, border-color 0.15s; }
	.tags-edit-btn:hover { color: var(--nx-header-accent); border-color: var(--nx-header-accent); }
	.tags-edit-btn svg { width: 0.8rem; height: 0.8rem; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
	.tags-panel { margin: 0.25rem 0 0.875rem; padding: 0.875rem; border: 1px solid var(--nx-border); border-left: 3px solid var(--nx-header-accent); background: color-mix(in srgb, var(--nx-header-accent) 4%, var(--nx-surface)); display: flex; flex-direction: column; gap: 0.625rem; }
	.tags-panel-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 0.625rem; font-size: 0.85rem; }
	.tags-panel-head span { font-size: 0.75rem; color: var(--nx-text-muted); }
	.tags-panel-list { display: flex; flex-wrap: wrap; gap: 0.375rem; }
	.tags-pick { --tc: var(--nx-header-accent); display: inline-flex; align-items: center; gap: 0.25rem; padding: 0.25rem 0.625rem; font-size: 0.75rem; font-weight: 600; color: var(--tc); border: 1px solid color-mix(in srgb, var(--tc) 40%, transparent); background: transparent; cursor: pointer; transition: background 0.15s; }
	.tags-pick { background: var(--tc); border-color: var(--tc); color: var(--ink, #fff); box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.22); opacity: 0.6; }
	.tags-pick:hover:not(:disabled) { opacity: 0.9; }
	.tags-pick[aria-pressed='true'] { opacity: 1; outline: 2px solid var(--nx-text); outline-offset: 1px; }
	.tags-pick:disabled { opacity: 0.4; cursor: not-allowed; }
	.tags-panel-note { margin: 0; font-size: 0.75rem; color: var(--nx-text-muted); }
	.tags-panel-note a { color: var(--nx-header-accent); font-weight: 600; }
	.tags-panel-err { margin: 0; font-size: 0.8rem; color: var(--nx-bad); }
	.tags-panel-actions { display: flex; gap: 0.5rem; justify-content: flex-end; }
	.tags-btn { padding: 0.375rem 0.875rem; font-size: 0.8rem; font-weight: 600; border: 1px solid var(--nx-border); background: var(--nx-surface); color: var(--nx-text); cursor: pointer; }
	.tags-btn--primary { background: var(--nx-header-accent); border-color: var(--nx-header-accent); color: #16120c; }
	.tags-btn:disabled { opacity: 0.5; cursor: not-allowed; }
</style>
