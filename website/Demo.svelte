<script>
	import { createSearch } from '#lib/search.js';
	import alpine from './example/docs/alpine.svg?url';

	let { files, searchIndex } = $props();
	const search = $derived(createSearch(searchIndex));
	let route = $state('/');
	let query = $state('');
	const current = $derived(files.find((file) => file.route === route));
	const results = $derived(search(query));
	let input;
	let heading;

	function choose(next) {
		route = next;
		query = '';
	}
	function openPage(next) {
		choose(next);
		heading.focus({ preventScroll: true });
	}
	function followLinks(node) {
		function follow(event) {
			const link = event.target.closest('a');
			if (!link) return;
			const file = files.find((item) => '#' + item.id === link.hash);
			if (file) {
				event.preventDefault();
				openPage(file.route);
			}
		}
		node.addEventListener('click', follow);
		return () => node.removeEventListener('click', follow);
	}
	function keydown(event) {
		if (event.isComposing) return;
		if (event.key === 'Escape') {
			query = '';
			input.focus();
		}
		if (event.key === 'Enter' && query.trim() && results.length) openPage(results[0].entry.route);
	}
</script>

<section class="example" aria-label="Interactive Markdown example">
	<div class="editor">
		<div class="bar" role="group" aria-label="Choose a Markdown file">
			<span class="folder">
				<svg
					width="17"
					height="17"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.7"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path d="M2 7V5a1 1 0 0 1 1-1h6l3 3h9a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z" />
				</svg>
				docs/
			</span>
			{#each files as file (file.route)}
				<button
					type="button"
					id={file.id}
					aria-pressed={file === current}
					onclick={() => choose(file.route)}
				>
					{file.sourcePath}
				</button>
			{/each}
		</div>
		<!-- eslint-disable svelte/no-at-html-tags -- Escaped and highlighted at build time. -->
		<pre aria-label="Markdown source"><code
				>{#each current.source.split('\n') as line, i (i)}<span class="line" data-num={i + 1}
						>{@html line}</span
					>{/each}</code
			></pre>
		<!-- eslint-enable svelte/no-at-html-tags -->
	</div>
	<div class="reader">
		<div class="bar">
			<span class="guide-brand">
				<svg width="29" height="24" viewBox="0 0 32 26" fill="currentColor" aria-hidden="true">
					<path d="M1 22 13 3 19 13 23 7 32 22H26L23 16 19 22 13 12 7 22Z" />
				</svg>
				Trailbook
			</span>
			<label>
				<svg
					width="16"
					height="16"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					aria-hidden="true"
				>
					<circle cx="10.5" cy="10.5" r="7.5" /><path d="m16 16 5 5" stroke-linecap="round" />
				</svg>
				<input
					type="search"
					aria-label="Search the example guide"
					placeholder="Search guide…"
					bind:this={input}
					bind:value={query}
					onkeydown={keydown}
				/>
			</label>
		</div>
		<div class="pages">
			<nav aria-label="Example pages">
				{#each files as file (file.route)}
					<button
						type="button"
						aria-current={file === current && !query.trim() ? 'page' : undefined}
						onclick={() => choose(file.route)}
					>
						{file.title}
					</button>
				{/each}
			</nav>
			<div class="paper">
				<div class="sr-only" tabindex="-1" bind:this={heading} aria-live="polite">
					{query.trim() ? results.length + ' matching pages' : current.title}
				</div>
				{#if query.trim()}
					<div class="results">
						<h2>Search results</h2>
						{#each results as match (match.entry.route)}
							<button type="button" onclick={() => openPage(match.entry.route)}>
								{match.entry.title}
								{#if match.heading && match.heading !== match.entry.title}
									· {match.heading}
								{/if}
								{#if match.snippet}
									<span>
										{match.snippet.before}{#if match.snippet.match}<mark>
												{match.snippet.match}
											</mark>{/if}{match.snippet.after}
									</span>
								{/if}
							</button>
						{:else}
							<p>No matches. Try “trails” or “jacket”.</p>
						{/each}
					</div>
				{:else}
					<article {@attach followLinks}>
						<!-- eslint-disable-next-line svelte/no-at-html-tags -- Only compiler-sanitized example content. -->
						{@html current.article.replace('src="/content/alpine.svg"', 'src="' + alpine + '"')}
					</article>
				{/if}
			</div>
		</div>
	</div>
</section>

<style>
	.example {
		display: grid;
		grid-template-columns: 44fr 56fr;
		overflow: hidden;
		border-radius: 18px;
		background: var(--panel);
		box-shadow:
			0 0 0 1px var(--rule),
			0 30px 60px -26px #47200638,
			0 6px 16px -6px #47200618;
		text-align: left;
	}
	.editor,
	.reader {
		min-width: 0;
	}
	.bar {
		display: flex;
		align-items: center;
		height: 56px;
		border-bottom: 1px solid var(--rule);
	}
	.editor {
		background: #202121;
		color: #e7e7e7;
		font: 14px/1.76 var(--mono);
	}
	.editor .bar {
		color: #b6b8b8;
		font-size: 13px;
		border-color: #ffffff20;
		background: #272929;
	}
	.folder {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 0 22px;
	}
	.editor button {
		height: 100%;
		padding: 0 16px;
		border-bottom: 2px solid transparent;
	}
	.editor button:hover {
		color: white;
	}
	.editor button[aria-pressed='true'] {
		background: #ffffff0b;
		color: white;
		border-bottom-color: #ff7144;
	}
	.editor button:focus-visible {
		outline-offset: -4px;
	}
	pre {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font: inherit;
		margin: 0;
		padding: 26px 18px 26px 54px;
	}
	code {
		font: inherit;
	}
	.line {
		display: block;
		min-height: 1lh;
		position: relative;
	}
	.line::before {
		content: attr(data-num);
		white-space: nowrap;
		position: absolute;
		right: calc(100% + 20px);
		color: #898e8f;
		user-select: none;
	}
	.line :global(.hljs-section),
	.line :global(.hljs-bullet) {
		color: #ff996d;
		font-weight: 600;
	}
	.line :global(.hljs-string) {
		color: #a3d8c4;
	}
	.line :global(.hljs-link) {
		color: #eec58a;
		text-decoration: none;
	}
	.reader {
		color: var(--ink);
	}
	.reader .bar {
		justify-content: space-between;
		padding: 0 24px;
	}
	.guide-brand,
	label {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.guide-brand {
		font-size: 18px;
		font-weight: 690;
		letter-spacing: -0.045em;
	}
	.guide-brand svg {
		color: var(--accent);
	}
	label {
		color: var(--subtle);
		border: 1px solid var(--rule);
		background: var(--paper);
		border-radius: 7px;
		padding: 6px 10px;
	}
	input {
		background: transparent;
		min-width: 0;
		width: 130px;
		font-size: 13px;
	}
	input::placeholder {
		color: var(--subtle);
	}
	label:focus-within {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	input:focus-visible {
		outline: 0;
	}
	.pages {
		display: grid;
		grid-template-columns: 25% 1fr;
		min-height: 400px;
	}
	nav {
		display: flex;
		flex-direction: column;
		gap: 3px;
		border-right: 1px solid var(--rule);
		padding: 22px 12px;
	}
	nav button {
		text-align: left;
		font-size: 14px;
		padding: 8px 12px;
		border-radius: 6px;
		color: var(--subtle);
		font-weight: 510;
	}
	nav button:hover,
	.results button:hover {
		color: var(--accent);
	}
	nav button[aria-current] {
		color: var(--accent);
		background: color-mix(in srgb, var(--accent) 10%, transparent);
	}
	.paper {
		padding: 24px 28px 32px;
		min-width: 0;
		font-size: 15px;
		line-height: 1.55;
	}
	article :global(img) {
		border-radius: 8px;
		display: block;
		width: 100%;
		aspect-ratio: 960/340;
		margin-bottom: 18px;
	}
	article :global(h2),
	.results h2 {
		font-size: 30px;
		line-height: 1.2;
		letter-spacing: -0.045em;
		font-weight: 660;
		margin: 0 0 8px;
	}
	article :global(h3) {
		font-size: 18px;
		font-weight: 630;
		margin: 20px 0 6px;
		letter-spacing: -0.025em;
	}
	article :global(p),
	.results p {
		color: var(--subtle);
		margin: 0 0 10px;
	}
	article :global(ul) {
		list-style: disc;
		padding-left: 19px;
		margin: 0 0 12px;
	}
	article :global(a) {
		color: var(--accent);
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	article :global(a:hover) {
		text-decoration-thickness: 2px;
	}
	.results button {
		text-align: left;
		width: 100%;
		display: block;
		padding: 12px 0;
		border-bottom: 1px solid var(--rule);
	}
	.results mark {
		background: color-mix(in srgb, var(--heading) 25%, transparent);
		color: var(--ink);
	}
	.results span {
		color: var(--subtle);
		display: block;
		font-size: 13px;
	}
	@media (max-width: 1030px) {
		.folder {
			padding: 0 12px;
		}
		.editor button {
			padding: 0 11px;
		}
		.editor {
			font-size: 13px;
		}
		.paper {
			padding: 20px;
		}
		nav {
			padding: 20px 7px;
		}
		nav button {
			padding: 8px;
			font-size: 13px;
		}
	}
	@media (max-width: 880px) {
		.example {
			grid-template-columns: 1fr;
		}
		.editor {
			font-size: 14px;
		}
		.pages {
			min-height: 350px;
		}
		.folder,
		.editor button {
			padding: 0 18px;
		}
	}
	@media (max-width: 540px) {
		.bar {
			height: 48px;
		}
		.folder,
		.editor button {
			padding: 0 clamp(6px, 2.4vw, 14px);
		}
		.folder {
			gap: 5px;
		}
		.editor .bar,
		.editor {
			font-size: clamp(11px, 3.2vw, 14px);
		}
		pre {
			padding: 17px 11px 17px 35px;
		}
		.line::before {
			right: calc(100% + 11px);
		}
		.reader .bar {
			padding: 0 14px;
		}
		label {
			padding: 4px 7px;
		}
		input {
			width: 104px;
		}
		.pages {
			display: block;
			min-height: 310px;
		}
		nav {
			flex-direction: row;
			padding: 8px 10px 0;
			border: none;
		}
		.paper {
			padding: 14px;
		}
		.guide-brand {
			font-size: 16px;
			gap: 4px;
		}
	}
</style>
