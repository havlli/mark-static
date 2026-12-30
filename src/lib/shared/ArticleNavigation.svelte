<script>
	import { resolve } from '$app/paths';

	let { previous, next, messages } = $props();
</script>

{#snippet card(page, rel, label)}
	<a {rel} href={resolve(page.route === '/' ? '/' : page.route.slice(1))}>
		<span>
			<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<path
					d="M2 8h12m-5-5 5 5-5 5"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
				/>
			</svg>
			{label}
		</span>
		<bdi>{page.breadcrumb.at(-1)?.title || page.title}</bdi>
	</a>
{/snippet}

<nav aria-label={messages.articleNavigation}>
	{#if previous}
		{@render card(previous, 'prev', messages.previousArticle)}
	{/if}
	{#if next}
		{@render card(next, 'next', messages.nextArticle)}
	{/if}
</nav>

<style>
	nav {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.875rem;
		margin-block-start: 3rem;
	}
	a {
		display: flex;
		flex-direction: column;
		gap: 0.375rem;
		padding: 1rem 1.25rem;
		border: 1px solid var(--ms-border);
		border-radius: var(--ms-radius-lg);
		color: var(--ms-text);
		font-weight: 580;
		letter-spacing: -0.02em;
		line-height: 1.4;
		overflow-wrap: anywhere;
		text-decoration: none;
	}
	span {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		color: var(--ms-text-muted);
		font-size: 0.8125rem;
		font-weight: 500;
		letter-spacing: 0;
	}
	svg {
		flex: none;
		color: var(--ms-active-text);
	}
	a[rel='next'] {
		grid-column: 2;
		align-items: flex-end;
		text-align: end;
	}
	a[rel='next'] span {
		flex-direction: row-reverse;
	}
	/* The CSS compiler rewrites :dir() to a language list, which loses
	   explicit direction overrides on an edition. */
	:global(html:not([dir='rtl'])) a[rel='prev'] svg,
	:global(html[dir='rtl']) a[rel='next'] svg {
		transform: rotate(180deg);
	}
	a:is(:hover, :focus-visible) {
		background: var(--ms-surface-muted);
		border-color: color-mix(in srgb, var(--ms-accent) 50%, var(--ms-border));
		color: var(--ms-active-text);
	}
	@media (prefers-reduced-motion: no-preference) {
		a {
			transition:
				color 160ms,
				background-color 160ms,
				border-color 160ms;
		}
	}
	@media (width < 36rem) {
		nav {
			grid-template-columns: minmax(0, 1fr);
		}
		a[rel='next'] {
			grid-column: 1;
		}
	}
	@media print {
		nav {
			display: none;
		}
	}
</style>
