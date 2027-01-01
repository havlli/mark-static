<script>
	/* global URL, Blob */
	import { onDestroy, onMount, tick } from 'svelte';
	import { droppedFiles, selectedFiles, needsReview } from './try-input.js';
	import { readerClient, checkoutCommand } from './try-client.js';
	import { readerLink } from './try-github.js';
	import { readerDestination, changes } from './try-publish.js';
	import { projects } from './try-projects.js';
	import ReaderEditor from './ReaderEditor.svelte';
	import RefreshReview from './RefreshReview.svelte';
	import Command from './Command.svelte';
	import PublishReader from './PublishReader.svelte';
	import ReaderReview from './ReaderReview.svelte';

	let filePicker, folderPicker, priorPicker;
	let choices = $state.raw(null);
	let share = $state(false);
	let publishing = $state(false);
	let names = $state([]);
	let saving = $state(false);
	let projectName = $state('');
	let savedName = $state('');
	let autosave = $state(false);
	let saveAutomatically = $state(false);
	let revision;
	let destination = $state.raw(null);
	let notice = $state('');
	let githubAddress = $state('');
	let githubInput = $state(false);
	let githubField = $state();
	let chooseScope = $state('');
	let deleting = $state('');
	let editSnapshot = $state.raw(null);
	let recovery = $state.raw(null);
	let chooseButton = $state();
	let scope = $state();
	let worker, pending;
	let refreshing = false;
	let candidate = $state.raw(null);
	let generation = 0;
	let site = $state.raw(null);
	let busy = $state(false);
	let progress = $state.raw(null);
	function reportProgress(value) {
		progress = value;
	}
	let error = $state('');
	let help = $state('');
	let dragging = $state(false);
	let pasting = $state(false);
	let editPath = $state('');
	let text = $state('');
	let draftFolder = $state(null);
	let draftPaths = $state.raw(null);
	let selected = $state([]);
	let pageList = $state();
	let copyFallback = $state('');
	const ready = $derived(site && !busy && !pasting && !candidate && draftFolder === null);
	const paths = $derived(draftPaths ?? site?.paths ?? []);
	const readmeOnly = $derived(
		site?.included.length === 1 &&
			paths.length > 1 &&
			/^readme\.(?:md|markdown)$/i.test(site.included[0].slice(site.folder.length))
	);
	const sensitive = $derived(paths.filter(needsReview));
	const repairs = $derived(site?.repairs ?? []);

	onMount(() => {
		projects('list')
			.then((values) => (names = values))
			.catch(() => {});
	});

	export function fromGitHub(address) {
		if (publishing || busy) return;
		if (
			(site || pasting) &&
			!window.confirm(
				'Open the GitHub source and close this preview? Unsaved changes will be lost.'
			)
		)
			return;
		githubAddress = address.trim();
		open(() => undefined, githubAddress);
		document.getElementById('try-files')?.scrollIntoView();
	}

	function reopen(name) {
		open(
			async () => {
				const project = await projects('open', name);
				if (!project) throw new Error('That saved project is no longer available.');
				return project;
			},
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

	async function persist(name, automatic) {
		const current = generation;
		// The list can change while the worker prepares a snapshot. Only an
		// explicit "Replace saved project" may overwrite another named copy.
		const action = automatic ? 'update' : names.includes(name) ? 'replace' : 'save';
		try {
			const { snapshot, error: failure, ...settings } = await worker.request({ save: true });
			if (failure || generation !== current) throw new Error(failure);
			const next = globalThis.crypto.randomUUID();
			await projects(
				action,
				name,
				{
					files: snapshot,
					...settings,
					recovery,
					destination,
					autosave,
					revision: next
				},
				revision
			);
			if (generation !== current) return;
			revision = next;
			savedName = name;
			if (!names.includes(name)) names = [...names, name].sort();
			notice = 'Saved “' + name + '” on this device.';
			saving = false;
		} catch (cause) {
			if (generation !== current) return;
			autosave = false;
			error =
				cause.name === 'ConstraintError'
					? 'Another tab saved a project with that name. Choose a different name to keep both copies.'
					: 'Could not save this project. Check storage and other open tabs, or download the project ZIP.';
		}
	}

	async function saveProject() {
		const name = projectName.trim();
		if (!name || busy) return;
		const current = generation;
		busy = true;
		error = notice = '';
		autosave = saveAutomatically;
		await persist(name, name === savedName);
		if (generation === current) busy = false;
	}

	async function onDestination(value) {
		destination = readerDestination(value);
		if (!savedName) {
			if (destination) {
				saveAutomatically = autosave;
				saving = true;
				notice = 'Save this project on this device to update the same address later.';
			}
			return;
		}
		const next = globalThis.crypto.randomUUID();
		await projects('destination', savedName, { destination, revision: next }, revision);
		revision = next;
	}

	function previousExport(event) {
		const file = event.currentTarget.files[0];
		event.currentTarget.value = '';
		if (file) build(site.folder, site.excluded, { legacy: file });
	}

	function release() {
		if (!site) return;
		URL.revokeObjectURL(site.preview);
		URL.revokeObjectURL(site.zip);
		site = null;
	}

	function discardRefresh() {
		if (refreshing) {
			generation++;
			refreshing = busy = false;
		}
		pending?.close();
		pending = null;
		candidate = null;
	}

	function dispose() {
		generation++;
		choices = progress = null;
		share = saving = githubInput = autosave = saveAutomatically = refreshing = false;
		notice = projectName = savedName = chooseScope = deleting = help = copyFallback = editPath = '';
		destination = null;
		revision = undefined;
		recovery = editSnapshot = null;
		discardRefresh();
		worker?.close();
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
		if (refreshing) {
			discardRefresh();
			await tick();
			scope?.focus({ preventScroll: true });
			return;
		}
		dispose();
		busy = pasting = dragging = false;
		error = text = githubAddress = '';
		await tick();
		chooseButton?.focus({ preventScroll: true });
	}

	async function show(data, save) {
		const current = generation;
		choices = null;
		release();
		site = {
			...data,
			blob: data.preview,
			preview: URL.createObjectURL(data.preview),
			zip: URL.createObjectURL(data.zip)
		};
		pasting = false;
		editSnapshot = null;
		draftFolder = null;
		draftPaths = null;
		text = editPath = copyFallback = help = '';
		selected = [];
		if (save && savedName && autosave) await persist(savedName, true);
		if (current !== generation) return;
		busy = false;
		await tick();
		scope?.focus({ preventScroll: true });
	}

	async function build(folder, excluded = [], options = {}) {
		const current = generation;
		share = saving = false;
		notice = error = help = '';
		busy = true;
		try {
			progress = null;
			const data = await worker.request({ folder, excluded, ...options }, reportProgress);
			if (generation !== current) return;
			if (data.choosePages) {
				busy = false;
				return choosePages(data.folder, data.choosePages, options.inspectSiblings);
			}
			if (data.choices || data.error) {
				busy = false;
				error = data.error ?? '';
				if (/MDX|200 Markdown|32 MB/.test(error))
					help = checkoutCommand(data.origin, data.cliFolder ?? data.folder, /MDX/.test(error));
				if (!site && (data.choices || data.folders?.length)) {
					choices = {
						items: data.choices ?? choices?.items ?? [],
						folders: data.folders,
						origin: data.origin
					};
					chooseScope = '';
				}
				return;
			}
			if (site) recovery = null;
			await show(data, Boolean(site));
		} catch (cause) {
			if (generation !== current) return;
			busy = false;
			error = cause.message;
		}
	}

	async function open(selection, github, name, pasted = false) {
		if (publishing || busy) return;
		dispose();
		const current = generation;
		busy = true;
		pasting = pasted;
		if (!pasted) text = '';
		error = '';
		try {
			const input = await selection();
			if (generation !== current) return;
			const saved = name ? input : undefined;
			if (saved) {
				projectName = savedName = name;
				revision = saved.revision;
				recovery = saved.recovery;
				destination = readerDestination(saved.destination);
				autosave = Boolean(saved.autosave);
			}
			worker = readerClient();
			await build('', [], {
				github,
				files: saved ? saved.files : input,
				saved: saved && {
					legacy: saved.legacy,
					prefix: saved.prefix,
					origin: saved.origin,
					edited: saved.edited,
					originals: saved.originals,
					githubPaths: saved.githubPaths,
					imagePaths: saved.imagePaths,
					repairs: saved.repairs,
					baseFolder: saved.baseFolder
				}
			});
		} catch (cause) {
			if (generation !== current) return;
			error = cause.message || 'Choose a readable Markdown file.';
			busy = false;
		}
	}

	async function refresh(selection) {
		if (!ready || publishing || share) return;
		const current = generation;
		refreshing = busy = true;
		notice = error = '';
		try {
			if (!site.manifest)
				throw new Error('Refresh requires a secure connection. Open this site over HTTPS.');
			const files = selection && (await selection());
			if (generation !== current) return;
			pending = readerClient();
			progress = null;
			const data = await pending.request(
				{
					files,
					github: files ? undefined : site.origin?.url,
					refresh: site.refresh
				},
				reportProgress
			);
			if (generation !== current) return;
			if (data.error || !data.manifest)
				throw new Error(data.error || 'Could not compare these files.');
			candidate = { data, diff: changes(site.manifest, data.manifest) };
		} catch (cause) {
			if (generation !== current) return;
			refreshing = false;
			discardRefresh();
			error = cause.message || 'Could not refresh the project.';
		} finally {
			if (generation === current) refreshing = busy = false;
		}
	}

	async function applyRefresh(decisions) {
		const current = generation;
		error = notice = '';
		refreshing = busy = true;
		try {
			const applying = Boolean(decisions);
			const before = applying && (await worker.request({ save: true }));
			if (generation !== current) return;
			if (before?.error) throw new Error(before.error);
			let data;
			if (!applying) {
				pending = readerClient();
				data = await pending.request({ files: recovery.snapshot, saved: recovery });
			} else if (decisions.size) data = await pending.request({ resolve: decisions });
			else data = candidate.data;
			if (generation !== current) return;
			if (!data.preview) throw new Error(data.error || 'Could not apply these changes.');
			worker.close();
			worker = pending;
			pending = candidate = null;
			refreshing = false;
			recovery = before || null;
			await show(data, true);
		} catch (cause) {
			if (generation !== current) return;
			if (!decisions) pending?.close();
			refreshing = busy = false;
			error = cause.message;
		}
	}

	async function choosePages(folder, available = site.paths, requested = []) {
		draftFolder = folder;
		draftPaths = available;
		selected = available.filter(
			(path) => site?.included.includes(path) || requested.includes(path)
		);
		share = saving = false;
		error = '';
		await tick();
		pageList?.focus({ preventScroll: true });
	}

	function applyPages() {
		const excluded = (site?.excluded ?? []).filter((path) => !path.startsWith(draftFolder));
		build(draftFolder, excluded.concat(paths.filter((path) => !selected.includes(path))), {
			confirmed: true
		});
	}

	async function cancelEdit() {
		if (!site) return clear();
		pasting = false;
		editSnapshot = null;
		draftFolder = draftPaths = null;
		selected = [];
		text = editPath = error = '';
		await tick();
		scope?.focus({ preventScroll: true });
	}

	function pick(event) {
		const input = event.currentTarget;
		if (input.files.length) {
			const selection = () => selectedFiles(input.files);
			if (site) refresh(selection);
			else open(selection);
		}
		input.value = '';
	}

	function dropTarget(node) {
		function over(event) {
			if (!event.dataTransfer.types.includes('Files')) return;
			event.preventDefault();
			if (!publishing && !busy) dragging = true;
		}
		function leave(event) {
			if (!node.contains(event.relatedTarget)) dragging = false;
		}
		function drop(event) {
			if (!event.dataTransfer.types.includes('Files')) return;
			event.preventDefault();
			dragging = false;
			if (busy || publishing) return;
			const selection = () => droppedFiles(event.dataTransfer);
			if (!site && !pasting) open(selection);
			else if (ready && !share && !site.origin) refresh(selection);
			else error = 'Clear the current preview to open a different project.';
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

	async function edit(path) {
		const current = generation;
		error = notice = '';
		share = saving = false;
		if (path) {
			busy = true;
			try {
				const data = await worker.request({ read: path });
				if (generation !== current) return;
				if (data.error) throw new Error(data.error);
				const snapshot = await worker.request({ save: true });
				if (generation !== current) return;
				if (snapshot.error) throw new Error(snapshot.error);
				editSnapshot = snapshot;
				editPath = path;
				text = data.text;
			} catch (cause) {
				if (current === generation) error = cause.message;
				return;
			} finally {
				if (current === generation) busy = false;
			}
		}
		pasting = true;
	}

	function previewText() {
		if (site) return build(site.folder, site.excluded, { edit: { path: editPath, text } });
		open(() => [{ path: 'index.md', file: new Blob([text]) }], undefined, undefined, true);
	}

	async function downloadProject() {
		const current = generation;
		error = '';
		busy = true;
		try {
			const data = await worker.request({ archive: true });
			if (current !== generation) return;
			if (data.error) throw new Error(data.error);
			const url = URL.createObjectURL(data.archive);
			const link = document.createElement('a');
			link.download = 'mark-static-project.zip';
			link.href = url;
			link.click();
			window.setTimeout(() => URL.revokeObjectURL(url), 30000);
		} catch (cause) {
			if (current === generation) error = cause.message;
		} finally {
			if (current === generation) busy = false;
		}
	}

	async function copyReader() {
		const current = site;
		let link;
		try {
			link = readerLink(site.origin, window.location.href);
			await window.navigator.clipboard.writeText(link);
			if (current === site)
				notice = 'Link copied. It opens this public GitHub revision while the source is available.';
		} catch {
			if (current !== site) return;
			if (link) copyFallback = link;
			else error = 'Open a single public GitHub Markdown file to copy a reader link.';
		}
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
	{#if candidate}
		<RefreshReview {candidate} {busy} accept={applyRefresh} cancel={discardRefresh} />
	{:else if choices && !busy}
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
					{#if item.pages > 200}
						<Command command={checkoutCommand(choices.origin, item.path + '/')} />
					{/if}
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
				<strong>{savedName || site.label}</strong>
				{#if site.folders.length}
					<select
						aria-label="Folder to preview and download"
						disabled={busy || publishing || share}
						value={site.folder}
						onchange={(event) => {
							const folder = event.currentTarget.value;
							// Keep the displayed scope in sync with the last successful preview.
							event.currentTarget.value = site.folder;
							build(folder, site.excluded);
						}}
					>
						<option value="">All folders</option>
						{#each site.folders as folder (folder)}
							<option value={folder}>{folder}</option>
						{/each}
					</select>
				{/if}
			</div>
			{#if !busy && !publishing && !share}
				{#if site.included.length === 1}
					<button type="button" class="quiet" onclick={() => edit(site.included[0])}>
						Edit Markdown
					</button>
				{:else}
					<select
						aria-label="Edit Markdown"
						value=""
						onchange={(event) => edit(event.currentTarget.value)}
					>
						<option disabled value="">Edit a page…</option>
						{#each site.included as path (path)}<option value={path}>
								{path.slice(site.folder.length)}
							</option>{/each}
					</select>
				{/if}
				{#if paths.length > 1 && !readmeOnly}
					<button type="button" class="quiet" onclick={() => choosePages(site.folder)}>
						Choose pages
					</button>
				{/if}
			{/if}
			<button type="button" class="quiet" disabled={publishing} onclick={clear}>
				{busy ? 'Cancel' : 'Clear'}
			</button>
		</div>
		{#if !busy && !publishing && !share && (readmeOnly || sensitive.length || site.flagged.length)}
			<div class="scope selection-banner">
				{#if readmeOnly}
					<b>README only · 1 of {paths.length} pages</b>
					<button type="button" class="primary" onclick={() => choosePages(site.folder)}>
						Review all {paths.length} pages
					</button>
				{/if}
				{#if sensitive.length || site.flagged.length}
					<span>
						Check potentially private files before sharing. {site.flagged.length} included.
					</span>
					<code>{[...new Set([...site.flagged, ...sensitive])].slice(0, 3).join(' · ')}</code>
				{/if}
			</div>
		{/if}
		{#if recovery && !busy && !share}
			<div class="scope selection-banner">
				<button type="button" onclick={() => applyRefresh()}>Undo refresh</button>
				<span>
					Restore the previous copy before your next edit or selection. The published site stays
					unchanged.
				</span>
			</div>
		{/if}
		{#if !busy}
			<iframe
				title="Your local Markdown site"
				sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
				referrerpolicy="no-referrer"
				src={site.origin?.pinned && site.origin.heading
					? site.preview + '#read=' + encodeURIComponent(site.origin.heading)
					: site.preview}
			></iframe>
		{/if}
	{:else if !busy}
		{#if draftFolder !== null}
			<div class="selection">
				<div class="scope">
					<strong bind:this={pageList} tabindex="-1">
						Choose pages in {draftFolder || 'all folders'}
					</strong>
					<span role="status">{selected.length} of {paths.length} selected</span>
				</div>
				{#if site && draftFolder !== site.folder}
					<p>
						Check the selected pages and their images. Changing the folder resets link repairs and
						imported bookmarks.
					</p>
				{/if}
				{#if !site}
					<p>The README could not be included. Choose which other pages to preview.</p>
				{/if}
				<div class="scope">
					<button type="button" onclick={() => (selected = [...paths])}>Select all</button>
					{#if paths.some((path) => needsReview(path))}
						<button
							type="button"
							onclick={() => (selected = paths.filter((path) => !needsReview(path)))}
						>
							Select all except flagged pages
						</button>
					{/if}
					{#if paths.some( (path) => /^readme\.(?:md|markdown)$/i.test(path.slice(draftFolder.length)) )}
						<button
							type="button"
							onclick={() =>
								(selected = paths.filter((path) =>
									/^readme\.(?:md|markdown)$/i.test(path.slice(draftFolder.length))
								))}
						>
							README only
						</button>
					{/if}
					<button type="button" class="quiet" onclick={() => (selected = [])}>Deselect all</button>
				</div>
				<div class="pages">
					{#each paths as path (path)}
						<label>
							<input type="checkbox" value={path} bind:group={selected} />
							{path.slice(draftFolder.length)}
							{#if needsReview(path)}<b>Check before sharing</b>{/if}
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
					Preview requests public files and checks relative links directly with GitHub. A single
					file can include images from the same revision. Use a local copy for private projects.
				</p>
				<div class="scope">
					<button type="submit" class="primary">Preview from GitHub</button>
					<button type="button" onclick={clear}>Cancel</button>
				</div>
			</form>
		{:else if pasting}
			<ReaderEditor
				bind:text
				path={editPath && editPath.slice(site.folder.length)}
				snapshot={editSnapshot}
				apply={previewText}
				cancel={cancelEdit}
			/>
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
					<button type="button" class="quiet" onclick={() => edit()}>Paste Markdown</button>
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
			<span>
				{#if progress && progress.done < progress.total}Reading {progress.done} of {progress.total} Markdown
					files…{:else}Preparing your preview…{/if}
			</span>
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
				{#if site.origin?.pinned && !site.edited}
					<button class="primary" type="button" onclick={copyReader}>Copy reader link</button>
				{/if}
				<a class="download" download="index.html" rel="external" href={site.preview}>
					Download HTML
				</a>
				<button
					type="button"
					class={{ primary: !site.origin?.pinned || site.edited }}
					onclick={() => {
						share = true;
						saving = false;
					}}
				>
					{destination
						? 'Update site'
						: site.origin?.pinned && !site.edited
							? 'Publish a copy'
							: 'Get a public link'}
				</button>
			{/if}
		{/if}
	</div>
	{#if ready && share}
		<PublishReader
			{site}
			bind:publishing
			{destination}
			{onDestination}
			close={() => (share = false)}
		/>
	{/if}
	{#if ready && !share}
		{#if site.origin?.pinned && !site.edited}
			<p class="notice">
				The reader link opens this public GitHub revision. It depends on the source remaining
				available.
			</p>
		{/if}
		{#if copyFallback}<div class="selection">
				<label for="reader-url">Copy this link</label><input
					id="reader-url"
					readonly
					value={copyFallback}
					onfocus={(event) => event.currentTarget.select()}
				/>
			</div>{/if}
		<div class="secondary">
			<a class="download quiet" download="mark-static-site.zip" rel="external" href={site.zip}>
				Download site ZIP
			</a>
			<button
				class="quiet"
				type="button"
				onclick={() => {
					saving = !saving;
					projectName = savedName;
					saveAutomatically = autosave;
					notice = '';
				}}
			>
				Save project
			</button>
			{#if site.origin}
				<button type="button" class="quiet" onclick={() => refresh()}>Refresh from GitHub</button>
			{:else}
				<button type="button" class="quiet" onclick={() => folderPicker.click()}>
					Refresh folder
				</button>
				<button type="button" class="quiet" onclick={() => filePicker.click()}>
					Refresh files or ZIP
				</button>
			{/if}
		</div>
		{#if saving}
			<div class="selection">
				<label for="project-name">Save on this device</label>
				<p>
					Keep the selected Markdown sources and referenced images in this browser, including their
					original metadata, edited pages’ original text, source details, publishing address and the
					last refresh backup until your next change. Only save on a trusted device. Clear closes
					the preview. Remove deletes the saved copy.
				</p>
				<input
					id="project-name"
					type="text"
					maxlength="100"
					placeholder="Project name"
					bind:value={projectName}
				/>
				<label class="autosave">
					<input type="checkbox" bind:checked={saveAutomatically} /> Autosave applied edits, selections
					and refreshes on this device
				</label>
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
		{#if site.origin || savedName}
			<p class="notice">
				{#if site.origin}Source · {site.origin.url} · {site.origin.commit.slice(0, 10)}{/if}
				{#if site.edited}
					· Edited locally{/if}
				{#if savedName && autosave}
					· Autosave on{/if}
				{#if destination}
					· {destination.url}{/if}
			</p>
		{/if}
		{#if site.legacy}
			<p class="notice" role="status">
				Matched {site.legacy.matched} of {site.legacy.total} old page bookmarks by filename. Check the
				original headings before sharing.
			</p>
		{/if}
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}
	{#if help}<div class="selection">
			<p>
				{#if help.startsWith('git clone')}Run in a new folder to review a local copy at this GitHub
					revision.{:else}Review a local copy with the CLI from your project folder.{/if}
			</p>
			<Command command={help} />
		</div>{/if}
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
	{#if !share}
		<ReaderReview
			{site}
			{repairs}
			onReview={(paths) => build('', [], { inspectSiblings: paths })}
			onApply={(rules, discard) => build(site.folder, site.excluded, { repairs: rules, discard })}
		/>
		<details>
			<summary>Editable project and old bookmarks</summary>
			<p>
				The project ZIP contains the selected Markdown with original metadata, referenced images and
				reader settings. Open it here to keep editing. Check the original sources before sharing
				this ZIP.
			</p>
			{#if site.neighbors?.some((group) => group.kind === 'github')}
				<p>
					The project ZIP keeps the images but omits the GitHub connection. Links to neighboring
					files may be unavailable when you reopen it. Save on this device to keep verified GitHub
					destinations.
				</p>
			{/if}
			<div class="actions">
				<button type="button" onclick={downloadProject}>Download project ZIP</button>
				<button type="button" onclick={() => priorPicker.click()}>Import old bookmarks</button>
			</div>
		</details>
	{/if}
	<details>
		<summary>Offline files and other hosts</summary>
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
			external images stay out of the site. Public GitHub files can include verified images from the
			same revision.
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
	.selection {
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
	.selection-banner {
		padding: 12px 22px;
		background: var(--paper);
		font-size: 14px;
		overflow-wrap: anywhere;
	}
	.selection-banner code {
		overflow-wrap: anywhere;
		min-width: 0;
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
	.notice {
		overflow-wrap: anywhere;
	}
	.autosave {
		display: flex;
		align-items: center;
		gap: 9px;
		letter-spacing: 0;
		font: inherit;
		cursor: pointer;
	}
	.autosave input {
		flex: none;
		width: 17px;
		height: 17px;
		accent-color: var(--accent);
	}
	details .actions {
		justify-content: flex-start;
		margin-top: 10px;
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
		select {
			font-size: 16px;
		}
	}
</style>
