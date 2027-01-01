<script>
	import { asset } from '$app/paths';
	import { labels, reportFile } from '../preview.js';
	import BaseAnchor from './BaseAnchor.svelte';

	let { report } = $props();
</script>

<!-- Include the marker styles only on pages that show the issue report. -->
<svelte:head>
	<style>
		.ms-preview-issues {
			overflow-wrap: anywhere;
		}

		.ms-preview-issues summary:focus-visible {
			outline: 2px solid var(--ms-focus-ring);
			outline-offset: 3px;
		}

		.page-content [data-ms-unresolved] {
			color: var(--ms-text);
			background: color-mix(in srgb, #f59e0b 16%, var(--ms-surface));
			border-bottom: 2px dotted #d98b0a;
			overflow-wrap: anywhere;
		}

		.page-content [data-ms-unresolved]:target {
			outline: 2px solid var(--ms-focus-ring);
			outline-offset: 3px;
			scroll-margin-top: 6rem;
		}

		.page-content [data-ms-unresolved='link']::after {
			content: ' ⚠';
		}

		.page-content [data-ms-unresolved='image'] {
			display: inline-block;
			border: 1px dashed #d98b0a;
			border-radius: var(--ms-radius-md);
			padding: 0.4em 0.75em;
			margin: 0;
			max-width: 100%;
		}
	</style>
</svelte:head>

<div
	lang="en"
	dir="ltr"
	class="ms-preview-issues my-4 rounded-lg border border-amber-500/60 bg-amber-500/10 px-4 py-3 text-left text-sm"
>
	{#if import.meta.env.MARK_STATIC_REVIEW}
		<div class="flex flex-wrap items-center justify-between gap-2">
			<strong>Review build</strong>
			<a href={asset(reportFile)} data-sveltekit-reload class="underline underline-offset-2">
				View full report
			</a>
			{#if !import.meta.env.MARK_STATIC_SINGLE_FILE}
				<a
					href={asset(reportFile + '#cutover')}
					data-sveltekit-reload
					class="underline underline-offset-2"
				>
					Cutover checklist
				</a>
			{/if}
		</div>
	{/if}
	{#if report.importIssue}
		<p class="font-semibold">{report.importIssue}</p>
	{/if}
	{#if import.meta.env.MARK_STATIC_LIVE_REVIEW && (report.total || report.importIssue)}
		<a
			href={asset(reportFile)}
			data-sveltekit-reload
			class="mb-2 inline-block font-semibold underline underline-offset-2"
		>
			Review issues and suggested repairs
		</a>
	{/if}
	{#if report.total}
		<details class={import.meta.env.MARK_STATIC_REVIEW ? 'mt-2' : undefined}>
			<summary class="cursor-pointer font-semibold">
				{report.hasContent ? 'Content and link issues' : 'Unresolved links and images'}
				<span class="font-normal"> · {report.count} on this page · {report.total} in total</span>
			</summary>
			{#if report.count}
				<p class="mt-3 font-semibold"><bdi>{report.source}</bdi></p>
				<ul class="mt-1 space-y-1">
					{#each report.review as item (JSON.stringify( [item.kind, item.target, item.option, item.limit] ))}
						<li>
							<span class="font-semibold">{labels[item.kind]}</span>
							{#if item.option}<code>{item.option}</code> for{/if}
							{#if item.target}<code><bdi>{item.target}</bdi></code>{/if}
							{#if item.limit}({item.limit}){/if}
							{#if item.occurrences > 1}<span>× {item.occurrences}</span>{/if}
						</li>
					{/each}
					{#each report.targets as issue (issue.id)}
						<li>
							<span class="font-semibold">
								{issue.severity === 'error' ? 'Build error' : 'Warning'}
							</span>
							·
							<a href={'#' + encodeURIComponent(issue.id)} class="underline underline-offset-2">
								<code><bdi>{issue.url}</bdi></code>
							</a>
							{#if issue.count > 1}<span>× {issue.count}</span>{/if}
							<span class="block">{issue.reason}</span>
						</li>
					{/each}
				</ul>
				{#if report.reviewCount > report.review.length}
					<p>Showing {report.review.length} of {report.reviewCount} content issues.</p>
				{/if}
				{#if report.targetCount > report.targets.length}
					<p>Showing {report.targets.length} of {report.targetCount} targets.</p>
				{/if}
			{/if}
			{#if report.otherCount}
				<p class="mt-3 font-semibold">Other affected pages ({report.otherCount})</p>
				<ul class="mt-1">
					{#each report.others as page (page.route)}
						<li>
							<BaseAnchor target={page.route} classes="underline underline-offset-2">
								<bdi>{page.source}</bdi>
							</BaseAnchor>
							· {page.count}
						</li>
					{/each}
				</ul>
				{#if report.otherCount > report.others.length}
					<p>Showing the {report.others.length} pages with the most issues.</p>
				{/if}
			{/if}
			<p class="mt-3">
				{#if import.meta.env.MARK_STATIC_SINGLE_FILE}
					Only this page and its referenced images are included. Preview the containing folder to
					include other articles, or edit the links in your Markdown.
				{:else}
					Run <code>npx mark-static check</code> on this folder for the full list or
					<code>npx mark-static import --guide</code> to review suggested repairs.
				{/if}
			</p>
		</details>
	{/if}
</div>
