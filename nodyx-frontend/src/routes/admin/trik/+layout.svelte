<script lang="ts">
	import { page } from '$app/state'
	import TabNav from '$lib/components/trik/TabNav.svelte'

	let { children, data }: { children: any; data: { auNarrator?: boolean } } = $props()

	const tabs = [
		{ href: '/admin/trik/registros', label: 'Registros' },
		{ href: '/admin/trik/channels',  label: 'Canais' },
		{ href: '/admin/trik/xp-levels', label: 'Curva de XP' },
		{ href: '/admin/trik/narrador',  label: 'Narradores' },
		{ href: '/admin/trik/catalogo',  label: 'Armas & Aulas' },
		{ href: '/admin/trik/bonus',     label: 'Informações' },
		{ href: '/admin/trik/panteoes',  label: 'Panteões' },
		{ href: '/admin/trik/clima',     label: 'Clima' },
		{ href: '/admin/trik/estufa',    label: 'Estufa' },
		{ href: '/admin/trik/notificacoes', label: 'Notificações' },
		{ href: '/admin/trik/au',        label: 'AU' },
		{ href: '/admin/trik/bot',       label: 'Bot' },
	]
</script>

<div class="space-y-6">
	<TabNav tabs={tabs.filter((t) => !data.auNarrator || t.href === '/admin/trik/au').map((t) => ({ ...t, active: page.url.pathname.startsWith(t.href) }))} />

	{@render children?.()}
</div>
