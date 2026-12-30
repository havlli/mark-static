<script>
	import { resolve } from '$app/paths';
	import { page } from '$app/state';

	let { navigation, messages, onNavigate } = $props();
	const section = $derived(
		navigation.find((item) => page.data.page?.slugPath.startsWith(item.slugPath + '/')) ??
			navigation[0]
	);

	// Keep the current link visible when entering through search or the mobile drawer.
	function reveal(link) {
		const panel = link.closest('.chapters');
		const top = link.offsetTop;
		if (top < panel.scrollTop || top + link.offsetHeight > panel.scrollTop + panel.clientHeight) {
			panel.scrollTop = top - panel.clientHeight / 3;
		}
	}
</script>

{#snippet tree(nodes)}
	{#each nodes as node (node.id)}
		{#if node.route}
			{const current = $derived(page.data.page?.route === node.route)}
			<a
				href={resolve(node.route.slice(1))}
				aria-current={current ? 'page' : undefined}
				onclick={onNavigate}
				{@attach current ? reveal : undefined}
			>
				{node.title}
			</a>
		{:else}
			<h2>{node.title}</h2>
		{/if}
		{#if node.children.length}
			{@render tree(node.children)}
		{/if}
	{/each}
{/snippet}

<nav class="library" aria-label={messages.documentation}>
	<div class="sections">
		{#each navigation as item (item.id)}
			<a
				href={resolve(item.firstPageRoute.slice(1))}
				aria-current={item === section ? 'true' : undefined}
				onclick={onNavigate}
			>
				{item.title}
			</a>
		{/each}
	</div>
	<div class="chapters">
		{@render tree(section.children)}
	</div>
</nav>

<style>
	.library {
		display: flex;
		flex-direction: column;
		height: 100%;
		font-size: 14px;
		letter-spacing: -0.01em;
		line-height: 1.45;
	}
	.sections {
		display: flex;
		align-items: center;
		margin: 1.25rem 1rem 0.5rem;
		padding: 3px;
		gap: 2px;
		border: 1px solid var(--rule);
		border-radius: 10px;
		background: var(--ms-surface-muted);
	}
	a {
		display: block;
		color: var(--subtle);
		text-decoration: none;
		border-radius: 7px;
		font-weight: 470;
	}
	.sections a {
		flex: auto;
		font-size: 13px;
		font-weight: 540;
		padding: 6px 9px;
		text-align: center;
	}
	.sections a[aria-current] {
		background: var(--panel);
		color: var(--ink);
		box-shadow:
			0 1px 3px #0001,
			0 0 0 1px var(--rule);
	}
	.chapters {
		position: relative;
		overflow-y: auto;
		overscroll-behavior: contain;
		scrollbar-width: thin;
		padding: 0 1rem 3rem;
	}
	h2 {
		font-size: 14px;
		letter-spacing: -0.015em;
		font-weight: 640;
		margin: 1.75rem 0 0.5rem;
		padding-inline-start: 0.75rem;
	}
	.chapters a {
		padding: 0.46rem 0.75rem;
		margin-block: 0.1rem;
	}
	a:hover {
		color: var(--ink);
		background: var(--ms-surface-muted);
	}
	.chapters a[aria-current] {
		color: var(--accent);
		background: color-mix(in srgb, var(--accent) 10%, transparent);
		font-weight: 560;
	}
	@media (prefers-reduced-motion: no-preference) {
		a {
			transition:
				color 140ms,
				background-color 140ms;
		}
	}
	@media (width >= 64rem) {
		.library {
			width: var(--docs-sidebar);
			border-inline-end: 1px solid var(--rule);
		}
		.sections {
			margin: 2.25rem 1.5rem 0 0;
		}
		.chapters {
			padding-inline: 0 1.5rem;
		}
	}
</style>
