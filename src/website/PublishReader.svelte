<script>
	import { onDestroy } from 'svelte';
	import { asset } from '$app/paths';
	import { clientId } from './netlify-client.js';
	import { connectNetlify } from './netlify-oauth.js';
	import {
		changes,
		destinations,
		publishReader,
		readerDestination,
		remember
	} from './try-publish.js';

	let { site, publishing = $bindable(false), close, destination, onDestination } = $props();

	let legacy = $state.raw(destinations());
	let createNew = $state(false);
	let connecting = $state.raw(null);
	let token = $state('');
	let result = $state.raw(null);
	let copyStatus = $state('');
	let error = $state('');
	let checked = $state(false);
	const needsCheck = $derived(site.flagged.length > 0 && !checked);
	let created = $state('');
	const saved = $derived(readerDestination(destination));
	const projectName = $derived(saved && new globalThis.URL(saved.url).hostname.split('.')[0]);
	const target = $derived(createNew ? null : saved);
	const pages = $derived(site.included.map((path) => path.slice(site.folder.length)));
	const images = $derived(site.references.map((path) => path.slice(site.folder.length)));
	const diff = $derived(saved && site.manifest && changes(saved.manifest, site.manifest));

	onDestroy(() => {
		connecting?.abort();
		token = '';
	});

	async function copyLink() {
		try {
			await window.navigator.clipboard.writeText(result.url);
			copyStatus = 'Public link copied.';
		} catch {
			copyStatus = 'Select and copy the public address above.';
		}
	}

	async function connect() {
		if (publishing) return;
		publishing = true;
		error = '';
		connecting = new globalThis.AbortController();
		try {
			token = await connectNetlify(clientId, asset('netlify-callback.html'), {
				signal: connecting.signal
			});
		} catch (cause) {
			error = cause.message || 'Could not connect with Netlify. You can still use Netlify Drop.';
		} finally {
			connecting = null;
			publishing = false;
		}
	}

	async function forget(oldSite) {
		if (publishing) return;
		error = '';
		publishing = true;
		try {
			if (oldSite) {
				remember(oldSite);
				legacy = destinations();
			} else {
				await onDestination(null);
				createNew = false;
			}
		} catch {
			error = 'Could not remove the saved address. Check your browser storage settings.';
		} finally {
			publishing = false;
		}
	}

	async function publish() {
		if (publishing || !token || needsCheck) return;
		publishing = true;
		error = created = '';
		const credential = token;
		token = '';
		try {
			result = await publishReader(site.blob, credential, target, {
				includeDeploy: true,
				onCreated: (id) => (created = id)
			});
			try {
				await onDestination({ ...result, pages, manifest: site.manifest });
			} catch {
				error =
					'Your site is live. This browser could not save the destination. Keep the site and deployment IDs above.';
			}
		} catch (cause) {
			error = cause.message || 'Could not publish. You can still download the site.';
		} finally {
			publishing = false;
		}
	}
</script>

