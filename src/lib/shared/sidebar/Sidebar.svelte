<script>
	import { tick } from 'svelte';
	import { page } from '$app/state';
	import ThemeSlot from '#lib/shared/ThemeSlot.svelte';
	import SidebarTree from './SidebarTree.svelte';
	import { getDocs } from '#lib/docs-context.js';
	import { isDrawerOpen } from '#lib/shared/ui/ui-store.js';

	const docs = getDocs();
	const { navigation, edition, messages } = $derived(docs());
	// Large libraries and mixed page/folder trees need the full scrolling list.
	const grouped = $derived(
		navigation.length >= 2 && navigation.length <= 3 && navigation.every((node) => !node.route)
	);
	const uid = $props.id();
	// Imported sections can group pages from different URL paths.
	let selected = $derived(
		Math.max(
			0,
			navigation.findIndex((node) => node.slug === page.data.page?.breadcrumb[0]?.slug)
		)
	);

	function closeDrawer() {
		isDrawerOpen.set(false);
	}

	async function move(event) {
		const next = document.documentElement.dir === 'rtl' ? -1 : 1;
		const count = navigation.length;
		switch (event.key) {
			case 'ArrowRight':
				selected = (selected + next + count) % count;
				break;
			case 'ArrowLeft':
				selected = (selected - next + count) % count;
				break;
			case 'Home':
				selected = 0;
				break;
			case 'End':
				selected = count - 1;
				break;
			default:
				return;
		}
		event.preventDefault();
		await tick();
		document.getElementById(uid + '-tab-' + selected)?.focus();
	}
</script>

<ThemeSlot name="Sidebar" {edition} {messages} {navigation} onNavigate={closeDrawer}>
	<div class="site-sidebar">
		{#if grouped}
			<div class="sections" role="tablist" aria-label={messages.sections}>
				{#each navigation as root, index (root.id)}
					<button
						type="button"
						role="tab"
						id={uid + '-tab-' + index}
						aria-selected={selected === index}
						aria-controls={uid + '-panel-' + index}
						tabindex={selected === index ? 0 : -1}
						onclick={() => (selected = index)}
						onkeydown={move}
					>
						{root.title}
					</button>
				{/each}
			</div>
			{#each navigation as root, index (root.id)}
				<div
					class="min-h-0"
					role="tabpanel"
					id={uid + '-panel-' + index}
					aria-labelledby={uid + '-tab-' + index}
					hidden={selected !== index}
				>
					<SidebarTree
						nodes={root.children}
						label={messages.pages.replace('{title}', () => root.title)}
						onNavigate={closeDrawer}
					/>
				</div>
			{/each}
		{:else}
			<SidebarTree nodes={navigation} label={messages.documentation} onNavigate={closeDrawer} />
		{/if}
	</div>
</ThemeSlot>
