<script module>
	import { contentManifest } from 'virtual:mark-static/content';
	import { createReader } from '#lib/editions.js';
	import { site } from '#lib/site-config.js';
	import { asset } from '$app/paths';

	const read = createReader(contentManifest, site.docsLabel, async (file) => {
		const response = await globalThis.fetch(asset(file));
		if (!response.ok) throw new Error(response.statusText);
		return response.json();
	});
</script>

<script>
	import '../app.css';
	import { onMount } from 'svelte';
	import ThemeSlot from '#lib/shared/ThemeSlot.svelte';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { setDocs } from '#lib/docs-context.js';
	import Header from './Header.svelte';
	import SearchModal from './SearchModal.svelte';
	import SidebarLeft from '#lib/shared/sidebar/Sidebar.svelte';
	import DarkModeResolver from './DarkModeResolver.svelte';
	import { theme } from '#lib/site-config.js';
	import { isDrawerOpen, isSearchOpen } from '#lib/shared/ui/ui-store.js';
	import { focusTrap } from '#lib/shared/ui/focus-trap.js';

	let { children } = $props();
	const docs = $derived(read(page.data.page));
	setDocs(() => docs);
	const { firstPageRoute, loadSearch, messages, edition, languages, versions } = $derived(docs);
	const alternates = $derived(languages.filter((item) => item.matched));
	$effect(() => {
		document.documentElement.lang = edition.locale;
		document.documentElement.dir = edition.direction;
	});

	const isModalOpen = $derived($isSearchOpen || $isDrawerOpen);

	let query = $state('');
	function closeSearch() {
		isSearchOpen.set(false);
		query = '';
	}
	const closeDrawer = () => isDrawerOpen.set(false);

	const closeSearchFromBackdrop = (event) => {
		if (event.target === event.currentTarget) closeSearch();
	};

	const closeSearchFromBackdropKeydown = (event) => {
		if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
			event.preventDefault();
			closeSearch();
		}
	};

	const handleKeydown = (event) => {
		if (event.key === 'Escape') {
			closeSearch();
			closeDrawer();
		}
	};

	const applySiteTheme = () => {
		document.body.dataset.theme = theme.skeleton || 'wintry';
		document.body.dataset.msTheme = theme.preset || 'default';
		document.body.dataset.msBackground = theme.background || 'aurora';
	};

	onMount(() => {
		applySiteTheme();
		document.addEventListener('keydown', handleKeydown);

		return () => document.removeEventListener('keydown', handleKeydown);
	});
</script>

<svelte:head>
	{#if import.meta.env.MARK_STATIC_REVIEW}
		<meta name="robots" content="noindex, nofollow" />
	{/if}
	{#if alternates.length > 1}
		{#each alternates as item (item.locale)}
			<link
				rel="alternate"
				hreflang={item.locale}
				href={resolve(item.route === '/' ? '/' : item.route.slice(1))}
			/>
		{/each}
	{/if}
</svelte:head>

<DarkModeResolver />
{#if $isSearchOpen}
	<div
		id="site-search-dialog"
		class="modal-backdrop fixed inset-0 z-50 flex items-start justify-center px-4"
		role="dialog"
		aria-modal="true"
		aria-labelledby="site-search-title"
		tabindex="-1"
		{@attach focusTrap(closeSearch)}
		onclick={closeSearchFromBackdrop}
		onkeydown={closeSearchFromBackdropKeydown}
	>
		{#await loadSearch()}
			<SearchModal bind:query onClose={closeSearch} />
		{:then searchIndex}
			<ThemeSlot name="SearchModal" {edition} {messages} {searchIndex} onClose={closeSearch}>
				<SearchModal bind:query {searchIndex} onClose={closeSearch} />
			</ThemeSlot>
		{:catch}
			<div class="card mt-8 flex w-full max-w-[800px] items-center justify-between gap-4 p-4">
				<h2 id="site-search-title" role="alert">{messages.searchUnavailable}</h2>
				<button class="btn" type="button" onclick={closeSearch}>{messages.closeSearch}</button>
			</div>
		{/await}
	</div>
{/if}
{#if $isDrawerOpen}
	<div class="fixed inset-0 z-50 lg:hidden">
		<button
			type="button"
			class="modal-backdrop absolute inset-0"
			aria-label={messages.closeMenu}
			tabindex="-1"
			onclick={closeDrawer}
		></button>
		<div
			id="mobile-navigation"
			class="site-drawer relative h-full w-[80%] max-w-96 shadow-xl"
			role="dialog"
			aria-modal="true"
			aria-labelledby="mobile-navigation-title"
			tabindex="-1"
			{@attach focusTrap(closeDrawer)}
		>
			<div class="flex h-full flex-col">
				<div class="flex items-center justify-between border-b border-gray-500/20 p-3">
					<h2 id="mobile-navigation-title" class="font-bold">{messages.navigation}</h2>
					<button
						type="button"
						class="btn-icon hover:variant-soft-primary"
						aria-label={messages.closeMenu}
						onclick={closeDrawer}
					>
						<i class="fa-solid fa-xmark"></i>
					</button>
				</div>
				<div class="min-h-0 flex-1">
					<SidebarLeft />
				</div>
			</div>
		</div>
	</div>
{/if}
<div class="contents" inert={isModalOpen} aria-hidden={isModalOpen ? 'true' : undefined}>
	<ThemeSlot
		name="Header"
		{edition}
		{messages}
		{versions}
		{languages}
		{firstPageRoute}
		openSearch={() => isSearchOpen.set(true)}
		openMenu={() => isDrawerOpen.set(true)}
	>
		<Header />
	</ThemeSlot>
	<div class="flex-auto w-full h-full pt-[74px] flex overflow-hidden">
		{@render children()}
	</div>
</div>
