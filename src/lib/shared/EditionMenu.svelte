<script>
	import BaseAnchor from './BaseAnchor.svelte';

	let { label, current, options, icon, language = false } = $props();
	let details;
	function close() {
		details.open = false;
	}
	function dismiss(event) {
		if (!details.contains(event.target)) close();
	}
	function keydown(event) {
		if (event.key === 'Escape' && details.open) {
			close();
			details.querySelector('summary').focus();
		}
	}
</script>

<svelte:window onclick={dismiss} onfocusin={dismiss} onkeydown={keydown} />

<details bind:this={details} name="edition" class="relative">
	<summary
		class="flex items-center justify-center gap-1.5 cursor-pointer rounded-lg hover:variant-soft-primary min-h-10 min-w-9 px-1.5"
		aria-label={label + ' · ' + current}
		title={label}
	>
		<i class={['fa-solid text-sm', icon]} aria-hidden="true"></i>
		<span class="hidden md:block max-w-28 truncate text-sm font-medium">{current}</span>
		<i class="fa-solid fa-angle-down text-xs" aria-hidden="true"></i>
	</summary>
	<nav
		class="card absolute end-0 mt-2 p-1.5 min-w-36 max-h-[60vh] overflow-y-auto"
		aria-label={label}
	>
		<p class="text-xs font-bold opacity-70 px-3 py-1">{label}</p>
		{#each options as option (option.route)}
			<BaseAnchor
				target={option.route}
				isActive={option.active}
				activeClass="bg-primary-300-600-token"
				classes="rounded-md flex items-center justify-between gap-3 text-sm px-3 py-2 hover:variant-soft-primary"
				onclick={close}
			>
				<span lang={language ? option.locale : undefined} dir="auto">{option.label}</span>
				{#if option.active}
					<i class="fa-solid fa-check" aria-hidden="true"></i>
				{/if}
			</BaseAnchor>
		{/each}
	</nav>
</details>

<style>
	summary::-webkit-details-marker {
		display: none;
	}

	summary:focus-visible {
		outline: 2px solid var(--ms-focus-ring);
		outline-offset: 2px;
	}
</style>
