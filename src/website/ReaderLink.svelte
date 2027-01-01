<script>
	/* global URL */
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { siteName } from '#lib/site-config.js';
	import Mark from './Mark.svelte';
	import { readerClient } from './try-client.js';

	let { source } = $props();
	let preview = $state('');
	let error = $state('');
	let client;

	async function open() {
		error = '';
		try {
			client = readerClient();
			const data = await client.request({ github: source.pinned });
			if (!client) return;
			if (!data.preview || data.pages !== 1)
				error = data.error || 'This link needs a single public Markdown file.';
			else preview = URL.createObjectURL(data.preview);
		} catch (cause) {
			error = cause.message || 'The reader could not start in this browser.';
		} finally {
			client?.close();
			client = undefined;
		}
	}

	onMount(() => {
		if (!source.error) open();
		return () => {
			client?.close();
			client = undefined;
			if (preview) URL.revokeObjectURL(preview);
		};
	});
</script>

<main class="reader-view">
	<header>
		<a class="home" href={resolve('/')} aria-label={'Back to ' + siteName}>
			<Mark /><span>{siteName}</span>
		</a>
		{#if source.pinned}
			<div class="file">
				<span>
					{source.project}
					<code title={'Commit ' + source.commit}>{source.commit.slice(0, 7)}</code>
				</span>
				<strong title={source.file}>{source.file}</strong>
			</div>
			<a
				class="github"
				href={source.url}
				target="_blank"
				rel="external noopener noreferrer"
				aria-label="View this revision on GitHub in a new tab"
			>
				<span>View on</span> GitHub ↗
			</a>
		{/if}
	</header>
	{#if source.error || error}
		<section>
			<h1>Unable to open this file</h1>
			<p role="alert">{source.error || error}</p>
			{#if source.error}
				<a href={resolve('/')}>Back to {siteName}</a>
			{:else}
				<button type="button" onclick={open}>Try again</button>
			{/if}
		</section>
	{:else if preview}
		<iframe
			title={source.file}
			sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
			referrerpolicy="no-referrer"
			src={preview + '#read=' + encodeURIComponent(source.heading ?? '')}
		></iframe>
	{:else}
		<p class="loading" role="status">Opening public Markdown from GitHub…</p>
	{/if}
</main>

<style>
	:global(body:has(.reader-view) .masthead) {
		display: none;
	}
	.reader-view {
		position: fixed;
		z-index: 40;
		inset: 0;
		display: grid;
		grid-template-rows: auto minmax(0, 1fr);
		grid-template-columns: minmax(0, 1fr);
		color: var(--ink);
		background: var(--paper);
		font-family: 'Geist', sans-serif;
	}
	header {
		display: flex;
		align-items: center;
		gap: clamp(12px, 2vw, 24px);
		padding: 12px clamp(14px, 4vw, 52px);
		border-bottom: 1px solid var(--rule);
	}
	a {
		color: inherit;
		text-decoration: none;
		white-space: nowrap;
	}
	a:hover {
		color: var(--accent);
	}
	:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 3px;
	}
	.home {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 21px;
		font-weight: 720;
		letter-spacing: -0.06em;
		min-height: 44px;
	}
	.file {
		flex: 1;
		min-width: 0;
		border-left: 1px solid var(--rule);
		padding-left: clamp(12px, 2vw, 24px);
	}
	.file span,
	strong {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.file span {
		color: var(--subtle);
		font-size: 13px;
	}
	code {
		font: 12px var(--mono);
		margin-left: 4px;
	}
	strong {
		font-size: 15px;
		font-weight: 580;
	}
	.github {
		font-size: 14px;
		font-weight: 550;
		padding-block: 12px;
	}
	iframe {
		width: 100%;
		height: 100%;
		border: none;
	}
	section,
	.loading {
		place-self: center;
		text-align: center;
		max-width: 460px;
		max-height: 100%;
		overflow: auto;
		padding: 24px;
		text-wrap: balance;
	}
	h1 {
		font-size: 28px;
		font-weight: 625;
		letter-spacing: -0.04em;
	}
	p {
		color: var(--subtle);
		line-height: 1.6;
		margin-block: 10px 24px;
	}
	button,
	section a {
		display: inline-block;
		background: var(--ink);
		color: var(--paper);
		padding: 10px 18px;
		border-radius: 9px;
		font-weight: 550;
		cursor: pointer;
	}
	button:hover,
	section a:hover {
		background: var(--accent);
		color: var(--paper);
	}
	@media (max-width: 600px) {
		.home span,
		.github span {
			display: none;
		}
		.file {
			border-left: none;
			padding-left: 0;
		}
	}
</style>
