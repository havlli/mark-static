<script>
	import { resolve } from '$app/paths';
	import { site } from '#lib/site-config.js';

	const overrides = import.meta.glob('../theme/components/*.svelte', {
		eager: true,
		import: 'default'
	});
	let { name, children, ...props } = $props();
	const Component = $derived(overrides[`../theme/components/${name}.svelte`]);
	const href = (route) => resolve(route === '/' ? '/' : route.slice(1));
</script>

{#if Component}
	<Component {site} {href} {...props} {children} />
{:else}
	{@render children()}
{/if}
