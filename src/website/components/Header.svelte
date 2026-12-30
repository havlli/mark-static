<script>
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import DarkModeToggle from '#lib/shared/ui/DarkModeToggle.svelte';
	import { isDrawerOpen, isSearchOpen } from '#lib/shared/ui/ui-store.js';
	import Mark from '../Mark.svelte';
	import { version } from '../../../package.json';
	import fonts from '../fonts/home.css?url';
	import '../site.css';

	let { site, firstPageRoute, openSearch, openMenu, messages } = $props();
	const landing = $derived(page.route.id === '/');
	function shortcut(event) {
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
			event.preventDefault();
			openSearch();
		}
	}
</script>

<svelte:head>
	<link rel="stylesheet" href={fonts} />
	<script>
		// Start decoding both embedded faces before the first layout.
		Promise.allSettled([
			document.fonts.load('635 1em Geist'),
			document.fonts.load('italic 1em "Instrument Serif"')
		]);
		if (/Mac|iPhone|iPad/.test(navigator.platform)) {
			document.documentElement.classList.add('apple-keys');
		}
	</script>
</svelte:head>

<svelte:window onkeydown={shortcut} />
<header class={['masthead', { reading: !landing }]}>
	<nav aria-label="Main">
		<a href={resolve('/')} class="wordmark"><Mark />{site.name}</a>
		<a class="release" href="https://www.npmjs.com/package/mark-static">v{version}</a>
		<div class="links">
			<a
				class="docs"
				aria-current={page.data.page ? 'true' : undefined}
				href={resolve(firstPageRoute.slice(1))}
			>
				Documentation
			</a>
			<button
				type="button"
				class="search"
				aria-label="Search documentation"
				aria-controls="site-search-dialog"
				aria-expanded={$isSearchOpen}
				aria-haspopup="dialog"
				aria-keyshortcuts="Control+K Meta+K"
				onclick={openSearch}
			>
				<svg
					width="17"
					height="17"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					aria-hidden="true"
				>
					<circle cx="10.5" cy="10.5" r="7.5" /><path d="m16 16 5 5" stroke-linecap="round" />
				</svg>
				<span>Search docs</span><kbd aria-hidden="true">K</kbd>
			</button>
			<a class="icon" aria-label="GitHub repository" rel="external" href={site.repositoryUrl}>
				<i class="fa-brands fa-github" aria-hidden="true"></i>
			</a>
			<DarkModeToggle />
			<button
				type="button"
				class="icon menu"
				onclick={openMenu}
				aria-label={messages.openMenu}
				aria-expanded={$isDrawerOpen}
				aria-controls="mobile-navigation"
				aria-haspopup="dialog"
			>
				<i class="fa-solid fa-bars" aria-hidden="true"></i>
			</button>
		</div>
	</nav>
</header>

<style>
	.masthead {
		position: fixed;
		inset: 0 0 auto;
		z-index: 39;
		height: 74px;
		color: var(--ink);
		background: var(--paper);
		font-family: 'Geist', sans-serif;
		border-bottom: 1px solid var(--rule);
	}
	nav,
	.links,
	.wordmark,
	.search,
	.icon {
		display: flex;
		align-items: center;
	}
	nav {
		width: min(1184px, 91%);
		height: 100%;
		margin: auto;
	}
	.reading nav {
		width: calc(100% - 2 * var(--docs-gutter));
	}
	.docs[aria-current] {
		color: var(--accent);
	}
	.wordmark {
		gap: 9px;
		font-size: 24px;
		font-weight: 720;
		letter-spacing: -0.06em;
	}
	a {
		text-decoration: none;
		color: inherit;
	}
	.release {
		margin-left: 12px;
		font: 12px var(--mono);
		color: var(--subtle);
		border: 1px solid var(--rule);
		border-radius: 6px;
		padding: 3px 6px;
	}
	.links {
		margin-left: auto;
		gap: 24px;
	}
	.docs {
		font-weight: 530;
		font-size: 15px;
	}
	.search {
		font-size: 14px;
		gap: 9px;
		padding: 8px 10px 8px 12px;
		color: var(--subtle);
		border: 1px solid var(--rule);
		background: var(--panel);
		border-radius: 9px;
	}
	kbd {
		font:
			12px 'Geist',
			sans-serif;
		line-height: 18px;
		border: 1px solid var(--rule);
		border-radius: 4px;
		padding: 0 5px;
		margin-left: 24px;
	}
	kbd::before {
		content: 'Ctrl ';
	}
	:global(.apple-keys) kbd::before {
		content: '⌘ ';
	}
	.icon {
		font-size: 22px;
		justify-content: center;
		min-height: 42px;
	}
	.menu {
		display: none;
	}
	.links :global(.lightswitch-track) {
		margin-left: -6px;
	}
	.masthead :is(a, button):hover {
		color: var(--accent);
	}
	@media (800px < width < 64rem) {
		.reading .links {
			gap: 16px;
		}
	}
	@media (width < 64rem) {
		.reading .menu {
			display: flex;
			font-size: 18px;
		}
	}
	@media (max-width: 800px) {
		.links {
			gap: 14px;
		}
		.search span,
		kbd {
			display: none;
		}
		.search {
			padding: 10px;
			background: none;
			border: 0;
			color: inherit;
		}
	}
	@media (max-width: 600px) {
		.wordmark {
			font-size: 21px;
			gap: 6px;
		}
		.wordmark :global(svg) {
			width: 30px;
		}
		.docs,
		.release {
			display: none;
		}
		.menu {
			display: flex;
			font-size: 18px;
		}
		.links {
			gap: 12px;
		}
		.links :global(.lightswitch-track) {
			margin: 0;
		}
		.search {
			padding: 9px 5px;
		}
	}
	@media (max-width: 365px) {
		.links a.icon {
			display: none;
		}
	}
</style>
