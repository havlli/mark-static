<script>
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import SidebarTree from '#lib/shared/sidebar/SidebarTree.svelte';

	let { navigation, messages, onNavigate } = $props();
	const section = $derived(
		navigation.find((item) => page.data.page?.slugPath.startsWith(item.slugPath + '/')) ??
			navigation[0]
	);
</script>

<div class="site-sidebar">
	<nav class="sections" aria-label={messages.sections}>
		{#each navigation as item (item.id)}
			<a
				href={resolve(item.firstPageRoute.slice(1))}
				aria-current={item === section ? 'true' : undefined}
				onclick={onNavigate}
			>
				{item.title}
			</a>
		{/each}
	</nav>
	<SidebarTree nodes={section.children} label={messages.documentation} {onNavigate} />
</div>
