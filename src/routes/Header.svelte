<script>
	import { onMount } from 'svelte';
	import BaseAnchor from '#lib/shared/BaseAnchor.svelte';
	import { getDocs } from '#lib/docs-context.js';
	import EditionMenu from '#lib/shared/EditionMenu.svelte';
	import { repositoryUrl, siteName } from '#lib/site-config.js';
	import DarkModeToggle from '#lib/shared/ui/DarkModeToggle.svelte';
	import { isDrawerOpen, isSearchOpen } from '#lib/shared/ui/ui-store.js';

	const docs = getDocs();
	const { edition, firstPageRoute, languages, versions, messages } = $derived(docs());
	const multiple = $derived(versions.length > 1 || languages.length > 1);

	const handleKeydown = (event) => {
		if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
			event.preventDefault();
			handleSearchClick();
		}
	};
	const handleSearchClick = () => isSearchOpen.set(true);

	onMount(() => {
		document.addEventListener('keydown', handleKeydown);
		return () => document.removeEventListener('keydown', handleKeydown);
	});
</script>

<header
	class="site-header fixed z-39 flex w-full h-[74px] justify-between px-2 sm:px-4 gap-1 items-center border-b"
>
	<div class="flex min-w-0 items-center gap-2 sm:gap-6 ps-1">
		<button
			class="lg:hidden"
			type="button"
			aria-label={messages.openMenu}
			aria-controls="mobile-navigation"
			aria-expanded={$isDrawerOpen}
			onclick={() => isDrawerOpen.set(true)}
		>
			<i class="fa-solid fa-bars text-base mt-1 pl-1"></i>
		</button>
		<BaseAnchor
			target={edition.prefix ? (edition.overview?.route ?? firstPageRoute) : '/'}
			classes="truncate text-lg sm:text-2xl font-heading-token font-bold underline decoration-double decoration-1 decoration-primary-500"
		>
			{siteName}
		</BaseAnchor>
	</div>
	<nav class="flex shrink-0 gap-0.5 sm:gap-1.5 items-center">
		<BaseAnchor
			classes={multiple
				? 'btn hover:variant-soft-primary hidden lg:flex'
				: 'btn hover:variant-soft-primary flex justify-center'}
			ariaLabel={messages.documentation}
			target={firstPageRoute}
		>
			<span class="hidden sm:inline">{messages.documentation}</span>
			<i class="fa-solid fa-book sm:!hidden !m-0"></i>
		</BaseAnchor>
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
		<div class="md:inline md:ms-2">
			<button
				class="btn max-sm:!px-3 header-search-button variant-soft hover:variant-soft-primary"
				type="button"
				aria-label={messages.openSearch}
				aria-controls="site-search-dialog"
				aria-expanded={$isSearchOpen}
				aria-haspopup="dialog"
				aria-keyshortcuts="Control+K Meta+K"
				onclick={handleSearchClick}
			>
				<i class="fa-solid fa-magnifying-glass text-sm"></i>
				<small class="hidden md:inline-block">Ctrl/Cmd+K</small>
			</button>
		</div>
		<div class="hidden sm:inline-flex space-x-4">
			{#if repositoryUrl}
				<BaseAnchor
					target={repositoryUrl}
					classes="btn-icon hover:variant-soft-primary"
					ariaLabel={messages.repository.replace('{name}', () => siteName)}
				>
					<i class="fa-brands fa-github text-lg pt-0.5"></i>
				</BaseAnchor>
			{/if}
		</div>
		<div class="inline-flex items-center px-1 sm:px-2">
			<DarkModeToggle />
		</div>
	</nav>
</header>
