<script>
	import { followArticle } from './outline.js';

	let { headings, label } = $props();
	const uid = $props.id();
	const id = 'ms-outline-' + uid;
	let current = $state(0);
	let open = $state(false);
	let aside;
	let toggle;

	function dismiss(event) {
		if (open && !aside.contains(event.target)) open = false;
	}
	function escape(event) {
		if (event.key === 'Escape' && open) {
			open = false;
			toggle.focus({ preventScroll: true });
		}
	}
</script>

<svelte:window onpointerdown={dismiss} onfocusin={dismiss} onkeydown={escape} />

<aside class={['article-outline', { open }]} bind:this={aside}>
	<p>{label}</p>
	<button
		type="button"
		bind:this={toggle}
		aria-expanded={open}
		aria-controls={id}
		onclick={() => (open = !open)}
	>
		{label}
		<span>{headings[current]?.title ?? ''}</span>
		<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
		</svg>
	</button>
	<nav {id} aria-label={label}>
		<div
			class="links"
			{@attach (node) => followArticle(node, headings, (index) => (current = index))}
		>
			{#each headings as heading, index (heading.id)}
				<a
					href={'#' + encodeURIComponent(heading.id)}
					style:--indent={Math.max(0, heading.depth - 2)}
					aria-current={index === current ? 'location' : undefined}
					onclick={() => (open = false)}
				>
					{heading.title}
				</a>
			{/each}
		</div>
	</nav>
</aside>

<style>
	.article-outline {
		position: sticky;
		top: var(--outline-top, 2.5rem);
		display: flex;
		flex-direction: column;
		flex: none;
		width: clamp(13rem, 17vw, 16rem);
		max-height: calc(100dvh - 74px - var(--outline-top, 2.5rem) - var(--outline-bottom, 2.5rem));
		font-size: 0.875rem;
		line-height: 1.45;
		color: var(--ms-text-muted);
	}
	p,
	button {
		color: var(--ms-text);
		font-weight: 600;
	}
	p {
		margin-bottom: 0.875rem;
	}
	button {
		display: none;
	}
	nav {
		overflow-y: auto;
		overscroll-behavior: contain;
		scrollbar-width: thin;
	}
	.links {
		position: relative;
		border-inline-start: 1px solid var(--ms-border);
		margin-inline-start: 1px;
	}
	.links::before {
		content: '';
		position: absolute;
		top: 0;
		inset-inline-start: -2px;
		width: 3px;
		height: var(--marker-height, 0);
		border-radius: 2px;
		transform: translateY(var(--marker-y, 0));
		background: var(--ms-accent);
	}
	a {
		display: block;
		padding: 0.375rem 0.875rem;
		padding-inline-start: calc(0.875rem + var(--indent) * 0.75rem);
		overflow-wrap: anywhere;
		color: inherit;
		text-decoration: none;
		border-start-end-radius: 6px;
		border-end-end-radius: 6px;
	}
	a:hover {
		color: var(--ms-text);
	}
	a:focus-visible {
		outline-offset: -2px;
	}
	a[aria-current] {
		color: var(--ms-active-text);
		background: color-mix(in srgb, var(--ms-accent) 8%, var(--ms-page-bg));
	}
	@media (prefers-reduced-motion: no-preference) {
		nav {
			scroll-behavior: smooth;
		}
		.links::before {
			transition:
				transform 260ms cubic-bezier(0.22, 1, 0.36, 1),
				height 180ms ease;
		}
		a {
			transition:
				color 160ms ease,
				background-color 200ms ease;
		}
		svg {
			transition: transform 180ms ease;
		}
	}
	@media (width < 80rem) and (prefers-reduced-motion: no-preference) {
		.open nav {
			animation: reveal 160ms ease-out;
		}
		@keyframes reveal {
			from {
				opacity: 0;
				transform: translateY(-4px);
			}
		}
	}
	@media (width < 80rem) {
		.article-outline {
			top: 0;
			order: -1;
			width: 100%;
			z-index: 10;
			max-height: none;
			background: var(--ms-page-bg);
			border-bottom: 1px solid var(--ms-border);
		}
		p,
		nav {
			display: none;
		}
		button {
			display: flex;
			align-items: center;
			gap: 0.75rem;
			min-height: 3rem;
			width: 100%;
			white-space: nowrap;
			cursor: pointer;
		}
		span {
			overflow: hidden;
			text-overflow: ellipsis;
			color: var(--ms-active-text);
			font-weight: 500;
		}
		svg {
			margin-inline-start: auto;
			flex: none;
		}
		.open svg {
			transform: rotate(180deg);
		}
		.open nav {
			display: block;
			position: absolute;
			top: 100%;
			width: 100%;
			max-height: min(60dvh, 26rem);
			padding: 0.75rem;
			background: var(--ms-surface-solid);
			border: 1px solid var(--ms-border);
			border-radius: var(--ms-radius-lg);
			box-shadow: var(--ms-shadow);
		}
		a {
			padding-block: 0.65rem;
		}
	}
</style>
