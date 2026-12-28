<script>
	import { resolve } from '$app/paths';
	import { site } from '#lib/site-config.js';

	const overrides = import.meta.glob(
		['/src/lib/theme/components/*.svelte', '/src/website/components/Header.svelte'],
		{
			eager: true,
			import: 'default'
		}
	);
	let { name, children, ...props } = $props();
	const Component = $derived(
		overrides[`/src/lib/theme/components/${name}.svelte`] ??
			overrides[`/src/website/components/${name}.svelte`]
	);
	const href = (route) => resolve(route === '/' ? '/' : route.slice(1));
</script>

{#if Component}
	<Component {site} {href} {...props} {children} />
{:else}
	{@render children()}
{/if}
