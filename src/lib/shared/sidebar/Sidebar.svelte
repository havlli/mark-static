<script>
	import ThemeSlot from '#lib/shared/ThemeSlot.svelte';
	import MenuRail from '#lib/shared/sidebar/MenuRail.svelte';
	import SidebarTree from '#lib/shared/sidebar/SidebarTree.svelte';
	import { page } from '$app/state';
	import { getDocs } from '#lib/docs-context.js';
	import { isDrawerOpen } from '#lib/shared/ui/ui-store.js';

	const docs = getDocs();
	const { navigation, edition, messages } = $derived(docs());
	let currentTile = $derived(
		navigation.find((node) => page.data.page?.slugPath.startsWith(node.slugPath + '/'))?.id ??
			navigation[0].id
	);

	const closeDrawer = () => {
		isDrawerOpen.set(false);
	};

	const getTabId = (id) => `sidebar-section-tab-${id}`;
	const getPanelId = (id) => `sidebar-section-panel-${id}`;
</script>

<ThemeSlot name="Sidebar" {edition} {messages} {navigation} onNavigate={closeDrawer}>
	{#if navigation.some((node) => node.route)}
		<nav
			class="site-sidebar h-full overflow-y-auto p-5 lg:w-[320px] border-e"
			aria-label={messages.documentation}
		>
			<SidebarTree nodes={navigation} onNavigate={closeDrawer} />
		</nav>
	{:else}
		<div class="site-sidebar grid grid-cols-[auto_1fr] lg:w-[360px] h-full border-e sticky gap-0">
			<MenuRail {navigation} {messages} bind:currentTile />
			<div class="p-4 pb-20 space-y-4 overflow-y-auto h-full">
				{#each navigation as root (root.id)}
					<div
						id={getPanelId(root.id)}
						role="tabpanel"
						aria-labelledby={getTabId(root.id)}
						hidden={currentTile !== root.id}
					>
						<nav class="list-nav" aria-label={messages.pages.replace('{title}', () => root.title)}>
							<SidebarTree nodes={root.children} onNavigate={closeDrawer} />
						</nav>
					</div>
				{/each}
			</div>
		</div>
	{/if}
</ThemeSlot>
