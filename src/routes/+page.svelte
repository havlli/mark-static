<script>
	import { getDocs } from '#lib/docs-context.js';
	import DocsLayout from './content/+layout.svelte';
	import ArticleLayout from './content/[...slug]/+layout.svelte';
	import Article from './content/[...slug]/+page.svelte';

	import { firstPageRoute } from 'virtual:mark-static/content';
	import BaseAnchor from '#lib/shared/BaseAnchor.svelte';
	import PreviewIssues from '#lib/shared/PreviewIssues.svelte';
	import { homepage, repositoryUrl } from '#lib/site-config.js';

	// The public site keeps its landing page outside the packaged application.
	const homes = import.meta.glob('/src/website/Home.svelte', { eager: true, import: 'default' });
	const Home = homes['/src/website/Home.svelte'];
	const docs = getDocs();
	const messages = $derived(docs().messages);

	let { data } = $props();
	const title = $derived(homepage.title || messages.homeTitle);
	const description = $derived(homepage.description || messages.homeDescription);
	const primaryLabel = $derived(homepage.primaryLabel || messages.documentation);
	const secondaryHref = homepage.secondaryHref || repositoryUrl;
	const secondaryLabel = $derived(homepage.secondaryLabel || messages.viewSource);
</script>

{#if data.page || docs().edition.overview}
	<DocsLayout>
		<ArticleLayout><Article {data} /></ArticleLayout>
	</DocsLayout>
{:else if Home}
	<Home {firstPageRoute} {data} />
{:else}
	<main
		class={[
			'container h-full mx-auto flex justify-center',
			(import.meta.env.DEV || import.meta.env.MARK_STATIC_REVIEW) && data.preview
				? 'items-center-safe overflow-y-auto'
				: 'items-center'
		]}
	>
		<section class="py-16 text-center max-w-[700px] p-3 relative">
			<section class="animated-bg w-[10rem] h-[10rem] md:w-[20rem] md:h-[20rem]"></section>
			<h1 class="h1 !text-4xl md:!text-5xl mb-4">{title}</h1>
			<p class="text-xl mb-8">{description}</p>
			{#if (import.meta.env.DEV || import.meta.env.MARK_STATIC_REVIEW) && data.preview}
				<PreviewIssues report={data.preview} />
			{/if}
			<div class="flex flex-wrap justify-center gap-5 relative">
				<BaseAnchor
					target={firstPageRoute}
					classes="btn bg-primary-400-500-token text-token py-2 px-4 rounded"
				>
					{primaryLabel}
				</BaseAnchor>
				{#if secondaryHref}
					<BaseAnchor
						target={secondaryHref}
						classes="btn bg-gray-800 dark:bg-gray-600 text-white py-2 px-4 rounded"
					>
						{secondaryLabel}
					</BaseAnchor>
				{/if}
			</div>
		</section>
	</main>
{/if}

<style>
	.animated-bg {
		position: absolute;
		width: 10rem;
		height: 10rem;
		top: 50%;
		left: 50%;
		margin-left: -5rem;
		margin-top: -5rem;
		z-index: -1;
		border-radius: 9999px;
		--tw-blur: blur(50px);
		filter: var(--tw-blur) var(--tw-brightness) var(--tw-contrast) var(--tw-grayscale)
			var(--tw-hue-rotate) var(--tw-invert) var(--tw-saturate) var(--tw-sepia) var(--tw-drop-shadow);
		transition-property: all;
		transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);
		transition-duration: 0.15s;
		animation:
			pulse 5s cubic-bezier(0, 0, 0, 0.5) infinite,
			glow 5s linear infinite;

		@media (min-width: 768px) {
			width: 20rem;
			height: 20rem;
			top: 50%;
			left: 50%;
			margin-left: -10rem;
			margin-top: -10rem;
		}
	}

	@keyframes glow {
		0% {
			background-color: rgb(var(--color-primary-500) / 0.2);
		}

		33% {
			background-color: rgb(var(--color-secondary-500) / 0.2);
		}

		66% {
			background-color: rgb(var(--color-tertiary-500) / 0.2);
		}

		to {
			background-color: rgb(var(--color-primary-500) / 0.2);
		}
	}

	@keyframes pulse {
		50% {
			transform: scale(1.5);
		}
	}
</style>
