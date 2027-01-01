<script>
	import { onMount } from 'svelte';
	let { candidate, busy, accept, cancel } = $props();
	let title = $state();
	onMount(() => title.focus());
	const incoming = $derived(candidate.data);
	const diff = $derived(candidate.diff);
	const comparisons = $derived(incoming.comparisons ?? []);
	let choices = $state([]);
	const unresolved = $derived(comparisons.some((item, i) => !item.keep && !choices[i]));
	function apply() {
		if (busy || unresolved) return;
		accept(new Map(comparisons.map((item, i) => [item.path, choices[i] || 'local'])));
	}
</script>

<section aria-labelledby="refresh-title">
	<h3 id="refresh-title" tabindex="-1" bind:this={title}>Review the refresh</h3>
	{#if incoming.origin}<p>
			GitHub revision <code>{incoming.origin.commit.slice(0, 10)}</code>
		</p>{/if}
	<p>
		{diff.edited.length} changed · {diff.added.length} added · {diff.removed.length} removed · {incoming
			.excluded.length} unselected pages
	</p>
	{#if incoming.skipped}<p>{incoming.skipped} files skipped in the new source.</p>{/if}
	<ul>
		{#each diff.edited as path (path)}<li>Changed · {path}</li>{/each}
		{#each diff.added as path (path)}<li>New image · {path}</li>{/each}
		{#each diff.removed as path (path)}<li>Removed · {path}</li>{/each}
		{#each incoming.excluded as path (path)}<li>
				Excluded · {path.slice(incoming.folder.length)}
			</li>{/each}
	</ul>
	{#if comparisons.length}
		<p>
			Choose a version for each conflict. Your edits stay selected when the original file hasn’t
			changed.
		</p>
		{#each comparisons as entry, i (entry.path)}
			<details open={!entry.keep}>
				<summary>
					{entry.path} · {choices[i] === 'incoming'
						? entry.incoming === null
							? 'Removing this page'
							: 'Using incoming source'
						: choices[i] === 'local' || entry.keep
							? 'Keeping local changes'
							: entry.blocked
								? 'No longer public or readable'
								: entry.incoming === null
									? 'Removed from source'
									: 'Changed in both copies'}
				</summary>
				<div class="versions">
					<div>
						<b>Original source</b>
						<pre>{entry.base ??
								(entry.base === null ? 'Absent in previous source' : 'No original saved')}</pre>
					</div>
					<div>
						<b>Your draft</b>
						<pre>{entry.local}</pre>
					</div>
					<div>
						<b>Incoming source</b>
						<pre>{entry.incoming ??
								(entry.blocked ? 'Unavailable for inclusion' : 'File removed')}</pre>
					</div>
				</div>
				{#if entry.blocked}<p>
						The incoming file is hidden, unreadable or has a different spelling. Cancel to keep your
						current project.
					</p>{/if}
				<label>
					Version to use for {entry.path}
					<select
						disabled={busy}
						value={choices[i] ?? (entry.keep ? 'local' : '')}
						onchange={(e) => (choices[i] = e.currentTarget.value)}
					>
						{#if !entry.keep}<option disabled value="">Choose a version…</option>{/if}
						{#if !entry.blocked}<option value="local">Keep my draft</option>{/if}
						<option value="incoming">
							{entry.incoming === null ? 'Remove this page' : 'Use incoming source'}
						</option>
					</select>
				</label>
			</details>
		{/each}
	{/if}
	<p>
		New pages stay excluded. Use Choose pages after applying to include them. You can undo this
		refresh until your next change. Nothing will be published.
	</p>
	<div class="buttons">
		<button type="button" disabled={busy || unresolved} onclick={apply}>Apply refresh</button>
		<button type="button" onclick={cancel}>Cancel</button>
	</div>
</section>

<style>
	section {
		display: grid;
		gap: 12px;
		grid-template-columns: minmax(0, 1fr);
		padding: clamp(14px, 3vw, 26px);
		font-size: 14px;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	h3 {
		font-size: 19px;
	}
	ul,
	pre {
		overflow: auto;
		max-height: 230px;
		font: 13px/1.6 var(--mono);
	}
	ul:empty {
		display: none;
	}
	pre {
		white-space: pre-wrap;
		padding: 10px;
		border: 1px solid var(--rule);
		border-radius: 8px;
		background: var(--paper);
	}
	details {
		border-top: 1px solid var(--rule);
		padding-top: 10px;
	}
	summary {
		cursor: pointer;
		font-weight: 600;
	}
	.versions {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 10px;
		margin-block: 12px;
	}
	label,
	.buttons {
		display: flex;
		gap: 10px;
		flex-wrap: wrap;
		align-items: center;
	}
	button,
	select {
		min-height: 44px;
		padding: 8px 14px;
		border: 1px solid var(--rule);
		border-radius: 8px;
		font-size: 16px;
		cursor: pointer;
		max-width: 100%;
	}
	button:first-child {
		background: #d33e0d;
		color: white;
	}
	:disabled {
		opacity: 0.55;
		cursor: default;
	}
	:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 3px;
	}
	@media (max-width: 720px) {
		.versions {
			grid-template-columns: minmax(0, 1fr);
		}
	}
</style>
