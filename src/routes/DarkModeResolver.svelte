<script>
	import { onMount } from 'svelte';
	import { asset } from '$app/paths';

	let isDarkMode = $state(false);

	const handleDarkModeChange = () => {
		isDarkMode = document.documentElement.classList.contains('dark');
	};

	onMount(() => {
		handleDarkModeChange();

		const observer = new MutationObserver(handleDarkModeChange);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ['class']
		});

		return () => observer.disconnect();
	});
</script>

<svelte:head>
	{#if isDarkMode}
		<link id="highlight-dark" rel="stylesheet" href={asset('css/github-dark.min.css')} />
	{:else}
		<link id="highlight-light" rel="stylesheet" href={asset('css/github.min.css')} />
	{/if}
</svelte:head>
