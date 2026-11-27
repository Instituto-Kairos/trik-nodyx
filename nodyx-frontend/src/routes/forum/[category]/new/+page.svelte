<script lang="ts">
	import GradePicker from '$lib/components/GradePicker.svelte';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import type { ActionData, PageData } from './$types';
	import NodyxEditor from '$lib/components/editor/NodyxEditor.svelte';
	import ComposerInfo from '$lib/components/trik/ComposerInfo.svelte';
	let newHtml = $state('');
	import PollCreator from '$lib/components/PollCreator.svelte';
	import { t } from '$lib/i18n';
	import { luminance } from '$lib/shellTheme';
	import { octoguardMessage } from '$lib/octoguardMessages';
	import HeldBlock from '$lib/components/octoguard/HeldBlock.svelte';
	import NudgeBanner from '$lib/components/octoguard/NudgeBanner.svelte';
	import ShieldBanner from '$lib/components/octoguard/ShieldBanner.svelte';
	import { precheckMessage, type Nudge } from '$lib/octoguard/nudge';
	import { untrack } from 'svelte';
	import { findCategoryIdPath } from '$lib/forumTree';

	const tFn = $derived($t)

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const allTags = $derived(data.tags ?? []);
	let selectedTagIds = $state<string[]>([]);
	// Conteúdo privado (trik_025): cargos que podem ver o tópico (nada = segue a categoria)
	let selectedGradeIds = $state<string[]>([]);
	let submitting = $state(false);

	// « Tu es sûr ? » (OctoGuard, lot 5) : avant de publier, OctoGuard dit s'il
	// retiendrait ou refuserait ce sujet. « Publier quand même » ne vaut que pour
	// le texte annoncé : modifié, il est vérifié à nouveau.
	let nudge = $state<{ n: Nudge; title: string; content: string } | null>(null);
	let sendAnyway: { title: string; content: string } | null = null;
	let formEl = $state<HTMLFormElement | null>(null);
	function publishAnyway() {
		if (!nudge || !formEl) return;
		sendAnyway = { title: nudge.title, content: nudge.content };
		formEl.requestSubmit();
	}
	function reformulate() {
		nudge = null;
		document.getElementById('title')?.focus();
	}

	// ── Sélecteur catégorie / sous-catégorie ──────────────────────────────
	type CatNode = { id: string; slug?: string; name: string; post_min_role?: string; children: CatNode[] };

	// Rôle de l'utilisateur courant vs post_min_role de la catégorie. Un
	// non-membre vaut -1, donc en dessous de 'member' : le back tranche pour de
	// bon (routes/forums.ts), ceci ne fait qu'éviter d'afficher un choix voué au 403.
	const RANK: Record<string, number> = { member: 0, moderator: 1, admin: 2, owner: 3 };
	const userRank = $derived(RANK[(data.user as { role?: string } | null)?.role ?? ''] ?? -1);
	function canPostIn(cat: CatNode): boolean {
		return userRank >= (RANK[cat.post_min_role ?? 'member'] ?? 0);
	}

	// N'expose que les catégories où l'utilisateur peut réellement ouvrir un fil.
	function filterPostable(cats: CatNode[]): CatNode[] {
		return cats
			.filter(canPostIn)
			.map(c => ({ ...c, children: filterPostable(c.children ?? []) }));
	}

	const rootCategories = $derived(filterPostable((data.categories ?? []) as CatNode[]));
	const noCategory = $derived(rootCategories.length === 0);

	let categoryPath = $state<string[]>(untrack(() => {
		const roots = filterPostable((data.categories ?? []) as CatNode[]);
		return findCategoryIdPath(roots, data.currentCategoryId ?? '') ?? (roots[0] ? [roots[0].id] : []);
	}));

	// Un sélecteur par niveau : racines, puis enfants du choix précédent, tant qu'il y en a.
	const levels = $derived.by(() => {
		const out: CatNode[][] = [];
		let nodes = rootCategories;
		for (let i = 0; nodes.length > 0; i++) {
			out.push(nodes);
			nodes = nodes.find(n => n.id === categoryPath[i])?.children ?? [];
		}
		return out;
	});
	const finalCategoryId = $derived(categoryPath[categoryPath.length - 1] ?? '');
	// Tags restritas a categorias (migration 144): só as que valem na categoria escolhida.
	const tagAllowed = (tag: { category_ids?: string[] }, cat: string) => !tag.category_ids?.length || tag.category_ids.includes(cat);
	const tags = $derived(allTags.filter((tag: any) => tagAllowed(tag, finalCategoryId)));
	const sentTagIds = $derived(selectedTagIds.filter(id => tags.some((tag: any) => tag.id === id)));

	function onLevelChange(level: number, e: Event) {
		const value = (e.currentTarget as HTMLSelectElement).value;
		categoryPath = value ? [...categoryPath.slice(0, level), value] : categoryPath.slice(0, level);
	}

	// ── Sondage optionnel ──────────────────────────────────────────────────
	let showPollSection = $state(false);
	let pollConfig      = $state<any>(null);
	let pollJson        = $derived(pollConfig ? JSON.stringify(pollConfig) : '');

	// A cor da tag não pode virar a cor do texto: uma tag escura some no fundo
	// escuro. Selecionada = fundo sólido na cor da tag com texto contrastante
	// (como em /admin/tags); não selecionada = texto neutro + ponto colorido.
	function tagTextColor(color: string): string {
		try { return luminance(color) > 0.5 ? '#111' : '#fff'; } catch { return '#fff'; }
	}

	function toggleTag(id: string) {
		if (selectedTagIds.includes(id)) {
			selectedTagIds = selectedTagIds.filter(t => t !== id);
		} else if (sentTagIds.length < 5) {
			selectedTagIds = [...selectedTagIds, id];
		}
	}
