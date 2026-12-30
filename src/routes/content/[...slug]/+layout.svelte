<script>
	import { getDocs } from '#lib/docs-context.js';
	import { page } from '$app/state';
	import DocsHome from '#lib/shared/DocsHome.svelte';
	import ArticleOutline from '#lib/shared/ArticleOutline.svelte';

	const docs = getDocs();
	const messages = $derived(docs().messages);
	const overview = $derived(docs().edition.overview);
	const headings = $derived(page.data.page?.headings ?? []);

	let { children } = $props();
</script>

{#if overview && overview.route === (page.data.page?.route ?? '/')}
	<DocsHome {overview} data={page.data} />
{:else}
	<article class="docs-article flex w-full flex-col gap-6 items-start xl:flex-row xl:gap-10">
		<section class="docs-body w-full max-w-[56rem] min-w-0 mx-auto space-y-4 mb-10">
			{@render children()}
		</section>
		{#if headings.length}
			{#key page.data.page.route}
				<ArticleOutline {headings} label={messages.onThisPage} />
			{/key}
		{/if}
	</article>
{/if}
