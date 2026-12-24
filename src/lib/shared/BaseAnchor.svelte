<script>
	import { resolve } from '$app/paths';

	let {
		children,
		classes = '',
		target = '/',
		isActive = false,
		activeClass = '',
		ariaLabel,
		onclick
	} = $props();

	const attributes = $derived({
		class: [classes, isActive && activeClass],
		'aria-current': isActive ? 'page' : undefined,
		'aria-label': ariaLabel,
		onclick
	});
</script>

{#if target.startsWith('http')}
	<a {...attributes} href={target} target="_blank" rel="external noopener noreferrer">
		{@render children()}
	</a>
{:else}
	<a {...attributes} href={resolve(target === '/' ? '/' : target.slice(1))}>
		{@render children()}
	</a>
{/if}
