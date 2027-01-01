<script>
	/* global Blob, URL */
	import { onDestroy, onMount } from 'svelte';
	import { readerClient } from './try-client.js';

	let { text = $bindable(''), path, snapshot, apply, cancel } = $props();
	let textarea = $state();
	let url = $state('');
	let message = $state('');
	let client, initializing, timer, running, queued;
	let version = 0;

	onMount(() => {
		textarea.focus();
		client = readerClient();
		// A separate local worker can be cancelled even if a large manual
		// is still rendering. It never has access to a GitHub loader.
		if (snapshot) initializing = client.request({ files: snapshot.snapshot, saved: snapshot });
		initializing?.catch(() => {});
	});

	onDestroy(() => {
		version++;
		globalThis.clearTimeout(timer);
		queued = null;
		client?.close();
	});

	async function render() {
		if (running || !queued) return;
		running = true;
		const { id, value } = queued;
		queued = null;
		try {
			const initial = await initializing;
			if (initial?.error) throw new Error(initial.error);
			if (id !== version) return;
			const data = await client.request(
				path
					? { live: true, edit: { path, text: value } }
					: { live: true, files: [{ path: 'index.md', file: new Blob([value]) }] }
			);
			if (id !== version) return;
			if (!data.preview) throw new Error(data.error || 'Check the Markdown to preview this draft.');
			url = URL.createObjectURL(data.preview) + (data.anchor ? '#' + data.anchor : '');
			message = '';
		} catch (error) {
			if (id === version) {
				url = '';
				message = error.message;
			}
		} finally {
			running = false;
			if (queued) render();
		}
	}

	$effect(() => {
		const value = text;
		const id = ++version;
		globalThis.clearTimeout(timer);
		queued = null;
		if (!value.trim()) {
			url = '';
			message = 'Type or paste Markdown to see it here.';
			return;
		}
		timer = globalThis.setTimeout(() => {
			queued = { id, value };
			render();
		}, 250);
	});
	$effect(() => {
		const current = url;
		return () => {
			if (current) URL.revokeObjectURL(current.split('#')[0]);
		};
	});
</script>

<div class="editor">
	<label for="try-markdown">{path ? 'Edit ' + path : 'Paste Markdown'}</label>
	<div class="split">
		<textarea
			id="try-markdown"
			bind:this={textarea}
			bind:value={text}
			spellcheck="false"
			placeholder="# My guide&#10;&#10;Write or paste Markdown here…"></textarea>
		{#if url}
			<iframe
				title="Live Markdown preview"
				sandbox="allow-scripts"
				referrerpolicy="no-referrer"
				src={url}
			></iframe>
		{:else}
			<p role="status">{message || 'Preparing preview…'}</p>
		{/if}
	</div>
	<div class="buttons">
		<button class="primary" type="button" disabled={!text.trim()} onclick={apply}>
			{path ? 'Apply changes' : 'Preview Markdown'}
		</button>
		<button type="button" onclick={cancel}>Cancel</button>
	</div>
</div>

<style>
	.editor {
		display: grid;
		gap: 14px;
		padding: clamp(14px, 3vw, 26px);
	}
	label {
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	.split {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 12px;
	}
	textarea,
	iframe,
	p {
		width: 100%;
		min-width: 0;
		border-radius: 10px;
		height: clamp(340px, 56dvh, 640px);
	}
	textarea {
		padding: 16px;
		background: #202121;
		color: #fafaf8;
		resize: vertical;
		font: 16px/1.6 var(--mono);
	}
	textarea::placeholder {
		color: #b6b8b8;
	}
	iframe,
	p {
		border: 1px solid var(--rule);
	}
	p {
		padding: 18px;
		font-size: 15px;
		color: var(--subtle);
	}
	.buttons {
		display: flex;
		gap: 10px;
		flex-wrap: wrap;
	}
	button {
		min-height: 44px;
		padding: 8px 17px;
		border: 1px solid var(--rule);
		border-radius: 9px;
		font: inherit;
		font-size: 15px;
		font-weight: 550;
		cursor: pointer;
	}
	.primary {
		background: #d33e0d;
		color: white;
		border-color: transparent;
	}
	:disabled {
		opacity: 0.6;
		cursor: default;
	}
	:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 3px;
	}
	@media (max-width: 720px) {
		.split {
			grid-template-columns: minmax(0, 1fr);
		}
		textarea,
		iframe,
		p {
			height: clamp(180px, 32dvh, 360px);
		}
	}
</style>
