<script>
	import { destinations, changes, publishReader, remember } from './try-publish.js';
	let { site, publishing = $bindable(false), close } = $props();
	let sites = $state(destinations());
	let selected = $state('');
	let keep = $state(true);
	let token = $state();
	let result = $state(null);
	let error = $state('');
	let created = $state('');
	const target = $derived(sites.find((item) => item.site === selected));
	const pages = $derived(site.included.map((path) => path.slice(site.folder.length)));
	const diff = $derived(target && changes(target.pages, pages));

	function forget() {
		try {
			remember(target.site);
			sites = destinations();
			selected = '';
		} catch {
			error = 'Could not remove the saved address. Check your browser storage settings.';
		}
	}

	async function publish(event) {
		event.preventDefault();
		if (publishing || !token.value.trim()) return;
		publishing = true;
		error = created = '';
		const credential = token.value.trim();
		token.value = '';
		try {
			result = await publishReader(site.blob, credential, target, {
				onCreated: (id) => (created = id)
			});
			try {
				if (keep || target) remember(result.site, keep ? { url: result.url, pages } : undefined);
			} catch {
				error =
					'Your site is live. This browser could not save the destination. Keep the site ID for future updates.';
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
		<a href={result.url} rel="external noopener noreferrer" target="_blank">{result.url} ↗</a>
		<p>Netlify site ID <code>{result.site}</code></p>
		<button type="button" onclick={close}>Done</button>
	{:else}
		<form onsubmit={publish}>
			<strong>Publish the reviewed site</strong>
			<p>
				Anyone with the link can read and search every selected page. Only the finished HTML and
				hosting headers go to Netlify. Check the files below before publishing.
			</p>
			<details open={pages.length <= 5}>
				<summary>
					{pages.length}
					{pages.length === 1 ? 'page' : 'pages'} · {site.images} images · {site.unavailable} unavailable
					references
				</summary>
				<ul>
					{#each [...pages, ...site.references.map( (path) => path.slice(site.folder.length) )] as file (file)}
						<li>{file}</li>
					{/each}
				</ul>
			</details>
			<fieldset disabled={publishing}>
				{#if sites.length}
					<label for="public-destination">Destination</label>
					<div class="row">
						<select id="public-destination" bind:value={selected}>
							<option value="">Create a new Netlify site</option>
							{#each sites as item (item.site)}
								<option value={item.site}>Update {item.url}</option>
							{/each}
						</select>
						{#if target}<button type="button" onclick={forget}>Forget address</button>{/if}
					</div>
				{/if}
				{#if target}
					<p>
						This replaces the entire site at <b>{target.url}</b> including any files from other deployments.
					</p>
					{#if diff.added.length || diff.removed.length}
						<details open>
							<summary>
								{diff.added.length} new · {diff.removed.length} removed since the last saved publication
							</summary>
							<ul>
								{#each diff.removed as file (file)}<li>Remove {file}</li>{/each}
								{#each diff.added as file (file)}<li>Add {file}</li>{/each}
							</ul>
						</details>
					{/if}
				{/if}
				<label for="provider-token">Netlify personal access token</label>
				<input
					id="provider-token"
					required
					type="password"
					bind:this={token}
					autocomplete="off"
					spellcheck="false"
				/>
				<p>
					<a
						href="https://app.netlify.com/user/applications#personal-access-tokens"
						target="_blank"
						rel="external noopener noreferrer"
					>
						Create a short-lived token ↗
					</a> in your account. It goes directly to Netlify and isn't saved by mark-static. Your hosting
					plan applies.
				</p>
				<label class="keep">
					<input type="checkbox" bind:checked={keep} /> Remember the site ID, address and published page
					names on this device for updates
				</label>
				<div class="row">
					<button type="submit" class="primary">
						{publishing
							? 'Deploying and verifying…'
							: target
								? 'Update existing site'
								: 'Publish a new public site'}
					</button>
					<button type="button" onclick={close}>Cancel</button>
				</div>
			</fieldset>
		</form>
	{/if}
	{#if error}
		<p role="alert">{error}</p>
		{#if !result && created}<p>
				Netlify created site <code>{created}</code>. Check it in your dashboard before trying again.
			</p>{/if}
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
	form,
	fieldset {
		display: grid;
		gap: 12px;
		grid-template-columns: minmax(0, 1fr);
		min-width: 0;
	}
	fieldset {
		padding: 0;
		border: none;
	}
	strong {
		font-size: 19px;
	}
	p {
		margin: 0;
		color: var(--subtle);
	}
	.keep,
	.row {
		display: flex;
		gap: 10px;
		align-items: center;
	}
	.row {
		flex-wrap: wrap;
	}
	input[type='password'],
	select,
	button {
		border: 1px solid var(--rule);
		border-radius: 8px;
		min-height: 44px;
		padding: 8px 14px;
		max-width: 100%;
		font-size: 16px;
	}
	.keep input {
		flex: none;
		width: 17px;
		height: 17px;
		accent-color: var(--accent);
	}
	button,
	summary {
		cursor: pointer;
		font-weight: 550;
		justify-self: start;
	}
	.primary {
		background: #d33e0d;
		color: white;
	}
	button:disabled {
		opacity: 0.6;
		cursor: progress;
	}
	a {
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	[role='alert'],
	a {
		color: var(--accent);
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