<section aria-label="Publish your preview">
	{#if result}
		<strong role="status">Your public site is live</strong>
		<div class="row">
			<a href={result.url} rel="external noopener noreferrer" target="_blank">{result.url} ↗</a>
			<button class="primary" type="button" onclick={copyLink}>Copy public link</button>
		</div>
		{#if copyStatus}<p role="status">{copyStatus}</p>{/if}
		<p>Netlify site <code>{result.site}</code> · Verified deploy <code>{result.deploy}</code></p>
		<p>Saved projects keep their verified address for future updates on this device.</p>
		<button type="button" disabled={publishing} onclick={close}>Done</button>
	{:else}
		<strong>Publish the reviewed site</strong>
		<p>
			Anyone with the public link can read and search every included page. Check the files before
			sharing.
		</p>
		<details open={pages.length + images.length <= 5}>
			<summary>
				{pages.length}
				{pages.length === 1 ? 'page' : 'pages'} ·
				{images.length}
				{images.length === 1 ? 'image' : 'images'} ·
				{site.unavailable} unavailable references
			</summary>
			<ul>
				{#each pages as file (file)}<li>Page · {file}</li>{/each}
				{#each images as file (file)}<li>Image · {file}</li>{/each}
			</ul>
		</details>
		{#if site.flagged.length}
			<div class="group">
				<b>These names suggest private material</b>
				<ul>
					{#each site.flagged as file (file)}<li>{file}</li>{/each}
				</ul>
				<label>
					<input type="checkbox" disabled={publishing} bind:checked /> I checked these files and want
					to make them public.
				</label>
			</div>
		{/if}
		{#if destination}
			<div class="group">
				{#if saved}
					<div class="row">
						<b>Project site</b>
						<a href={saved.url} rel="external noopener noreferrer" target="_blank">{saved.url} ↗</a>
					</div>
					{#if diff}
						<details
							open={diff.added.length + diff.removed.length + diff.edited.length > 0 ||
								!!diff.settings}
						>
							<summary>
								{diff.added.length}
								{diff.added.length === 1 ? 'file' : 'files'} added · {diff.edited.length} edited · {diff
									.removed.length} removed
								{#if diff.settings}
									· {diff.untracked
										? 'Settings comparison unavailable'
										: diff.settings.join(' and ') + ' changed'}{/if}
								since the last verified publication
							</summary>
							<ul>
								{#if diff.untracked}
									<li>
										The previous publication did not record link repairs or bookmarks. Check both
										before updating.
									</li>
								{/if}
								{#if diff.settings?.includes('Link repairs')}
									{#each site.review.applied.filter((rule) => rule.count) as rule (rule.from)}
										<li>
											Repair · {rule.from} → {rule.to} · {rule.count}
											{rule.count === 1 ? 'link' : 'links'}
										</li>
									{:else}
										<li>No active link repairs</li>
									{/each}
								{/if}
								{#if diff.settings?.includes('Old page bookmarks')}
									{#each site.review.bookmarks.filter((item) => item.current !== null) as item (item.old)}
										<li>Bookmark · {item.old} → {item.path}</li>
									{:else}
										<li>No matched old bookmarks</li>
									{/each}
								{/if}
								{#each diff.removed as file (file)}<li>Remove · {file}</li>{/each}
								{#each diff.edited as file (file)}<li>Edit · {file}</li>{/each}
								{#each diff.added as file (file)}<li>Add · {file}</li>{/each}
							</ul>
						</details>
					{/if}
					<p>
						Last verified deploy <code>{saved.deploy}</code>.
						<a
							href={'https://app.netlify.com/projects/' + projectName + '/deploys'}
							rel="external noopener noreferrer"
							target="_blank"
						>
							Review or restore in Netlify ↗
						</a>
					</p>
				{:else}
					<p role="alert">
						This address has no verifiable deployment record. Check your site in Netlify.
					</p>
				{/if}
				<button type="button" disabled={publishing} onclick={() => forget()}>Forget address</button>
			</div>
		{/if}
		{#if clientId && site.manifest}
			<div class="group">
				<b>Publish directly to Netlify</b>
				<p>
					Only the reviewed HTML and hosting headers go to Netlify. This tab discards access after
					each attempt. Saved projects keep the site and deployment IDs, address, filenames, file
					hashes and settings hashes on this device. Your hosting plan applies.
				</p>
				{#if saved}
					<label for="public-destination">Destination</label>
					<select id="public-destination" disabled={publishing} bind:value={createNew}>
						<option value={false}>Update {saved.url}</option>
						<option value={true}>Create a new Netlify site</option>
					</select>
					{#if target}
						<p>
							This replaces the entire site at <b>{target.url}</b>. If a different deployment is
							live, the update will stop.
						</p>
					{:else}
						<p>
							A new address will replace the one saved with this project. The old site stays online.
						</p>
					{/if}
				{/if}
				<div class="row">
					{#if connecting}
						<span role="status">Waiting for Netlify…</span>
						<button type="button" onclick={() => connecting.abort()}>Cancel sign-in</button>
					{:else if publishing}
						<span role="status">Verifying publication…</span>
					{:else if token}
						<button type="button" class="primary" disabled={needsCheck} onclick={publish}>
							{target ? 'Update existing site' : 'Publish a new public site'}
						</button>
						<button type="button" onclick={() => (token = '')}>Disconnect</button>
					{:else}
						<button type="button" class="primary" disabled={needsCheck} onclick={connect}>
							Connect with Netlify
						</button>
					{/if}
				</div>
			</div>
		{/if}
		<div class="group">
			<b>Publish with Netlify Drop</b>
			<p>
				Download and unzip the site. Drag the folder containing <code>index.html</code> to Netlify Drop
				for a new public link. Nothing is uploaded until you drop the folder.
			</p>
			{#if saved && !(clientId && site.manifest)}
				<p>
					To replace your saved site manually, use the drop zone on its Netlify Deploys page. Manual
					updates skip the deployment checks here.
				</p>
			{/if}
			<div class="row">
				<a
					class={['button', { primary: !clientId || !site.manifest }]}
					href={site.zip}
					download="mark-static-site.zip"
					rel="external"
				>
					Download site ZIP
				</a>
				{#if !needsCheck}<a
						class="button"
						href="https://app.netlify.com/drop"
						target="_blank"
						rel="external noopener noreferrer"
					>
						Open Netlify Drop ↗
					</a>{/if}
				<a href={site.preview} download="index.html" rel="external">Download HTML</a>
			</div>
		</div>
		{#if legacy.length}
			<details>
				<summary>Addresses saved before project updates</summary>
				<p>Check these sites in Netlify. They have no saved deployment ID for a safe update.</p>
				{#each legacy as item (item.site)}
					<div class="row">
						<a href={item.url} rel="external noopener noreferrer" target="_blank">{item.url} ↗</a>
						<button type="button" disabled={publishing} onclick={() => forget(item.site)}>
							Forget address
						</button>
					</div>
				{/each}
			</details>
		{/if}
		<button type="button" onclick={close} disabled={publishing}>Back to preview</button>
	{/if}
	{#if error}
		<p role="alert">{error}</p>
		{#if !result && created}
			<p>
				Netlify created site <code>{created}</code>. Check it in your dashboard before trying again.
			</p>
		{/if}
	{/if}
</section>

<style>
	section {
		padding: 20px 24px;
		border-top: 1px solid var(--rule);
		font-size: 14px;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	section,
	.group {
		display: grid;
		gap: 12px;
		grid-template-columns: minmax(0, 1fr);
		min-width: 0;
	}
	.group {
		gap: 8px;
		padding-top: 12px;
		border-top: 1px solid var(--rule);
	}
	strong {
		font-size: 19px;
	}
	p {
		margin: 0;
		color: var(--subtle);
	}
	.row {
		display: flex;
		gap: 10px;
		align-items: center;
		flex-wrap: wrap;
	}
	select,
	button,
	.button {
		border: 1px solid var(--rule);
		border-radius: 8px;
		min-height: 44px;
		padding: 8px 14px;
		max-width: 100%;
		font-size: 16px;
	}
	button,
	.button,
	summary {
		cursor: pointer;
		font-weight: 550;
		justify-self: start;
	}
	a {
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	[role='alert'],
	a {
		color: var(--accent);
	}
	.button {
		text-decoration: none;
		color: inherit;
	}
	.primary {
		background: #d33e0d;
		color: white;
	}
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
	ul {
		font: 13px/1.6 var(--mono);
		max-height: 180px;
		overflow: auto;
	}
	:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 3px;
	}
</style>
