<script>
	import { getDocs } from '#lib/docs-context.js';
	import { siteName } from '#lib/site-config.js';
	import BaseAnchor from './BaseAnchor.svelte';
	import PreviewIssues from './PreviewIssues.svelte';

	let { overview, data } = $props();
	const docs = getDocs();
	const messages = $derived(docs().messages);
	const title = $derived(overview.title || messages.documentation);
	const [start, ...topics] = $derived(overview.links);
</script>

<svelte:head>
	<title>{title === siteName ? title : title + ' | ' + siteName}</title>
	{#if overview.description}
		<meta name="description" content={overview.description} />
	{/if}
</svelte:head>

<article class="mx-auto max-w-[46rem] py-4 sm:py-10">
	{#if (import.meta.env.DEV || import.meta.env.MARK_STATIC_REVIEW) && data.preview}
		<PreviewIssues report={data.preview} />
	{/if}
	<section class="page-content ms-overview">
		{#if data.content}
			<!-- eslint-disable-next-line svelte/no-at-html-tags -- Preserve sanitized, authored anchors on otherwise empty pages. -->
			{@html data.content}
		{/if}
		<h1 class="h1 text-balance">{title}</h1>
		{#if overview.description}
			<p class="max-w-prose text-lg leading-relaxed">{overview.description}</p>
		{/if}
		{#if start}
			<BaseAnchor target={start.route} classes="ms-start">
				<span class="flex min-w-0 flex-col gap-2">
					<span class="text-xs font-bold uppercase tracking-widest">{messages.startHere}</span>
					<strong class="text-2xl">{start.title}</strong>
					{#if start.description}<span>{start.description}</span>{/if}
				</span>
				<i aria-hidden="true" class="fa-solid fa-arrow-right rtl:rotate-180"></i>
			</BaseAnchor>
		{/if}
		{#if topics.length}
			<h2>{messages.explore}</h2>
			<nav aria-label={messages.explore} class="grid gap-x-8 sm:grid-cols-2">
				{#each topics as topic (topic.route)}
					<BaseAnchor target={topic.route} classes="ms-topic">
						<span class="flex min-w-0 flex-col gap-1">
							{#if topic.section}<span class="text-sm">{topic.section}</span>{/if}
							<strong>{topic.title}</strong>
						</span>
						<i aria-hidden="true" class="fa-solid fa-chevron-right rtl:rotate-180 text-xs"></i>
					</BaseAnchor>
				{/each}
			</nav>
		{/if}
	</section>
</article>

<style>
	.ms-overview {
		overflow-wrap: anywhere;
	}

	.ms-overview :global(*) {
		margin-bottom: 0;
	}

	.ms-overview p,
	.ms-overview :global(a span span) {
		color: var(--ms-text-muted);
	}

	.ms-overview h2 {
		font-size: 1.25rem;
		font-weight: 600;
		border: none;
	}

	.ms-overview :global(a) {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		color: var(--ms-text);
	}

	.ms-overview :global(.ms-start) {
		margin: 2rem 0 2.5rem;
		padding: clamp(1rem, 3vw, 2rem);
		border: 1px solid color-mix(in oklab, var(--ms-accent) 45%, var(--ms-border));
		border-radius: var(--ms-radius-lg);
		background: color-mix(in oklab, var(--ms-accent) 9%, var(--ms-surface));
	}

	.ms-overview :global(.ms-topic) {
		padding: 1.25rem 0;
		border-top: 1px solid var(--ms-border);
	}

	.ms-overview :global(a:hover strong) {
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}
</style>
