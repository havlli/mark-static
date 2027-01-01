<script>
	import Command from './Command.svelte';
	import { manualCommand } from './try-client.js';
	import { checkoutAdvice, reviewText } from './reader-review-text.js';
	import { reviewHtml } from './reader-review-html.js';

	let { site, repairs = [], onApply, onReview, disabled = false } = $props();
	const review = $derived(site.review);
	const checkout = $derived(checkoutAdvice(review));
	const unsupported = $derived(review.unsupported.reduce((sum, group) => sum + group.count, 0));
	const unmatched = $derived(review.bookmarks.filter((item) => item.current === null));
	let shareError = $state('');
	const reportName = 'mark-static-review.txt';
	const reportType = { type: 'text/plain' };
	const canShare =
		globalThis.navigator?.share &&
		globalThis.navigator.canShare?.({
			files: [new globalThis.File([], reportName, reportType)]
		});

	async function share() {
		shareError = '';
		try {
			const file = new globalThis.File([reviewText(review)], reportName, reportType);
			await globalThis.navigator.share({ files: [file], title: 'mark-static migration review' });
		} catch (error) {
			if (error.name !== 'AbortError')
				shareError = 'Sharing is unavailable. Download the review and attach it to your message.';
		}
	}

	function examples(matches) {
		const pages = [];
		for (const match of matches) {
			const path = match.after.split('#')[0];
			if (!pages.some((item) => item.after.split('#')[0] === path)) pages.push(match);
			if (pages.length === 3) break;
		}
		return pages;
	}

	function download(interactive) {
		const file = new globalThis.Blob([interactive ? reviewHtml(review) : reviewText(review)], {
			type: interactive ? 'text/html;charset=utf-8' : 'text/plain;charset=utf-8'
		});
		const link = document.createElement('a');
		link.href = globalThis.URL.createObjectURL(file);
		link.download = interactive ? 'mark-static-review.html' : reportName;
		link.click();
		window.setTimeout(() => globalThis.URL.revokeObjectURL(link.href), 1000);
	}
</script>

