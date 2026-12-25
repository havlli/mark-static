<script>
	import { getDocs } from '#lib/docs-context.js';
	import { onMount } from 'svelte';
	import { createSearch } from '#lib/search.js';
	import BaseAnchor from '#lib/shared/BaseAnchor.svelte';

	let { searchIndex, query = $bindable(''), onClose = () => {} } = $props();
	const docs = getDocs();
	const messages = $derived(docs().messages);
	const search = $derived(createSearch(searchIndex ?? [], docs().edition.locale));
	let searchInput;
	let results;
	const matches = $derived(search(query));
	const statusMessage = $derived.by(() => {
		if (!searchIndex) return messages.loadingSearch;
		const results = matches[0]?.fuzzy || matches[0]?.partial ? messages.closest : messages.found;
		return (query.trim() ? results : messages.available)
			.replace('{count}', String(matches.length))
			.replace('{query}', () => query);
	});

	function navigate(event) {
		if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
			return;
		if (event.key === 'Enter' && event.target === searchInput) {
			event.preventDefault();
			results.querySelector('a')?.click();
			return;
		}
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		const links = Array.from(results.querySelectorAll('a'));
		const current = links.indexOf(event.target);
		if (current === -1 && event.target !== searchInput) return;
		event.preventDefault();
		const next =
			event.key === 'ArrowDown' ? current + 1 : current === -1 ? links.length - 1 : current - 1;
		(links[next] ?? searchInput).focus();
	}

	$effect(() => {
		if (!searchIndex || !window.requestIdleCallback) return;
		const { prepare } = search;
		let handle = window.requestIdleCallback(warmUp);
		function warmUp(deadline) {
			if (!prepare(deadline)) handle = window.requestIdleCallback(warmUp);
		}
		return () => window.cancelIdleCallback(handle);
	});

	onMount(() => searchInput.focus());
</script>

<svelte:window onkeydown={navigate} />

<div
	class="card search-panel relative mt-4 flex w-full max-w-[800px] flex-col overflow-hidden shadow-xl sm:mt-8"
>
	<header class="flex items-center gap-3 px-4 py-2">
		<h2 id="site-search-title" class="sr-only">{messages.search}</h2>
		<label for="site-search-input" class="sr-only">{messages.search}</label>
		<i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
		<input
			id="site-search-input"
			type="search"
			placeholder={messages.placeholder}
			aria-controls="site-search-results"
			aria-describedby="site-search-status"
			data-autofocus
			bind:this={searchInput}
			bind:value={query}
			oninput={() => (results.scrollTop = 0)}
			class="min-w-0 flex-1 border-0 bg-transparent px-2 py-2 text-lg"
		/>
		<button
			type="button"
			class="btn-icon hover:variant-soft-primary"
			aria-label={messages.closeSearch}
			onclick={onClose}
		>
			<i class="fa-solid fa-xmark" aria-hidden="true"></i>
		</button>
	</header>
	<p id="site-search-status" class="status px-4 py-2 text-xs" aria-live="polite">{statusMessage}</p>
	<nav
		bind:this={results}
		id="site-search-results"
		aria-label={messages.results}
		class="min-h-0 max-h-[480px] overflow-y-auto p-2"
	>
		<ul>
			{#each matches as { entry, route, heading, snippet } (entry.route)}
				{const section = $derived(heading && heading !== entry.title)}
				{const path = $derived(section ? entry.breadcrumb : entry.breadcrumb.slice(0, -1))}
				<li>
					<BaseAnchor target={route} onclick={onClose} classes="search-result">
						{#if path.length}
							<span class="context text-xs">{path.join(' / ')}</span>
						{/if}
						<span class="font-semibold">{section ? heading : entry.title}</span>
						{#if snippet && (snippet.before || snippet.match || snippet.after)}
							<span class="excerpt text-sm">
								{snippet.before}{#if snippet.match}<mark>{snippet.match}</mark>{/if}{snippet.after}
							</span>
						{/if}
					</BaseAnchor>
				</li>
			{:else}
				{#if searchIndex}
					<li class="p-4 text-sm">
						{messages.empty} <code class="code">{query}</code>.
					</li>
				{/if}
			{/each}
		</ul>
	</nav>
	<footer class="hidden items-center gap-4 px-4 py-3 text-xs md:flex">
		<span><kbd class="kbd">↑</kbd> <kbd class="kbd">↓</kbd> {messages.navigate}</span>
		<span><kbd class="kbd">Enter</kbd> {messages.select}</span>
		<span><kbd class="kbd">Esc</kbd> {messages.close}</span>
	</footer>
</div>

<style>
	.search-panel {
		max-height: calc(100dvh - 3rem);
		background: var(--ms-surface-solid);
		overflow-wrap: anywhere;
	}

	.status,
	footer {
		background: var(--ms-surface-muted);
		color: var(--ms-text-muted);
	}

	nav :global(.search-result) {
		display: grid;
		gap: 0.25rem;
		padding: 0.75rem;
		border-radius: var(--ms-radius-md);
	}

	nav :global(.search-result:is(:hover, :focus-visible)) {
		background: color-mix(in oklab, var(--ms-accent) 12%, transparent);
	}

	.context {
		color: var(--ms-text-muted);
	}

	mark {
		background: color-mix(in oklab, var(--ms-accent) 25%, transparent);
		color: inherit;
		font-weight: 600;
	}
</style>
