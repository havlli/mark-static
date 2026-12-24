<script>
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { firstPageRoute } from 'virtual:mark-static/content';

	onMount(() => {
		goto(resolve(firstPageRoute === '/' ? '/' : firstPageRoute.slice(1)));
	});
</script>
