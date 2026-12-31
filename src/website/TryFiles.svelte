<script>
	/* global Worker, URL, Blob */
	import { onDestroy, onMount, tick } from 'svelte';
	import { droppedFiles, selectedFiles } from './try-input.js';

	import PublishReader from './PublishReader.svelte';
	import { projects } from './try-projects.js';

	let filePicker;
	let priorPicker;
	let choices = $state.raw(null);
	let share = $state(false);
	let publishing = $state(false);
	let names = $state([]);
	let saving = $state(false);
	let projectName = $state('');
	let notice = $state('');
	let githubAddress = $state('');
	let githubInput = $state(false);
	let githubField = $state();
	let chooseScope = $state('');
	let deleting = $state('');
	onMount(() => {
		projects('list')
			.then((values) => (names = values))
			.catch(() => {});
	});
	export function fromGitHub(address) {
		if (publishing) return;
		githubAddress = address.trim();
		open(() => undefined, '', githubAddress);
		document.getElementById('try-files')?.scrollIntoView();
	}

	async function reopen(name) {
		open(
			async () => {
				const project = await projects('open', name);
				if (!project) throw new Error('That saved project is no longer available.');
				return project;
			},
			'',
			undefined,
			name
		);
	}

	async function removeProject(name) {
		try {
			await projects('remove', name);
			names = await projects('list');
			deleting = '';
		} catch {
			error = 'Could not remove this project. Check your browser storage settings.';
		}
	}

	function saveProject() {
		if (!projectName.trim()) return;
		busy = true;
		error = notice = '';
		worker.postMessage({ save: true });
	}

	function previousExport(event) {
		const file = event.currentTarget.files[0];
		event.currentTarget.value = '';
		if (file) build(site.folder, site.excluded, undefined, { legacy: file });
	}

	let folderPicker;
	let pasteArea = $state();
	let chooseButton = $state();
	let scope = $state();
	let worker;
	let timeout;
	let generation = 0;
	let site = $state.raw(null);
	let busy = $state(false);
	let error = $state('');
	let dragging = $state(false);
	let pasting = $state(false);
	let text = $state('');
	let draftFolder = $state(null);
	let draftPaths = $state.raw(null);
	let selected = $state([]);
	let pageList = $state();
	const ready = $derived(site && !busy && !pasting && draftFolder === null);
	const paths = $derived(draftPaths ?? site?.paths ?? []);

	function release() {
		if (!site) return;
		URL.revokeObjectURL(site.preview);
		URL.revokeObjectURL(site.zip);
		site = null;
	}

	function dispose() {
		generation++;
		choices = null;
		share = saving = githubInput = false;
		notice = projectName = chooseScope = deleting = '';
		window.clearTimeout(timeout);
		worker?.terminate();
		worker = null;
		draftFolder = null;
		draftPaths = null;
		selected = [];
		release();
	}
	onDestroy(() => {
		if (typeof window !== 'undefined') dispose();
	});

	async function clear() {
		dispose();
		busy = pasting = dragging = false;
		error = text = '';
		await tick();
		chooseButton?.focus({ preventScroll: true });
	}

	function fail(message) {
		dispose();
		busy = false;
		error = message;
	}

	function build(folder, excluded = [], files, options = {}) {
		share = saving = false;
		notice = '';
		busy = true;
		error = '';
		timeout = window.setTimeout(
			() => fail('This preview took too long. Try a smaller set of files.'),
			options.github ? 120000 : 60000
		);
		worker.postMessage({ folder, files, excluded, ...options });
	}

	async function open(selection, source = '', github, savedName) {
		if (publishing) return;
		const editedProject = source && site?.source ? projectName : '';
		dispose();
		projectName = editedProject;
		const current = generation;
		busy = true;
		pasting = Boolean(source);
		text = source;
		error = '';
		try {
			const input = await selection();
			const saved = savedName ? input : undefined;
			const files = saved ? saved.files : input;
			if (generation !== current) return;
			if (saved) {
				source = saved.source;
				projectName = savedName;
				text = source;
			}
			worker = new Worker(new URL('./try-worker.js', import.meta.url), { type: 'module' });
			worker.onerror = () => {
				if (generation === current)
					fail('Could not start the preview. Reload this page and try again.');
			};
			worker.onmessage = async ({ data }) => {
				if (generation !== current) return;
				window.clearTimeout(timeout);
				if (data.snapshot) {
					const name = projectName.trim();
					try {
						await projects('save', name, {
							files: data.snapshot,
							source,
							legacy: data.legacy,
							prefix: data.prefix
						});
						const list = await projects('list');
						if (generation !== current) return;
						names = list;
						notice = 'Saved “' + name + '” on this device.';
					} catch {
						if (generation !== current) return;
						error = 'Could not save this project. Check your browser storage or download the site.';
					}
					saving = busy = false;
					return;
				}
				if (data.choosePages) {
					busy = false;
					return choosePages(data.folder, data.choosePages);
				}
				if (data.choices || data.error) {
					busy = false;
					if (data.error) error = data.error;
					if (!site && (data.choices || data.folders?.length)) {
						choices = { items: data.choices ?? choices?.items ?? [], folders: data.folders };
						chooseScope = '';
					} else if (!site) return fail(data.error);
					// When changing the selection fails, require explicitly
					// returning to or revising the last successful selection.
					else if (draftFolder === null) {
						draftFolder = site.folder;
						selected = site.included;
					}
					return;
				}
				choices = null;
				release();
				site = {
					...data,
					source,
					blob: data.preview,
					preview: URL.createObjectURL(data.preview),
					zip: URL.createObjectURL(data.zip)
				};
				pasting = busy = false;
				draftFolder = null;
				draftPaths = null;
				selected = [];
				await tick();
				scope?.focus({ preventScroll: true });
			};
			build('', [], files, {
				github,
				saved: saved ? { legacy: saved.legacy, prefix: saved.prefix } : undefined
			});
		} catch (cause) {
			if (generation === current) fail(cause.message || 'Choose a readable Markdown file.');
		}
	}

	async function choosePages(folder, available = site.paths) {
		draftFolder = folder;
		draftPaths = available;
		selected = paths.filter((path) => !site.excluded.includes(path));
		error = '';
		await tick();
		pageList?.focus({ preventScroll: true });
	}

	function applyPages() {
		const excluded = site.excluded.filter((path) => !path.startsWith(draftFolder));
		build(draftFolder, excluded.concat(paths.filter((path) => !selected.includes(path))));
	}

	async function cancelEdit() {
		if (!site) return clear();
		pasting = false;
		draftFolder = null;
		draftPaths = null;
		selected = [];
		text = site.source;
		error = '';
		await tick();
		scope?.focus({ preventScroll: true });
	}

	function pick(event) {
		const input = event.currentTarget;
		if (input.files.length) open(() => selectedFiles(input.files));
		input.value = '';
	}

	function dropTarget(node) {
		function over(event) {
			if (!event.dataTransfer.types.includes('Files')) return;
			event.preventDefault();
			if (!publishing) dragging = true;
		}
		function leave(event) {
			if (!node.contains(event.relatedTarget)) dragging = false;
		}
		function drop(event) {
			if (!event.dataTransfer.types.includes('Files')) return;
			event.preventDefault();
			dragging = false;
			open(() => droppedFiles(event.dataTransfer));
		}
		node.addEventListener('dragover', over);
		node.addEventListener('dragleave', leave);
		node.addEventListener('drop', drop);
		return () => {
			node.removeEventListener('dragover', over);
			node.removeEventListener('dragleave', leave);
			node.removeEventListener('drop', drop);
		};
	}

	async function paste() {
		pasting = true;
		error = '';
		await tick();
		pasteArea.focus();
	}
