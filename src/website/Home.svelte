<script>
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { homepage, site } from '#lib/site-config.js';
	import PreviewIssues from '#lib/shared/PreviewIssues.svelte';
	import Demo from './Demo.svelte';
	import TryFiles from './TryFiles.svelte';
	import ReaderLink from './ReaderLink.svelte';
	import Recovery from './Recovery.svelte';
	import Command from './Command.svelte';
	import Mark from './Mark.svelte';
	import { importCommand } from './import-command.js';
	import { clientId } from './netlify-client.js';
	import { readerSource } from './try-github.js';

	let { data, firstPageRoute } = $props();
	let address = $state('');
	let resumable = $state(false);
	let reader = $state();
	let mounted = $state(false);
	// The static page is generated without the visitor's URL fragment.
	onMount(() => {
		mounted = true;
	});
	const shared = $derived(mounted && readerSource(page.url.hash));
	const title = $derived(
		shared ? (shared.file ?? 'Reader') + ' — ' + site.name : site.name + ' — ' + homepage.title
	);
	const migration = $derived(importCommand(address, resumable));
	const steps = [
		{
			title: 'Preview locally',
			description:
				'Open the URL printed in your terminal. Edit a file to see the page reload. Press Ctrl+C to stop.',
			command: 'npx mark-static dev'
		},
		{
			title: 'Build your site',
			description:
				'Upload the resulting build/ folder to any static host. Navigation and search are included.',
			command: 'npx mark-static build'
		}
	];
</script>

<svelte:head>
	<title>{title}</title>
	<meta name="mark-static-netlify-client" content={clientId} />
	<meta name="description" content={homepage.description} />
	<meta property="og:title" content={site.name + ' — ' + homepage.title} />
	<meta property="og:description" content={homepage.description} />
	<meta property="og:type" content="website" />
</svelte:head>

