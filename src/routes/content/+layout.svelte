<script>
	import { afterNavigate } from '$app/navigation';
	import { getDocs } from '#lib/docs-context.js';
	import SidebarLeft from '#lib/shared/sidebar/Sidebar.svelte';

	const uid = $props.id();
	const mainId = 'ms-main-' + uid;
	const docs = getDocs();
	const messages = $derived(docs().messages);

	let { children } = $props();
	let main;
	afterNavigate(({ from, to }) => {
		if (from && to && from.url.pathname !== to.url.pathname && !to.url.hash) {
			main.scrollTo({ top: 0, behavior: 'instant' });
		}
	});
</script>

<a
	href={'#' + mainId}
	class="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-[var(--ms-accent)] focus:px-4 focus:py-2 focus:text-[var(--ms-accent-contrast)]"
>
	{messages.skip}
</a>
<aside class="docs-navigation shrink-0 h-full hidden lg:block">
	<SidebarLeft />
</aside>
<main
	bind:this={main}
	id={mainId}
	tabindex="-1"
	class="docs-scroll overflow-y-auto p-5 sm:p-10 flex-auto w-full min-w-0 scroll-pt-16 xl:scroll-pt-8 motion-safe:scroll-smooth"
>
	{@render children()}
</main>