</script>

<div class={['try', { dragging }]} {@attach dropTarget}>
	<input
		hidden
		type="file"
		accept=".md,.markdown,.zip,.png,.gif,.jpg,.jpeg,.webp,.svg"
		multiple
		bind:this={filePicker}
		onchange={pick}
	/>
	<input hidden type="file" webkitdirectory multiple bind:this={folderPicker} onchange={pick} />
	<input hidden type="file" accept=".html" bind:this={priorPicker} onchange={previousExport} />
	{#if choices && !busy}
		<div class="selection">
			<strong>Which manual do you want to open?</strong>
			<p>
				Choose a folder to read only its Markdown and images. Counts include files that may be
				hidden by their metadata.
			</p>
			<div class="manuals">
				{#each choices.items as item (item.path)}
					<button type="button" disabled={item.pages > 200} onclick={() => build(item.path + '/')}>
						<b>{item.path} · {item.pages} Markdown files</b>
						<small>
							{item.pages > 200
								? 'Over 200 pages. Choose a smaller folder or use the CLI.'
								: item.samples.join(' · ')}
						</small>
					</button>
				{/each}
			</div>
			<div class="scope">
				<select aria-label="Other folder" bind:value={chooseScope}>
					<option value="">All folders</option>
					{#each choices.folders as folder (folder)}<option value={folder}>{folder}</option>{/each}
				</select>
				<button type="button" onclick={() => build(chooseScope)}>Open selection</button>
				<button class="quiet" type="button" onclick={clear}>Cancel</button>
			</div>
		</div>
	{:else if site && !pasting && draftFolder === null}
		<div class="toolbar">
			<div class="scope" tabindex="-1" bind:this={scope}>
				<strong>{site.label}</strong>
				{#if site.folders.length}
					<select
						aria-label="Folder to preview and download"
						disabled={busy || publishing}
						value={site.folder}
						onchange={(event) => build(event.currentTarget.value, site.excluded)}
					>
						<option value="">All folders</option>
						{#each site.folders as folder (folder)}
							<option value={folder}>{folder}</option>
						{/each}
					</select>
				{/if}
			</div>
			{#if !busy && !publishing}
				{#if site.source}
					<button type="button" class="quiet" onclick={paste}>Edit Markdown</button>
				{:else if paths.length > 1}
					<button type="button" class="quiet" onclick={() => choosePages(site.folder)}>
						Choose pages
					</button>
				{/if}
			{/if}
			<button type="button" class="quiet" disabled={publishing} onclick={clear}>
				{busy ? 'Cancel' : 'Clear'}
			</button>
		</div>
		{#if !busy}
			<iframe
				title="Your local Markdown site"
				sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
				referrerpolicy="no-referrer"
				src={site.preview}
			></iframe>
		{/if}
	{:else if !busy}
		{#if site && draftFolder !== null}
			<div class="selection">
				<div class="scope">
					<strong bind:this={pageList} tabindex="-1">
						Choose pages in {draftFolder || 'all folders'}
					</strong>
					<span role="status">{selected.length} of {paths.length} selected</span>
				</div>
				<div class="scope">
					<button type="button" onclick={() => (selected = [...paths])}>Select all</button>
					<button type="button" class="quiet" onclick={() => (selected = [])}>Deselect all</button>
				</div>
				<div class="pages">
					{#each paths as path (path)}
						<label>
							<input type="checkbox" value={path} bind:group={selected} />
							{path.slice(draftFolder.length)}
						</label>
					{/each}
				</div>
				<div class="scope">
					<button type="button" class="primary" disabled={!selected.length} onclick={applyPages}>
						Apply selection
					</button>
					<button type="button" class="quiet" onclick={cancelEdit}>Cancel</button>
					{#if !selected.length}<span>Select at least one page.</span>{/if}
				</div>
			</div>
		{:else if githubInput}
			<form
				class="selection"
				onsubmit={(event) => {
					event.preventDefault();
					fromGitHub(githubAddress);
				}}
			>
				<label for="github-preview">Public GitHub file, folder or repository</label>
				<input
					id="github-preview"
					type="url"
					required
					bind:this={githubField}
					bind:value={githubAddress}
					placeholder="https://github.com/owner/project/blob/main/README.md"
				/>
				<p>
					Preview requests the public files directly from GitHub without signing in. Use a local
					copy for private projects.
				</p>
				<div class="scope">
					<button type="submit" class="primary">Preview from GitHub</button>
					<button type="button" onclick={clear}>Cancel</button>
				</div>
			</form>
		{:else if pasting}
			<div class="paste">
				<label for="try-markdown">{site ? 'Edit Markdown' : 'Paste Markdown'}</label>
				<textarea
					id="try-markdown"
					bind:this={pasteArea}
					bind:value={text}
					rows="7"
					spellcheck="false"
					placeholder="# My guide&#10;&#10;Write or paste Markdown here…"></textarea>
				<div class="actions">
					<button
						type="button"
						class="primary"
						disabled={!text.trim()}
						onclick={() => open(() => [{ path: 'index.md', file: new Blob([text]) }], text)}
					>
						Preview Markdown
					</button>
					<button type="button" class="quiet" onclick={cancelEdit}>Cancel</button>
				</div>
			</div>
		{:else}
			<div class="drop">
				<svg
					width="42"
					height="38"
					viewBox="0 0 42 38"
					fill="none"
					stroke="currentColor"
					stroke-width="1.8"
					stroke-linejoin="round"
					stroke-linecap="round"
					aria-hidden="true"
				>
					<path
						d="M3 29V8a3 3 0 0 1 3-3h10l4 5h16a3 3 0 0 1 3 3v16a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"
					/>
					<path d="M21 27V16m-5 5 5-5 5 5" />
				</svg>
				<strong>
					{dragging ? 'Drop to preview' : 'Drop Markdown files, a folder or a ZIP here'}
				</strong>
				<div class="actions">
					<button
						type="button"
						class="primary"
						bind:this={chooseButton}
						onclick={() => filePicker.click()}
					>
						Choose files or ZIP
					</button>
					<button type="button" onclick={() => folderPicker.click()}>Choose folder</button>
					<button type="button" class="quiet" onclick={paste}>Paste Markdown</button>
					<button
						type="button"
						class="quiet"
						onclick={async () => {
							githubInput = true;
							error = '';
							await tick();
							githubField?.focus();
						}}
					>
						Open GitHub URL
					</button>
				</div>
				{#if names.length}
					<details class="saved">
						<summary>Open a saved project ({names.length})</summary>
						{#each names as name (name)}
							<div class="actions">
								<button type="button" onclick={() => reopen(name)}>{name}</button>
								{#if deleting === name}
									<button type="button" onclick={() => removeProject(name)}>Confirm removal</button>
									<button type="button" class="quiet" onclick={() => (deleting = '')}>
										Cancel
									</button>
								{:else}
									<button type="button" class="quiet" onclick={() => (deleting = name)}>
										Remove
									</button>
								{/if}
							</div>
						{/each}
					</details>
				{/if}
			</div>
		{/if}
	{/if}
	<div role="status" class="status">
		{#if busy}
			<span>Preparing your preview…</span>
			{#if !site || draftFolder !== null}<button type="button" class="quiet" onclick={clear}>
					Cancel
				</button>{/if}
		{:else if ready}
			<span>
				{site.pages}
				{site.pages === 1 ? 'page' : 'pages'} ·
				{site.images}
				{site.images === 1 ? 'image' : 'images'}
				{#if site.pages < paths.length}
					· {paths.length - site.pages} excluded
				{/if}
				{#if site.outside}
					· {site.outside} outside this folder
				{/if}
				{#if site.skipped}
					· {site.skipped} skipped{/if}
			</span>
			{#if !share}
				<a class="download" download="index.html" rel="external" href={site.preview}>
					Download HTML
				</a>
				<button
					type="button"
					class="primary"
					onclick={() => {
						share = true;
						saving = false;
					}}
				>
					Get a public link
				</button>
			{/if}
		{/if}
	</div>
	{#if ready && share}
		<PublishReader {site} bind:publishing close={() => (share = false)} />
	{/if}
	{#if ready && !share}
		<div class="secondary">
			<a class="download quiet" download="mark-static-site.zip" rel="external" href={site.zip}>
				Download site ZIP
			</a>
			<button
				class="quiet"
				type="button"
				onclick={() => {
					saving = !saving;
					notice = '';
				}}
			>
				Save project
			</button>
			<button class="quiet" type="button" onclick={() => priorPicker.click()}>
				Import old bookmarks
			</button>
		</div>
		{#if saving}
			<div class="selection">
				<label for="project-name">Save on this device</label>
				<p>
					Keep the selected Markdown sources and referenced images in this browser, including their
					original metadata. Only save on a trusted device. Clear closes the preview. Remove deletes
					the saved copy.
				</p>
				<input
					id="project-name"
					type="text"
					maxlength="100"
					placeholder="Project name"
					bind:value={projectName}
				/>
				<div class="scope">
					<button
						class="primary"
						type="button"
						disabled={!projectName.trim()}
						onclick={saveProject}
					>
						{names.includes(projectName.trim()) ? 'Replace saved project' : 'Save locally'}
					</button>
					<button type="button" onclick={() => (saving = false)}>Cancel</button>
				</div>
			</div>
		{/if}
		{#if notice}<p class="notice" role="status">{notice}</p>{/if}
		{#if site.legacy}
			<p class="notice" role="status">
				Matched {site.legacy.matched} of {site.legacy.total} old page bookmarks by filename. Check the
				original headings before sharing.
			</p>
		{/if}
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}
</div>
{#if ready}
	<details class="inventory" open={site.skipped > 0}>
		<summary>
			Review files · {site.pages} included · {site.skipped + paths.length - site.pages} omitted in this
			folder
		</summary>
		<ul>
			{#each paths as path (path)}
				<li><b>{site.excluded.includes(path) ? 'Excluded' : 'Included'}</b> {path}</li>
			{/each}
			{#each site.omitted as entry (entry.path)}
				<li><b>Skipped · {entry.reason}</b> {entry.path}</li>
			{/each}
			{#each site.references as path (path)}<li><b>Image</b> {path}</li>{/each}
		</ul>
	</details>
	{#if site.unavailable}
		<details class="issues">
			<summary>
				Review {site.unavailable}
				{site.unavailable === 1 ? 'issue' : 'issues'} before sharing
			</summary>
			<p>
				Check the selected pages, heading names and image paths. Only local images are supported.
			</p>
			<ul>
				{#each site.issues as issue, i (i)}
					<li>
						<code>{issue.source}</code> · {issue.kind}{#if issue.target}
							· <code>{issue.target}</code>{/if}
					</li>
				{/each}
			</ul>
			{#if site.unavailable > site.issues.length}<p>
					Showing the first {site.issues.length} issues.
				</p>{/if}
		</details>
	{/if}
	<details>
		<summary>Offline files, old bookmarks and other hosts</summary>
		<p>
			Open <code>index.html</code> to review your selected pages, search and local images offline.
			Use Import old bookmarks with an earlier numbered reader HTML file before replacing a site.
			You can also unzip the site ZIP and upload the extracted folder to
			<a href="https://app.netlify.com/drop" rel="external noopener noreferrer" target="_blank">
				Netlify Drop
			</a>
			or another static host.
		</p>
	</details>
{:else if !site}
	<details>
		<summary>Supported files and size limits</summary>
		<p>
			Choose up to 200 UTF-8 .md or .markdown files (512 KB each, 4 MB total). Include local PNG,
			JPEG, GIF, WebP or simple SVG images up to 8 MB each. The limit is 30,000 entries and 32 MB
			before and after extraction. Hidden files, private or unpublished pages, drafts, scripts and
			remote images stay out of the site.
		</p>
	</details>
{/if}

<style>
	.secondary,
	.manuals {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
	}
	.secondary {
		padding: 0 12px 12px;
	}
	.secondary .quiet {
		font-size: 14px;
	}
	.saved .actions {
		margin-top: 10px;
		overflow-wrap: anywhere;
	}
	.selection p,
	.notice {
		font-size: 14px;
		color: var(--subtle);
	}
	.notice {
		padding: 0 22px 14px;
	}
	.selection > input {
		font-size: 16px;
		border: 1px solid var(--rule);
		padding: 10px;
		border-radius: 8px;
		min-width: 0;
		background: var(--paper);
	}
	.manuals,
	.inventory ul {
		max-height: 300px;
		overflow: auto;
		overflow-wrap: anywhere;
	}
	.manuals button {
		align-items: flex-start;
		flex-direction: column;
		text-align: left;
		width: 100%;
		gap: 3px;
	}
	.manuals small {
		font-weight: 400;
		color: var(--subtle);
	}
	.inventory li {
		padding-block: 3px;
	}
	.inventory b {
		color: var(--ink);
		font-weight: 550;
		margin-right: 10px;
	}
	.try {
		margin-top: 30px;
		border-radius: 18px;
		background: var(--panel);
		box-shadow:
			0 0 0 1px var(--rule),
			0 18px 42px -26px #47200638;
		overflow: hidden;
	}
	.dragging {
		outline: 2px solid var(--accent);
	}
	.dragging iframe {
		pointer-events: none;
	}
	.drop,
	.selection,
	.paste {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 18px;
		padding: 28px;
	}
	.drop {
		padding: 38px 16px;
		margin: 10px;
		border: 1.5px dashed color-mix(in srgb, var(--ink) 24%, transparent);
		border-radius: 12px;
		text-align: center;
		justify-items: center;
		text-wrap: balance;
	}
	.dragging .drop {
		border-color: var(--accent);
		background: color-mix(in srgb, var(--accent) 6%, transparent);
	}
	.drop svg,
	details a,
	.error {
		color: var(--accent);
	}
	strong,
	label {
		font-size: 19px;
		font-weight: 610;
		line-height: 1.3;
		letter-spacing: -0.025em;
	}
	.actions,
	.toolbar,
	.scope,
	.status {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
	}
	.actions {
		justify-content: center;
	}
	.selection {
		font-size: 14px;
	}
	.selection strong {
		font-family: inherit;
		font-size: 18px;
	}
	.pages {
		overflow-y: auto;
		max-height: min(40dvh, 360px);
		border-block: 1px solid var(--rule);
	}
	.pages label {
		display: flex;
		gap: 12px;
		align-items: center;
		padding: 10px 6px;
		min-height: 44px;
		font: 14px/1.5 var(--mono);
		overflow-wrap: anywhere;
		cursor: pointer;
	}
	.pages label:hover {
		background: color-mix(in srgb, var(--ink) 5%, transparent);
	}
	.pages input {
		flex: none;
		width: 18px;
		height: 18px;
		accent-color: var(--accent);
	}
	.toolbar,
	.status:not(:empty) {
		padding: 14px 22px;
		justify-content: space-between;
	}
	.toolbar {
		background: #202121;
		color: #fafaf8;
	}
	.scope {
		flex: 1;
		min-width: 0;
	}
	.scope strong {
		font: 14px var(--mono);
		overflow-wrap: anywhere;
	}
	button,
	.download,
	.primary,
	select {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: 44px;
		padding: 8px 17px;
		border: 1px solid var(--rule);
		border-radius: 9px;
		font-size: 15px;
		font-weight: 550;
		cursor: pointer;
	}
	.download {
		color: var(--ink);
		text-decoration: none;
	}
	.download:hover {
		border-color: currentColor;
	}
	select {
		color-scheme: dark;
		background: #303232;
		color: white;
		border-color: #ffffff4d;
		max-width: 100%;
	}
	button:hover {
		color: var(--accent);
	}
	.quiet {
		border-color: transparent;
		padding-inline: 10px;
	}
	.toolbar .quiet:hover {
		color: #ff916a;
	}
	.primary {
		background: #d33e0d;
		color: white;
		text-decoration: none;
		border-color: transparent;
	}
	.primary:hover {
		background: #bc3608;
		color: white;
	}
	:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.paste .actions {
		justify-content: flex-start;
	}
	textarea {
		width: 100%;
		min-width: 0;
		border-radius: 10px;
		padding: 18px;
		background: #202121;
		color: #fafaf8;
		resize: vertical;
		font: 15px/1.65 var(--mono);
	}
	textarea::placeholder {
		color: #b6b8b8;
	}
	.status,
	details,
	.error {
		font-size: 14px;
		line-height: 1.6;
	}
	.status,
	details {
		color: var(--subtle);
	}
	.status span {
		flex: 1 1 180px;
	}
	iframe {
		display: block;
		width: 100%;
		height: clamp(390px, 65dvh, 640px);
		border-bottom: 1px solid var(--rule);
	}
	.error {
		margin: 0;
		padding: 0 24px 20px;
		overflow-wrap: anywhere;
	}
	details {
		margin-top: 16px;
	}
	.issues {
		overflow-wrap: anywhere;
	}
	.issues summary {
		color: var(--accent);
		font-weight: 550;
	}
	.issues ul {
		padding-left: 20px;
		list-style: disc;
	}
	summary {
		width: fit-content;
		cursor: pointer;
	}
	summary:hover {
		color: var(--ink);
	}
	p {
		margin-top: 6px;
	}
	details a {
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 3px;
	}
	@media (max-width: 540px) {
		.actions {
			display: grid;
			width: 100%;
			grid-template-columns: minmax(0, 1fr);
			gap: 8px;
		}
		.drop {
			padding: 24px 14px;
		}
		.paste,
		.selection,
		.toolbar,
		.status:not(:empty) {
			padding: 14px;
		}
		.toolbar .scope,
		.status span,
		.status a {
			flex-basis: 100%;
			width: 100%;
		}
		textarea,
		select {
			font-size: 16px;
		}
	}
</style>
