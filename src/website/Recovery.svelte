<script>
	import { tick } from 'svelte';
	import alpine from './example/docs/alpine.svg?url';

	let { example } = $props();
	let link = $state(false);
	let image = $state(false);
	let destination = $state(false);
	const remaining = $derived(Number(!link) + Number(!image));
	const article = $derived.by(() => {
		if (destination) return example.destination;
		if (link && image) return example.repaired;
		if (link) return example.linkOnly;
		if (image) return example.imageOnly;
		return example.original;
	});

	function reset() {
		link = image = destination = false;
	}

	function followLinks(node) {
		async function follow(event) {
			if (!event.target.closest('a[href="#recovery-preview"]')) return;
			event.preventDefault();
			destination = !destination;
			await tick();
			node.focus({ preventScroll: true });
		}
		node.addEventListener('click', follow);
		return () => node.removeEventListener('click', follow);
	}
</script>

<div class="recovery">
	<div class="report">
		<div class="bar">
			<strong>Review report</strong>
			<button type="button" onclick={reset} disabled={remaining === 2}>
				<svg
					width="16"
					height="16"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.8"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path d="M3 11a9 9 0 1 1 2.3 7M3 4v7h7" />
				</svg>
				Reset
			</button>
		</div>
		<fieldset onchange={() => (destination = false)}>
			<legend>Suggested repairs for <code>{example.source}</code></legend>
			<label class={{ chosen: link }}>
				<input type="checkbox" bind:checked={link} />
				<span>
					<strong>Use the local page</strong>
					<span class="reason">The link text matches the title “Lake loop”.</span>
					<code><s>{example.link.from}</s> → {example.link.to}</code>
				</span>
			</label>
			<label class={{ chosen: image }}>
				<input type="checkbox" bind:checked={image} />
				<span>
					<strong>Embed the image from a trusted site</strong>
					<span class="reason">
						The original website still hosts <code>{example.image.from}</code>.
					</span>
					<code>{example.image.to}</code>
				</span>
			</label>
		</fieldset>
	</div>
	<div class="reader">
		<div class="bar">
			<strong>Reader preview</strong>
			<span class={['count', { resolved: !remaining }]} role="status">
				{#if remaining === 2}2 issues{:else if remaining}1 issue left{:else}Both issues fixed{/if}
			</span>
		</div>
		<article
			id="recovery-preview"
			aria-label={destination ? 'Lake loop' : 'Weekend guide'}
			tabindex="-1"
			{@attach followLinks}
		>
			<!-- eslint-disable-next-line svelte/no-at-html-tags -- Only compiler-sanitized example articles. -->
			{@html article.replace('src="/content/alpine.svg"', 'src="' + alpine + '"')}
		</article>
	</div>
</div>

<style>
	.recovery {
		display: grid;
		grid-template-columns: 1fr 1.05fr;
		margin: 32px 0 14px;
		background: var(--panel);
		border-radius: 18px;
		box-shadow:
			0 0 0 1px var(--rule),
			0 18px 42px -26px #47200638;
		overflow: hidden;
	}
	.report,
	.reader {
		min-width: 0;
	}
	.report {
		background: #202121;
		color: #fafaf8;
	}
	.bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 0 24px;
		height: 56px;
		border-bottom: 1px solid var(--rule);
	}
	.report .bar {
		background: #272929;
		border-color: #ffffff20;
	}
	strong {
		font-size: 16px;
		font-weight: 610;
		line-height: 1.35;
		letter-spacing: -0.02em;
	}
	button {
		display: flex;
		align-items: center;
		min-height: 40px;
		gap: 6px;
		font-size: 14px;
	}
	button:disabled {
		color: #a4aaa9;
		cursor: default;
	}
	button:enabled:hover {
		color: #ff996d;
	}
	fieldset {
		min-width: 0;
		margin: 22px 24px 24px;
	}
	legend,
	.reason {
		color: #c3c6c5;
		font-size: 14px;
		line-height: 1.45;
	}
	legend {
		margin-bottom: 14px;
	}
	code {
		font: 13px/1.5 var(--mono);
		overflow-wrap: anywhere;
	}
	label {
		display: flex;
		gap: 12px;
		padding: 16px;
		border: 1px solid #525554;
		border-radius: 10px;
		cursor: pointer;
	}
	label + label {
		margin-top: 12px;
	}
	label:hover {
		background: #ffffff08;
		border-color: #868c89;
	}
	label.chosen {
		background: #a3d8c40d;
		border-color: #86c3aa;
	}
	input {
		width: 18px;
		height: 18px;
		flex: none;
		margin-top: 2px;
		accent-color: #a3d8c4;
		cursor: pointer;
	}
	.reason {
		display: block;
		margin: 4px 0 8px;
	}
	label span > code {
		color: #a3d8c4;
	}
	label s {
		color: #ffb59a;
	}
	.count {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		font-size: 14px;
		font-weight: 550;
		color: var(--accent);
	}
	.count::before {
		content: '';
		width: 7px;
		height: 7px;
		background: currentColor;
		border-radius: 50%;
	}
	.resolved {
		color: #167052;
	}
	:global(.dark) .resolved {
		color: #a3d8c4;
	}
	article {
		padding: 24px;
		font-size: 16px;
		line-height: 1.55;
	}
	article:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -4px;
	}
	article :global(h3) {
		font-size: clamp(24px, 2.8vw, 30px);
		font-weight: 650;
		letter-spacing: -0.04em;
		line-height: 1.2;
		margin: 0 0 10px;
	}
	article :global(p) {
		color: var(--subtle);
		margin: 0 0 14px;
	}
	article :global(p:last-child) {
		margin: 0;
	}
	article :global(img),
	article :global([data-example-issue='image']) {
		display: grid;
		place-items: center;
		width: 100%;
		aspect-ratio: 960 / 340;
		border-radius: 8px;
	}
	article :global([data-example-issue]) {
		background: color-mix(in srgb, var(--accent) 8%, transparent);
		color: var(--accent);
	}
	article :global([data-example-issue='image']) {
		border: 1px dashed currentColor;
		font-size: 14px;
		padding: 8px;
		text-align: center;
	}
	article :global([data-example-issue='link']) {
		border-bottom: 2px dotted currentColor;
	}
	article :global([data-example-issue='link'])::after {
		content: ' ⚠';
	}
	article :global(a) {
		color: var(--accent);
		text-decoration: underline;
		text-underline-offset: 3px;
		font-weight: 550;
	}
	article :global(a:hover) {
		text-decoration-thickness: 2px;
	}
	@media (max-width: 880px) {
		.recovery {
			grid-template-columns: 1fr;
		}
	}
	@media (max-width: 540px) {
		.bar {
			padding: 0 16px;
			height: 50px;
		}
		fieldset {
			margin: 16px;
		}
		label {
			padding: 12px;
			gap: 10px;
		}
		article {
			padding: 16px;
		}
		.count,
		code {
			font-size: 12px;
		}
	}
</style>