{#snippet findings(title, groups)}
	{#if groups.length}
		<strong>{title}</strong>
		{#each groups as group (group.kind)}
			<details>
				<summary>{group.kind} · {group.count}</summary>
				<p>{group.advice}</p>
				{#if group.kind === 'MDX file skipped'}
					<p>
						Run this from your local project. Check the full folder selection before publishing.
					</p>
					<Command command={manualCommand(site.cliFolder, true)} />
				{/if}
				<ul>
					{#each group.items.slice(0, 5) as item, i (i)}
						<li>
							<code>{item.source}</code>
							{#if item.target}→ <code>{item.target}</code>{/if}
							{#if item.count > 1}× {item.count}{/if}
						</li>
					{/each}
				</ul>
				{#if group.items.length > 5}
					<p>Download the review for all {group.items.length} entries.</p>
				{/if}
			</details>
		{/each}
	{/if}
{/snippet}

<details
	class="review"
	open={!!(checkout || review.suggested.length || review.applied.length || unmatched.length)}
>
	<summary class={{ attention: site.unavailable || unsupported || unmatched.length }}>
		Migration review
		{#if site.unavailable}
			· {site.unavailable} unavailable {site.unavailable === 1 ? 'reference' : 'references'}{/if}
		{#if unsupported}
			· {unsupported} unsupported {unsupported === 1 ? 'item' : 'items'}{/if}
		{#if review.suggested.length}
			· {review.suggested.length} suggested {review.suggested.length === 1
				? 'repair'
				: 'repairs'}{/if}
	</summary>
	{#if checkout}
		<p><b>{checkout.priority}</b></p>
		<details open={checkout.first}>
			<summary>Check neighboring folders</summary>
			<p>{checkout.detail}</p>
			<Command command={checkout.command} />
		</details>
	{/if}
	{#if review.suggested.length || review.applied.length}
		<strong>Repair local links</strong>
		<p>
			Check the paths and versions below. Approved rules affect only unresolved links to selected
			pages. The CLI rechecks approved repairs when importing an extracted project ZIP. Your
			Markdown stays unchanged.
		</p>
		{#each [...review.suggested, ...review.applied] as rule (rule.from + ' ' + rule.to)}
			<div class="rule">
				<b><code>{rule.from}</code> → <code>{rule.to}</code></b>
				<p>
					{rule.count}
					{rule.count === 1 ? 'link' : 'links'} to
					{rule.pages}
					{rule.pages === 1 ? 'page' : 'pages'}
					{#if rule.stale}
						· Approval paused. The saved matches could not be verified. Review the current links
						before applying again.
					{:else if !review.applied.includes(rule) && site.neighbors?.some((group) => group.kind === 'github')}
						· Check which GitHub destinations would become local links.
					{:else if !review.applied.includes(rule)}
						· Unavailable references would drop from {site.unavailable} to {site.unavailable -
							rule.count}.
					{:else if rule.count}
						· Applied
					{:else}
						· No matches in this selection
					{/if}
				</p>
				<ul>
					{#each examples(rule.matches) as link, i (i)}
						<li>
							<code>{link.source}</code> · <code>{link.before}</code> → <code>{link.after}</code>
							{#if link.count > 1}× {link.count}{/if}
						</li>
					{/each}
				</ul>
				{#if rule.matches.length > Math.min(rule.pages, 3)}<p>
						Download the review to check all matches.
					</p>{/if}
				{#if review.applied.includes(rule)}
					<button
						type="button"
						{disabled}
						aria-label={'Undo repair from ' + rule.from + ' to ' + rule.to}
						onclick={() =>
							onApply(repairs.filter(({ from, to }) => from !== rule.from || to !== rule.to))}
					>
						Undo repair
					</button>
				{:else if rule.count}
					<button
						type="button"
						{disabled}
						aria-label={'Apply to ' +
							rule.count +
							(rule.count === 1 ? ' link from ' : ' links from ') +
							rule.from +
							' to ' +
							rule.to}
						onclick={() =>
							onApply([
								...repairs.filter((r) => r.from !== rule.from),
								{ from: rule.from, to: rule.to }
							])}
					>
						Apply to {rule.count}
						{rule.count === 1 ? 'link' : 'links'}
					</button>
				{/if}
				{#if rule.stale}
					<button type="button" {disabled} onclick={() => onApply(repairs, rule.from)}>
						Forget saved repair
					</button>
				{/if}
			</div>
		{/each}
	{/if}
	{#if site.neighbors?.length}
		<strong>Links to neighboring files</strong>
		{#each site.neighbors as group (group.kind + group.directory)}
			<details>
				<summary>
					{group.directory} · {group.count}
					{group.count === 1 ? 'reference' : 'references'} from {group.sources.length}
					{group.sources.length === 1 ? 'page' : 'pages'} · {group.paths.length}
					{group.paths.length === 1 ? 'destination' : 'destinations'}
				</summary>
				{#if group.kind === 'github'}
					<p>
						Readers can follow confirmed links to this public GitHub revision. The other files stay
						outside the download. Check sections on GitHub.
					</p>
				{:else if group.kind === 'local'}
					<p>
						These paths match files outside the selected folder. Check the selection before
						including any pages. Hidden and draft files stay excluded.
					</p>
					{#if group.canSelect}
						<button type="button" {disabled} onclick={() => onReview(group.paths)}>
							Review these pages together
						</button>
					{:else}
						<p>Use the CLI from a trusted checkout to review this larger set.</p>
					{/if}
				{:else}
					<p>
						Check this directory in the original repository. These paths are missing from the
						reader.
					</p>
				{/if}
				<b>Referenced from</b>
				<ul>
					{#each group.sources as source (source)}<li><code>{source}</code></li>{/each}
				</ul>
				<b>Destinations</b>
				<ul>
					{#each group.paths as path (path)}<li><code>{path}</code></li>{/each}
				</ul>
			</details>
		{/each}
	{/if}
	{@render findings('Unavailable references', review.problems)}
	{@render findings('Unsupported content', review.unsupported)}
	{#if review.bookmarks.length}
		<details>
			<summary>
				Old page bookmarks · {unmatched.length} missing of {review.bookmarks.length}
			</summary>
			<p>Numbered bookmarks match by filename. Check the original section links separately.</p>
			<ul>
				{#each review.bookmarks as item (item.old)}
					<li>
						<code>{item.old}</code> · <code>{item.path}</code> →
						<code>{item.current === null ? 'Missing page' : item.current || 'Matched'}</code>
					</li>
				{/each}
			</ul>
		</details>
	{/if}
	<p class="privacy">
		The full review includes filenames, local paths, reader bookmarks, images and all findings. It
		omits page text, external addresses and query strings. Check the file before sharing it.
	</p>
	<p>
		Share the HTML file for an offline review. Teammates can filter findings, check items and return
		a text file with their decisions. Their choices leave your project unchanged.
	</p>
	<button type="button" onclick={() => download(true)}>Download interactive review (.html)</button>
	<button type="button" onclick={() => download(false)}>Download review (.txt)</button>
	{#if canShare}<button type="button" onclick={share}>Share text review</button>{/if}
	{#if shareError}<p role="status">{shareError}</p>{/if}
</details>

<style>
	.review {
		margin-top: 16px;
		font-size: 14px;
		line-height: 1.6;
		color: var(--subtle);
		overflow-wrap: anywhere;
	}
	summary {
		width: fit-content;
		cursor: pointer;
	}
	strong,
	b,
	summary:hover {
		color: var(--ink);
	}
	.attention,
	button:hover {
		color: var(--accent);
	}
	.attention,
	button {
		font-weight: 550;
	}
	strong {
		display: block;
		margin-top: 16px;
	}
	details details,
	p,
	ul {
		margin-top: 6px;
	}
	.privacy {
		margin-top: 16px;
	}
	ul {
		max-height: 180px;
		overflow: auto;
		list-style: disc;
		padding-left: 20px;
	}
	code {
		font: 13px var(--mono);
	}
	.rule {
		margin-top: 10px;
		padding: 14px;
		border-radius: 10px;
		background: var(--panel);
		border: 1px solid var(--rule);
	}
	button {
		border: 1px solid var(--rule);
		border-radius: 9px;
		cursor: pointer;
		margin-top: 10px;
		min-height: 44px;
		padding: 8px 14px;
		color: var(--ink);
	}
	button:disabled {
		cursor: default;
		opacity: 0.6;
	}
	:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 3px;
	}
</style>
