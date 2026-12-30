<script>
	import { getDocs } from '#lib/docs-context.js';
	import { onDestroy, onMount } from 'svelte';
	import { afterNavigate, beforeNavigate } from '$app/navigation';
	import BaseAnchor from '#lib/shared/BaseAnchor.svelte';
	import ArticleNavigation from '#lib/shared/ArticleNavigation.svelte';
	import PreviewIssues from '#lib/shared/PreviewIssues.svelte';
	import { siteName } from '#lib/site-config.js';
	import '#lib/markdown/blocks.css';
	import { enhanceTabs } from '#lib/markdown/tabs.js';
	import { enhanceCopy } from '#lib/markdown/copy.js';
	import ImageModal from './ImageModal.svelte';

	const docs = getDocs();
	const { messages, previous, next } = $derived(docs());

	let { data } = $props();

	let article;
	let copyStatus;
	let tabs;
	$effect(() => {
		// The HTML can change without remounting this page (including live edits).
		if (!data.content) return;
		tabs = enhanceTabs(article, messages.tabs);
		const stopCopy = enhanceCopy(article, copyStatus, messages);
		return () => {
			stopCopy();
			tabs.destroy();
		};
	});
	afterNavigate(() => tabs?.reveal());

	let imageModal;
	let isImagePreviewOpen = $state(false);
	let imageTriggers = [];

	const setImagePreviewOpen = (value) => {
		isImagePreviewOpen = value;
	};

	const getImageLabel = (image) => {
		const alt = image.alt?.trim();
		return alt ? messages.openImage + ': ' + alt : messages.openImage;
	};

	const registerImageListeners = () => {
		unregisterImageListeners();

		const parsedImages = document.querySelectorAll('.page-content img');
		parsedImages.forEach((image) => {
			if (image.closest('a, button')) return;

			const parent = image.parentNode;
			if (!parent) return;

			const trigger = document.createElement('button');
			trigger.type = 'button';
			trigger.className = 'image-preview-trigger';
			trigger.setAttribute('aria-label', getImageLabel(image));

			const listener = () => imageModal?.handleImage(image);

			parent.insertBefore(trigger, image);
			trigger.appendChild(image);
			trigger.addEventListener('click', listener);
			imageTriggers.push({ trigger, image, listener });
		});
	};

	const unregisterImageListeners = () => {
		imageTriggers.forEach(({ trigger, image, listener }) => {
			trigger.removeEventListener('click', listener);

			if (trigger.parentNode) {
				trigger.parentNode.insertBefore(image, trigger);
				trigger.remove();
			}
		});
		imageTriggers = [];
	};

	onMount(() => registerImageListeners());
	afterNavigate(() => registerImageListeners());
	onDestroy(() => unregisterImageListeners());
	beforeNavigate(() => unregisterImageListeners());
</script>

<svelte:head>
	<title>{data.page.title} | {siteName}</title>
	{#if data.page.description}
		<meta name="description" content={data.page.description} />
	{/if}
</svelte:head>

<ImageModal bind:this={imageModal} onVisibilityChange={setImagePreviewOpen} />

<div inert={isImagePreviewOpen} aria-hidden={isImagePreviewOpen ? 'true' : undefined}>
	<nav aria-label={messages.breadcrumb} class="breadcrumbs flex flex-wrap items-center gap-2">
		{#each data.page.breadcrumb as item, index (`${item.route ?? item.title}-${index}`)}
			{#if index > 0}
				<span>/</span>
			{/if}
			{#if item.route && index < data.page.breadcrumb.length - 1}
				<BaseAnchor target={item.route} classes="hover:underline">{item.title}</BaseAnchor>
			{:else}
				<span>{item.title}</span>
			{/if}
		{/each}
	</nav>

	{#if (import.meta.env.DEV || import.meta.env.MARK_STATIC_REVIEW) && data.preview}
		<PreviewIssues report={data.preview} />
	{/if}

	<section class="page-content" bind:this={article}>
		<!-- eslint-disable-next-line svelte/no-at-html-tags -- Markdown HTML is sanitized in +page.server.js before rendering. -->
		{@html data.content}
	</section>
	<div class="ms-copy-status" role="status" bind:this={copyStatus}></div>
	{#if previous || next}
		<ArticleNavigation {previous} {next} {messages} />
	{/if}
</div>
