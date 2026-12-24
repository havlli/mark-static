<script>
	import { page } from '$app/state';
	import BaseAnchor from '#lib/shared/BaseAnchor.svelte';
	import SidebarTree from './SidebarTree.svelte';

	let { nodes = [], depth = 0, onNavigate = () => {} } = $props();

	const listClasses = $derived(depth === 0 ? 'space-y-4' : 'space-y-1');
	const headingClasses = $derived(`font-bold ps-4 ${depth === 0 ? 'text-2xl' : 'text-base'}`);
</script>

<ul class={listClasses}>
	{#each nodes as node (node.id)}
		<li>
			{#if node.route}
				<BaseAnchor
					target={node.route}
					activeClass="bg-primary-300-600-token"
					isActive={page.data.page?.route === node.route}
					onclick={onNavigate}
					classes={depth > 0 ? 'text-sm' : ''}
				>
					{node.title}
				</BaseAnchor>
			{:else}
				<p class={headingClasses}>{node.title}</p>
			{/if}

			{#if node.children.length > 0}
				<div class={`mt-2 ${depth > 0 ? 'ps-3' : ''}`}>
					<SidebarTree nodes={node.children} depth={depth + 1} {onNavigate} />
				</div>
			{/if}
		</li>
	{/each}
</ul>
