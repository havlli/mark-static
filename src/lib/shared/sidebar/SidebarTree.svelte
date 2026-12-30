<script>
	import { resolve } from '$app/paths';
	import { page } from '$app/state';

	let { nodes, label, onNavigate } = $props();

	// Keep the article still when a deep link opens below the fold in the sidebar.
	function reveal(link) {
		const panel = link.closest('.chapters');
		const top = link.offsetTop;
		if (top < panel.scrollTop || top + link.offsetHeight > panel.scrollTop + panel.clientHeight) {
			panel.scrollTop = top - panel.clientHeight / 3;
		}
	}
</script>

{#snippet tree(items, depth)}
	<ul style:--depth={Math.min(depth, 4)}>
		{#each items as node (node.id)}
			<li>
				{#if node.route}
					{const current = $derived(page.data.page?.route === node.route)}
					<a
						href={resolve(node.route === '/' ? '/' : node.route.slice(1))}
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
					{@render tree(node.children, depth + (!node.route && items === nodes ? 0 : 1))}
				{/if}
			</li>
		{/each}
	</ul>
{/snippet}

<nav class="chapters" aria-label={label}>
	{@render tree(nodes, 0)}
</nav>

<style>
	.chapters {
		position: relative;
		overflow-y: auto;
		height: 100%;
		overscroll-behavior: contain;
		scrollbar-width: thin;
		padding: 1rem 1rem 3rem;
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	h2 {
		font: inherit;
		letter-spacing: -0.015em;
		font-weight: 640;
		margin: 1.75rem 0 0.5rem;
		padding-inline-start: calc(0.75rem + var(--depth) * 0.65rem);
	}
	.chapters > ul > li:first-child > h2 {
		margin-top: 0.75rem;
	}
	a {
		display: block;
		color: var(--ms-text-muted);
		text-decoration: none;
		border-radius: 7px;
		font-weight: 470;
		padding: 0.46rem 0.75rem;
		padding-inline-start: calc(0.75rem + var(--depth) * 0.65rem);
		margin-block: 0.1rem;
	}
	a:hover {
		color: var(--ms-text);
		background: var(--ms-surface-muted);
	}
	a[aria-current] {
		color: var(--ms-active-text);
		background: color-mix(in srgb, var(--ms-accent) 10%, var(--ms-sidebar-bg));
		font-weight: 560;
	}
	a:focus-visible {
		outline-offset: -2px;
	}
	@media (prefers-reduced-motion: no-preference) {
		a {
			transition:
				color 140ms,
				background-color 140ms;
		}
	}
	@media (width >= 64rem) {
		.chapters {
			padding-inline: 0 1.5rem;
		}
	}
</style>
