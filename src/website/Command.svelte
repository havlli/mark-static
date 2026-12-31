<script>
	import { onDestroy } from 'svelte';

	let { command } = $props();
	let code;
	let status = $state('');
	let timer;
	onDestroy(() => globalThis.clearTimeout(timer));

	async function copy() {
		globalThis.clearTimeout(timer);
		try {
			await window.navigator.clipboard.writeText(command);
			status = 'Copied';
		} catch {
			const range = document.createRange();
			range.selectNodeContents(code);
			const selection = window.getSelection();
			selection.removeAllRanges();
			selection.addRange(range);
			status = 'Select and copy';
		}
		timer = globalThis.setTimeout(() => (status = ''), 2400);
	}
</script>

<div class="command">
	<span class="prompt" aria-hidden="true">$</span>
	<code bind:this={code}>{command}</code>
	<button type="button" onclick={copy} aria-label={'Copy ' + command} title="Copy command">
		<svg
			width="18"
			height="18"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.7"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			{#if status === 'Copied'}
				<path d="m4 12 5 5L20 6" />
			{:else}
				<rect x="8" y="8" width="13" height="13" rx="2" />
				<path d="M16 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1" />
			{/if}
		</svg>
	</button>
	<span class="status" role="status">{status}</span>
</div>

<style>
	.command {
		display: flex;
		position: relative;
		align-items: center;
		gap: 12px;
		min-height: var(--command-height, 48px);
		padding: 4px 7px 4px 17px;
		background: #202120;
		border: 1px solid #393a39;
		color: #fafaf8;
		border-radius: 10px;
		font: var(--command-size, 14px)/1.5 var(--mono);
		text-align: left;
	}
	.prompt {
		color: #ff895a;
		font-weight: bold;
		user-select: none;
	}
	code {
		font: inherit;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		user-select: all;
	}
	button {
		display: grid;
		place-items: center;
		margin-left: auto;
		min-width: 36px;
		height: 36px;
		border-radius: 6px;
		color: #cdcecb;
	}
	button:hover {
		color: white;
		background: #393a39;
	}
	.status {
		position: absolute;
		bottom: calc(100% + 6px);
		right: 0;
		border-radius: 6px;
		background: #222;
		font:
			13px 'Geist',
			sans-serif;
	}
	.status:not(:empty) {
		padding: 5px 9px;
	}
	@media (max-width: 410px) {
		.command {
			font-size: clamp(11px, 3.55vw, 14px);
			gap: 7px;
			padding-left: 11px;
		}
	}
</style>