</script>

<svelte:head>
	<title>{tFn('forum.create_topic')} · Nodyx</title>
</svelte:head>

<div class="max-w-3xl">
	<a href="/forum/{finalCategoryId}" class="text-sm text-[var(--nx-text-muted)] hover:text-[var(--nx-text)]">{tFn('common.back')}</a>
	<h1 class="mt-2 text-2xl font-bold text-[var(--nx-text)] mb-6">{tFn('forum.create_topic')}</h1>

	{#if form && 'held' in form && form.held}
		<div class="mb-6 flex flex-col gap-3">
			<HeldBlock kind="thread" title={form.heldTitle} content={form.heldContent} />
			{#if form.pollDropped}<p class="text-sm text-[var(--nx-text-muted)]">{tFn('ogmsg.held_poll_dropped')}</p>{/if}
			<a href="/forum/{finalCategoryId}" class="self-start text-sm font-semibold text-[var(--nx-text)] hover:underline">{tFn('ogmsg.held_back')}</a>
		</div>
	{/if}

	{#if form?.error}
		<p class="mb-4 bg-[color-mix(in_srgb,var(--nx-bad)_15%,transparent)] border border-[color-mix(in_srgb,var(--nx-bad)_40%,transparent)] px-4 py-2 text-sm text-[var(--nx-bad)]">
			{form.code === 'CATEGORY_RESTRICTED' ? tFn('forum.category_restricted') : form.code === 'OCTOGUARD_BLOCKED' || form.code === 'OCTOGUARD_HELD_LIMIT' ? octoguardMessage(tFn, form.i18n_key) : form.code === 'MUTED' ? tFn('forum.err_muted') : form.code === 'CONTENT_BLOCKED' ? tFn('forum.err_forbidden_content') : form.error}
		</p>
	{/if}

	{#if noCategory}
		<p class="mb-4 bg-[var(--nx-surface-raised)] border border-[var(--nx-border)] px-4 py-3 text-sm text-[var(--nx-text-muted)]">
			{tFn('forum.new_topic_no_category')}
		</p>
	{:else}
	<form
		method="POST"
		bind:this={formEl}
		use:enhance={async ({ formData, cancel }) => {
			if (submitting) { cancel(); return; }
			const title = String(formData.get('title') ?? '');
			const content = String(formData.get('content') ?? '');
			const forced = sendAnyway && sendAnyway.title === title && sendAnyway.content === content;
			sendAnyway = null;
			if (!forced) {
				submitting = true;
				const n = await precheckMessage(page.data.token as string | null, 'forum', content, title);
				submitting = false;
				if (n) { nudge = { n, title, content }; cancel(); return; }
			}
			nudge = null;
			submitting = true;
			return async ({ update }) => {
				await update();
				submitting = false;
			};
		}}
		class="space-y-5"
	>
		<!-- Sélecteur catégorie + sous-catégorie -->
		<div>
			<span class="block text-sm text-[var(--nx-text-muted)] mb-2">{tFn('forum.category')}</span>
			<div class="flex flex-wrap gap-2">
				{#each levels as options, level}
					<select
						onchange={(e) => onLevelChange(level, e)}
						class="flex-1 min-w-[180px] bg-[var(--nx-surface-raised)] border border-[var(--nx-border)] px-3 py-2 text-[var(--nx-text)] focus:outline-none focus:border-indigo-500"
					>
						{#if level > 0}
							<option value="">{tFn('forum.no_subcategory')}</option>
						{/if}
						{#each options as cat}
							<option value={cat.id} selected={cat.id === categoryPath[level]}>{cat.name}</option>
						{/each}
					</select>
				{/each}
			</div>
			<input type="hidden" name="category_id" value={finalCategoryId} />
		</div>

		<div>
			<label for="title" class="block text-sm text-[var(--nx-text-muted)] mb-1">
				{tFn('forum.title_label')} <span class="text-[var(--nx-text-muted)] text-xs">{tFn('forum.title_hint')}</span>
			</label>
			<input
				id="title"
				name="title"
				type="text"
				required
				minlength="3"
				maxlength="300"
				placeholder={tFn('forum.title_placeholder')}
				class="w-full bg-[var(--nx-surface-raised)] border border-[var(--nx-border)] px-3 py-2 text-[var(--nx-text)] placeholder-[var(--nx-text-muted)] focus:outline-none focus:border-indigo-500"
			/>
		</div>

		<div>
			<span class="block text-sm text-[var(--nx-text-muted)] mb-2">{tFn('forum.message_label')}</span>
			<NodyxEditor mentions customEmojis scramble={!!(data.user as { is_narrator?: boolean } | null)?.is_narrator} mentionCategory={finalCategoryId}
				name="content"
				placeholder={tFn('forum.message_placeholder')}
				onchange={(h) => newHtml = h}
			/>
			<ComposerInfo html={newHtml} />
		</div>

		<!-- Tags multi-select -->
		{#if tags.length > 0}
			<div>
				<span id="tag-pick-label" class="block text-sm text-[var(--nx-text-muted)] mb-2">
					{tFn('forum.tags_pick')} <span class="text-[var(--nx-text-muted)] text-xs">{tFn('forum.tags_pick_hint', { n: sentTagIds.length })}</span>
				</span>
				<div class="flex flex-wrap gap-2" role="group" aria-labelledby="tag-pick-label">
					{#each tags as tag}
						<button
							type="button"
							onclick={() => toggleTag(tag.id)}
							aria-pressed={selectedTagIds.includes(tag.id)}
							disabled={!selectedTagIds.includes(tag.id) && sentTagIds.length >= 5}
							class="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed {selectedTagIds.includes(tag.id) ? '' : 'text-gray-200 hover:bg-gray-800'}"
							style={selectedTagIds.includes(tag.id)
								? `background-color: ${tag.color}; border-color: ${tag.color}; color: ${tagTextColor(tag.color)};`
								: `border-color: ${tag.color};`}
						>
							{#if selectedTagIds.includes(tag.id)}✓{:else}<span class="inline-block w-2 h-2 rounded-full" style="background-color: {tag.color}"></span>{/if}
							{tag.name}
						</button>
					{/each}
				</div>
				<!-- Hidden inputs for selected tags -->
				{#each sentTagIds as tagId}
					<input type="hidden" name="tag_ids" value={tagId} />
				{/each}
			</div>
		{/if}

		<!-- Cargos que podem ver o tópico (trik_025) -->
		{#if (data.gradeOptions ?? []).length > 0}
			<GradePicker grades={data.gradeOptions} bind:selected={selectedGradeIds} label={tFn('private.thread_label')} />
		{/if}

		<!-- Sondage optionnel -->
		<div>
			{#if !showPollSection}
				<button
					type="button"
					onclick={() => showPollSection = true}
					class="flex items-center gap-2 px-3 py-2 border border-dashed border-[var(--nx-border)] text-sm text-[var(--nx-text-muted)] hover:text-[var(--nx-header-accent)] hover:border-indigo-700 transition-colors"
				>
					<span>📊</span>
					<span>{tFn('forum.attach_poll')} <span class="text-[var(--nx-text-muted)] text-xs">{tFn('common.optional')}</span></span>
				</button>
			{:else}
				<div class="border border-indigo-900/50 bg-[var(--nx-surface)]/50 p-4">
					<div class="flex items-center justify-between mb-3">
						<span class="text-sm font-medium text-[var(--nx-header-accent)]">{tFn('forum.poll_attached')}</span>
						{#if pollConfig}
							<div class="flex items-center gap-2">
								<span class="text-xs text-[var(--nx-ok)]">{tFn('forum.poll_configured')}</span>
								<button type="button" onclick={() => { pollConfig = null; showPollSection = false; }}
									class="text-xs text-[var(--nx-text-muted)] hover:text-[var(--nx-bad)] transition-colors">Retirer</button>
							</div>
						{:else}
							<button type="button" onclick={() => showPollSection = false}
								class="text-xs text-[var(--nx-text-muted)] hover:text-[var(--nx-text)] transition-colors">{tFn('common.cancel')}</button>
						{/if}
					</div>
					{#if !pollConfig}
						<PollCreator
							token={data.token}
							channelId={null}
							onCollect={(cfg) => { pollConfig = cfg; }}
							onClose={() => showPollSection = false}
						/>
					{:else}
						<div class="text-sm text-[var(--nx-text-muted)]">
							<span class="font-medium text-[var(--nx-text)]">{pollConfig.title}</span>
							<span class="ml-2 text-[var(--nx-text-muted)]">·</span>
							<span class="ml-2">{tFn('forum.poll_n_options', { n: String(pollConfig.options.length) })}</span>
							<button type="button" onclick={() => pollConfig = null}
								class="ml-3 text-xs text-[var(--nx-header-accent)] hover:text-[var(--nx-header-accent)] transition-colors">{tFn('common.edit')}</button>
						</div>
					{/if}
				</div>
				{#if pollConfig}
					<input type="hidden" name="poll_json" value={pollJson} />
				{/if}
			{/if}
		</div>

		<ShieldBanner token={data.token} surface="forum" />

		{#if nudge}
			<NudgeBanner nudge={nudge.n} busy={submitting} publish onReformulate={reformulate} onSendAnyway={publishAnyway} />
		{/if}

		<div class="flex items-center gap-3">
			<button
				type="submit"
				disabled={submitting}
				class="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed px-5 py-2 text-sm font-semibold text-white transition-colors"
			>
				{submitting ? tFn('common.publishing') : tFn('forum.publish_topic')}
			</button>
			<a href="/forum/{finalCategoryId}" class="bg-[color-mix(in_srgb,var(--nx-bad)_15%,transparent)] hover:bg-[color-mix(in_srgb,var(--nx-bad)_18%,transparent)] border border-[color-mix(in_srgb,var(--nx-bad)_40%,transparent)] hover:border-[color-mix(in_srgb,var(--nx-bad)_40%,transparent)] px-5 py-2 text-sm font-semibold text-[var(--nx-bad)] hover:text-[var(--nx-bad)] transition-colors">{tFn('common.cancel')}</a>
		</div>
	</form>
	{/if}
</div>
