<script>
	import { resolve } from '$app/paths';
	import { getDocs } from '#lib/docs-context.js';
	import BaseAnchor from '#lib/shared/BaseAnchor.svelte';
	import EditionMenu from '#lib/shared/EditionMenu.svelte';
	import { repositoryUrl, siteName } from '#lib/site-config.js';
	import DarkModeToggle from '#lib/shared/ui/DarkModeToggle.svelte';
	import { isDrawerOpen, isSearchOpen } from '#lib/shared/ui/ui-store.js';

	const docs = getDocs();
	const { edition, firstPageRoute, languages, versions, messages } = $derived(docs());
	const multiple = $derived(versions.length > 1 || languages.length > 1);
	const home = $derived(edition.prefix ? (edition.overview?.route ?? firstPageRoute) : '/');

	function shortcut(event) {
		if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
			event.preventDefault();
			isSearchOpen.set(true);
		}
	}
</script>

<svelte:head>
	<script>
		if (/Mac|iPhone|iPad/.test(navigator.platform)) {
			document.documentElement.classList.add('apple-keys');
		}
	</script>
</svelte:head>

<svelte:window onkeydown={shortcut} />
<header class={['site-header', { multiple }]}>
	<a class="name" href={resolve(home === '/' ? '/' : home.slice(1))}>{siteName}</a>
	<nav aria-label={messages.navigation}>
		<a class="docs" href={resolve(firstPageRoute === '/' ? '/' : firstPageRoute.slice(1))}>
			{messages.documentation}
		</a>
		{#if versions.length > 1}
			<EditionMenu
				label={messages.version}
				current={edition.versionLabel}
				icon="fa-code-branch"
				options={versions}
			/>
		{/if}
		{#if languages.length > 1}
			<EditionMenu
				label={messages.language}
				current={edition.localeLabel}
				icon="fa-globe"
				options={languages}
				language
			/>
		{/if}
		<button
			class="search"
			type="button"
			aria-label={messages.openSearch}
			aria-controls="site-search-dialog"
			aria-expanded={$isSearchOpen}
			aria-haspopup="dialog"
			aria-keyshortcuts="Control+K Meta+K"
			onclick={() => isSearchOpen.set(true)}
		>
			<i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
			<span>{messages.placeholder}</span><kbd aria-hidden="true" dir="ltr">K</kbd>
		</button>
		{#if repositoryUrl}
			<BaseAnchor
				classes="repository"
				target={repositoryUrl}
				ariaLabel={messages.repository.replace('{name}', () => siteName)}
			>
				<i class="fa-brands fa-github" aria-hidden="true"></i>
			</BaseAnchor>
		{/if}
		<DarkModeToggle />
		<button
			type="button"
			class="icon menu"
			aria-label={messages.openMenu}
			aria-controls="mobile-navigation"
			aria-expanded={$isDrawerOpen}
			aria-haspopup="dialog"
			onclick={() => isDrawerOpen.set(true)}
		>
			<i class="fa-solid fa-bars" aria-hidden="true"></i>
		</button>
	</nav>
</header>

<style>
	.site-header,
	nav,
	nav :global(.repository),
	.icon,
	.search {
		display: flex;
		align-items: center;
	}
	.site-header {
		position: fixed;
		inset: 0 0 auto;
		z-index: 39;
		height: 74px;
		padding-inline: var(--docs-gutter);
		border-bottom: 1px solid var(--ms-border);
		gap: 1rem;
	}
	a,
	nav :global(.repository) {
		color: inherit;
		text-decoration: none;
	}
	.name,
	.docs,
	.search span {
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
	.name {
		font-family: var(--ms-font-heading);
		font-size: clamp(1.25rem, 3vw, 1.5rem);
		font-weight: 720;
		letter-spacing: -0.05em;
	}
	nav {
		margin-inline-start: auto;
		gap: 1.5rem;
		flex: none;
	}
	.multiple nav {
		gap: 0.75rem;
	}
	.docs {
		font-size: 0.9375rem;
		font-weight: 530;
		color: var(--ms-active-text);
		max-width: 13rem;
	}
	.search {
		gap: 0.625rem;
		padding: 0.5rem 0.75rem;
		border: 1px solid var(--ms-border);
		background: var(--ms-surface-solid);
		border-radius: 9px;
		color: var(--ms-text-muted);
		font-size: 0.875rem;
	}
	.search span {
		max-width: 9rem;
	}
	kbd {
		font: 0.75rem/1.125rem var(--ms-font);
		white-space: nowrap;
		margin-inline-start: 1rem;
		border: 1px solid var(--ms-border);
		border-radius: 4px;
		padding-inline: 5px;
	}
	kbd::before {
		content: 'Ctrl ';
	}
	:global(.apple-keys) kbd::before {
		content: '⌘ ';
	}
	.icon,
	nav :global(.repository) {
		min-height: 42px;
		min-width: 1.5rem;
		font-size: 1.375rem;
		justify-content: center;
	}
	.menu {
		display: none;
		font-size: 1.125rem;
	}
	button {
		cursor: pointer;
	}
	a:hover,
	nav :global(.repository:hover),
	button:hover {
		color: var(--ms-active-text);
	}
	@media (width < 80rem) {
		.multiple .docs {
			display: none;
		}
	}
	@media (width < 64rem) {
		.multiple .search span,
		.multiple kbd {
			display: none;
		}
		.menu {
			display: flex;
		}
		nav {
			gap: 1rem;
		}
	}
	@media (width < 52rem) {
		.search span,
		kbd {
			display: none;
		}
		.search {
			padding: 0.625rem 0.375rem;
			border: 0;
			background: transparent;
			color: inherit;
		}
	}
	@media (width < 40rem) {
		.docs,
		.multiple nav :global(.repository) {
			display: none;
		}
		.multiple nav {
			gap: 0.25rem;
		}
	}
	@media (width < 23rem) {
		nav :global(.repository) {
			display: none;
		}
	}
</style>