{#snippet arrow(external = false)}
	<svg
		class={{ external }}
		width="19"
		height="19"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="1.9"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d="M4 12h16m-7-7 7 7-7 7" />
	</svg>
{/snippet}

{#if shared}
	{#key page.url.hash}
		<ReaderLink source={shared} />
	{/key}
{:else}
	<main class="landing">
		<div class="intro">
			<div class="hero">
				<h1>Markdown in. <em>Docs out.</em></h1>
				<p>
					Turn a Markdown file or folder into a searchable site.<br />Preview it here or use the
					command line.
				</p>
				<div class="actions">
					<a class="start" href="#try-files">
						Preview my Markdown {@render arrow()}
					</a>
					<Command command={steps[0].command} />
				</div>
				<div class="invitation">
					Switching tools?
					<a href="#move-docs">Move existing docs {@render arrow()}</a>
				</div>
			</div>
			{#if import.meta.env.DEV && data.preview}
				<PreviewIssues report={data.preview} />
			{/if}
			<figure>
				<Demo files={data.home.files} searchIndex={data.home.searchIndex} />
				<figcaption>
					<span>Try the preview. Switch files or search for “jacket”.</span>
					<a rel="external" href={site.repositoryUrl + '/tree/main/src/website/example/docs'}>
						View example files {@render arrow(true)}
					</a>
				</figcaption>
			</figure>
		</div>
		<section class="workflow" id="try-files" aria-labelledby="try-title">
			<h2 id="try-title">Preview your Markdown.</h2>
			<p>
				Preview files locally with navigation and search. Share a public GitHub Markdown file by
				link, download for offline use or publish a site. Local files stay on your device until you
				publish.
			</p>
			<noscript>Enable JavaScript for the file picker or use the commands below.</noscript>
			<TryFiles bind:this={reader} />
		</section>
		<section class="workflow" aria-labelledby="workflow-title">
			<h2 id="workflow-title">Build from your project.</h2>
			<p>
				Use Node.js 22.17 or newer for live edits, themes and link checks. The CLI finds common
				folders like <code>docs/</code>. Add <code>README.md</code> to either command for a single page.
			</p>
			<ol>
				{#each steps as step, i (step.command)}
					<li>
						<span class="number" aria-hidden="true">0{i + 1}</span>
						<div>
							<h3>{step.title}</h3>
							<p>{step.description}</p>
						</div>
						<Command command={step.command} />
					</li>
				{/each}
			</ol>
			<div class="guide-links">
				<a href={resolve('content/info/about-project/publishing#github-pages')}>
					Publish with GitHub Pages {@render arrow()}
				</a>
				<a href={resolve('content/info/about-project/publishing')}>
					More ways to publish {@render arrow()}
				</a>
			</div>
		</section>
		<section class="workflow" id="move-docs" aria-labelledby="move-title">
			<h2 id="move-title">Move existing docs.</h2>
			<p>
				Preview a public site or GitHub project on your computer. You can also start with a local
				copy and check which pages and bookmarks will carry over.
			</p>
			<div class="from-url">
				<div class="address-label">
					<label for="docs-url">GitHub file, folder, repository or docs URL</label>
					<button
						type="button"
						onclick={() =>
							(address =
								'https://github.com/havlli/mark-static/tree/main/src/website/example/docs')}
					>
						Use example
					</button>
				</div>
				<input
					id="docs-url"
					type="url"
					autocomplete="off"
					spellcheck="false"
					placeholder="https://docs.example.org/guide/"
					bind:value={address}
					oninput={() => (resumable = false)}
					aria-invalid={Boolean(migration.error)}
					aria-describedby="docs-help"
				/>
				<p class="note" id="docs-help" aria-live="polite">
					{#if migration.error}
						{migration.error}
					{:else if migration.command}
						{migration.github
							? 'Copy a snapshot of the GitHub docs'
							: 'Convert up to 25 linked pages of static HTML to Markdown'}
						and start a local preview. Run this in a terminal with Node.js 22.17 or newer, where the
						<code>manual</code> folder does not yet exist.
					{:else}
						Paste a public HTTPS address. Pick a GitHub preview or copy a local import command.
					{/if}
				</p>
				{#if migration.github}
					<button type="button" class="github-preview" onclick={() => reader.fromGitHub(address)}>
						Preview directly from GitHub {@render arrow()}
					</button>
					<p class="note">
						Open a single Markdown file to copy a reader link. Readers load that version directly
						from GitHub while the file remains public.
					</p>
				{:else if migration.command}
					<label class="resume">
						<input type="checkbox" bind:checked={resumable} />
						Keep downloads locally to resume a partial import
					</label>
					{#if resumable}
						<p class="note">
							If the import stops early, use the suggested resume command. Keep
							<code>.mark-static-resume.json</code> private. It contains original HTML and images.
						</p>
					{/if}
				{/if}
				{#if migration.command}
					{#key migration.command}
						<Command command={migration.command} />
					{/key}
					<p class="note">
						Open the local URL printed in your terminal. Review skipped files in
						<code>manual/mark-static-import.json</code> before publishing.
					</p>
				{/if}
			</div>
			<div class="review">
				<div>
					<h3>Already have the files?</h3>
					<p>
						Run these read-only commands in your project. If several folders appear, add the path
						you want to the import command.
					</p>
					<a href={resolve('content/info/about-project/create-a-site#move-existing-docs')}>
						Follow the migration guide {@render arrow()}
					</a>
				</div>
				<div class="commands">
					<Command command="npx mark-static sources" />
					<Command command="npx mark-static import" />
				</div>
			</div>
		</section>
		<section class="workflow" id="guided-recovery" aria-labelledby="recovery-title">
			<h2 id="recovery-title">Guided recovery.</h2>
			<p>
				In this example, a trail page moved and its photo is missing. Select repairs to see what
				readers will get. The original Markdown stays untouched.
			</p>
			<Recovery example={data.home.recovery} />
			<p class="note">
				This demo uses a bundled image. On your site, readers load the image from the website you
				approve.
			</p>
			<div class="review">
				<div>
					<h3>Review your own docs</h3>
					<p>
						Open the temporary local review using the URL in your terminal. Choose
						<strong>View full report</strong>, then <strong>Guided recovery</strong>. Download your
						selection and check it before importing.
					</p>
					<a href={resolve('content/info/about-project/create-a-site#share-a-static-preview')}>
						Follow the recovery guide {@render arrow()}
					</a>
				</div>
				<div class="commands">
					<Command command="npx mark-static build --review --serve" />
				</div>
			</div>
		</section>
		<footer>
			<span><Mark />{site.name}</span>
			<a href={resolve(firstPageRoute.slice(1))}>Documentation</a>
			<a rel="external" href={site.repositoryUrl}>GitHub</a>
			<a href="https://www.npmjs.com/package/mark-static">npm</a>
			<a rel="external" href={site.repositoryUrl + '/blob/main/LICENSE'}>MIT License</a>
		</footer>
	</main>
{/if}

<style>
	.landing {
		width: 100%;
		height: 100%;
		min-width: 0;
		overflow-y: auto;
		font-family: 'Geist', sans-serif;
		color: var(--ink);
		background: var(--paper);
	}
	.intro {
		position: relative;
		isolation: isolate;
	}
	.intro::before {
		content: '';
		position: absolute;
		inset: 0;
		z-index: -1;
		background: radial-gradient(
				circle,
				color-mix(in srgb, var(--ink) 15%, transparent) 0.8px,
				transparent 1px
			)
			center top / 18px 18px;
		mask-image:
			radial-gradient(ellipse 66% 57% at 50% 9%, transparent 32%, #000 84%),
			linear-gradient(black 42%, transparent 95%);
		mask-composite: intersect;
	}
	.hero {
		text-align: center;
		padding: clamp(52px, 5vw, 82px) 16px 54px;
	}
	h1 {
		font-size: clamp(54px, 7vw, 100px);
		font-weight: 635;
		letter-spacing: -0.058em;
		word-spacing: 0.03em;
		line-height: 1.04;
	}
	em {
		display: inline-block;
		margin-left: 0.08em;
		color: var(--heading);
		font:
			italic 400 1.14em/0.98 'Instrument Serif',
			serif;
		letter-spacing: -0.045em;
	}
	p {
		margin: 0;
		color: var(--subtle);
	}
	.hero p {
		margin: 20px auto 28px;
		font-size: clamp(18px, 1.5vw, 21px);
		letter-spacing: -0.022em;
		line-height: 1.5;
		text-wrap: balance;
	}
	.actions {
		display: flex;
		gap: 12px;
		justify-content: center;
		--command-height: 54px;
		--command-size: 15px;
	}
	a {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-weight: 550;
		color: var(--ink);
		text-decoration: none;
	}
	a:hover {
		color: var(--accent);
	}
	.external {
		transform: rotate(-45deg);
		width: 16px;
	}
	.start {
		gap: 18px;
		padding: 0 22px;
		background: #d33e0d;
		color: #fff;
		font-size: 16px;
		min-height: var(--command-height);
		border-radius: 10px;
		justify-content: center;
		box-shadow:
			inset 0 0 0 1px #9b1d0030,
			0 2px 3px #a4340e1c;
	}
	.start:hover {
		background: #bc3608;
		color: white;
	}
	.invitation {
		margin-top: 20px;
		color: var(--subtle);
		font-size: 15px;
	}
	.invitation a {
		color: var(--accent);
		margin-left: 3px;
	}
	.invitation svg {
		transform: rotate(90deg);
		width: 16px;
	}
	figure,
	footer {
		width: min(1160px, 91%);
		margin: auto;
	}
	figcaption,
	footer {
		display: flex;
		align-items: center;
		color: var(--subtle);
		font-size: 14px;
		gap: 24px;
	}
	figcaption {
		justify-content: space-between;
		padding: 20px 2px;
	}
	.workflow {
		width: min(940px, 91%);
		margin: 84px auto 104px;
		scroll-margin-top: 32px;
	}
	.guide-links {
		display: flex;
		flex-wrap: wrap;
		gap: 12px 28px;
	}
	.workflow .note {
		font-size: 14px;
		letter-spacing: normal;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	.github-preview {
		justify-self: start;
		display: inline-flex;
		gap: 8px;
		align-items: center;
		background: var(--ink);
		color: var(--paper);
		padding: 10px 14px;
		border-radius: 9px;
		min-height: 44px;
		cursor: pointer;
	}
	.from-url {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		margin-top: 28px;
		gap: 12px;
		padding: clamp(16px, 3vw, 26px);
		background: var(--panel);
		border: 1px solid var(--rule);
		border-radius: 16px;
	}
	.address-label {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 6px 14px;
		font-weight: 580;
	}
	.address-label button {
		color: var(--accent);
		font-size: 14px;
		cursor: pointer;
	}
	.address-label button:hover {
		text-decoration: underline;
	}
	.resume {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		font-size: 15px;
		cursor: pointer;
	}
	.resume input {
		width: 18px;
		height: 18px;
		accent-color: var(--accent);
	}
	.from-url input[type='url'] {
		width: 100%;
		min-width: 0;
		background: var(--paper);
		padding: 12px 14px;
		border: 1px solid var(--rule);
		border-radius: 9px;
		font-size: 16px;
		line-height: 1.5;
	}
	.from-url :focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 3px;
	}
	.from-url input[aria-invalid='true'] {
		border-color: var(--accent);
	}
	.from-url input[aria-invalid='true'] + p {
		color: var(--accent);
	}
	.review {
		display: grid;
		grid-template-columns: 1fr auto;
		align-items: center;
		gap: 32px;
		margin-top: 36px;
	}
	.commands {
		display: grid;
		gap: 10px;
	}
	.review p {
		line-height: 1.6;
		margin-bottom: 10px;
	}
	h2 {
		font-size: clamp(34px, 4vw, 50px);
		font-weight: 620;
		letter-spacing: -0.055em;
		line-height: 1.1;
		margin-bottom: 16px;
		text-wrap: balance;
	}
	.workflow > p {
		font-size: 18px;
		line-height: 1.55;
		letter-spacing: -0.015em;
	}
	code {
		font: 0.9em var(--mono);
		color: var(--ink);
	}
	ol {
		margin: 36px 0 24px;
		border-block: 1px solid var(--rule);
		list-style: none;
		padding: 0;
	}
	li {
		display: grid;
		grid-template-columns: 24px 1fr 360px;
		gap: 24px;
		padding: 30px 0;
		align-items: center;
	}
	li + li {
		border-top: 1px solid var(--rule);
	}
	.number {
		font: 15px var(--mono);
		color: var(--accent);
		align-self: start;
		margin-top: 5px;
	}
	h3 {
		font-weight: 610;
		font-size: 22px;
		letter-spacing: -0.035em;
		line-height: 1.2;
		margin: 0 0 7px;
	}
	li p {
		font-size: 16px;
		line-height: 1.6;
		max-width: 450px;
	}
	.workflow a {
		color: var(--accent);
	}
	.workflow a:hover,
	.invitation a:hover {
		text-decoration: underline;
		text-underline-offset: 4px;
	}
	footer {
		border-top: 1px solid var(--rule);
		padding: 32px 0;
	}
	footer span {
		display: flex;
		align-items: center;
		gap: 8px;
		color: var(--ink);
		font-size: 20px;
		font-weight: 700;
		letter-spacing: -0.055em;
		margin-right: auto;
	}
	footer :global(svg) {
		width: 28px;
	}
	@media (max-width: 880px) {
		figure,
		footer,
		.workflow {
			max-width: 680px;
		}
		figcaption {
			flex-wrap: wrap;
			gap: 6px 12px;
		}
		.workflow {
			margin-block: 64px 80px;
		}
		.review {
			grid-template-columns: minmax(0, 1fr);
			justify-items: start;
			gap: 16px;
		}
		li {
			grid-template-columns: 24px 1fr;
			gap: 16px;
		}
		li :global(.command) {
			grid-column: 2;
			justify-self: start;
		}
		li p {
			max-width: unset;
		}
	}
	@media (max-width: 640px) {
		.hero {
			padding: 38px 4.5% 34px;
		}
		h1 {
			font-size: clamp(43px, 13vw, 68px);
			line-height: 1.03;
		}
		em {
			display: block;
			margin-left: 0;
			font-size: 1.23em;
		}
		.hero p {
			margin: 18px auto 24px;
			font-size: 17px;
			max-width: 360px;
		}
		.invitation {
			margin-top: 16px;
			text-wrap: balance;
		}
		.review {
			justify-items: stretch;
		}
		.actions {
			max-width: 365px;
			margin: auto;
			flex-direction: column;
			gap: 10px;
			--command-height: 48px;
			--command-size: 14px;
		}
		.workflow > p {
			font-size: 16px;
		}
		li :global(.command) {
			grid-column: 1/-1;
			justify-self: stretch;
		}
		li {
			gap: 12px;
		}
		footer {
			flex-wrap: wrap;
			gap: 14px;
			font-size: 13px;
		}
		footer span {
			width: 100%;
		}
	}
</style>
