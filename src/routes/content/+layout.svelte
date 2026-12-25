<script>
	import { getDocs } from '#lib/docs-context.js';
	import SidebarLeft from '#lib/shared/sidebar/Sidebar.svelte';

	const uid = $props.id();
	const mainId = 'ms-main-' + uid;
	const docs = getDocs();
	const messages = $derived(docs().messages);

	let { children } = $props();
</script>

<a
	href={'#' + mainId}
	class="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-primary-500 focus:px-4 focus:py-2 focus:text-white"
>
	{messages.skip}
</a>
<aside class="w-auto h-full hidden lg:block">
	<SidebarLeft />
</aside>
<main id={mainId} tabindex="-1" class="overflow-y-auto p-10 flex-auto w-full scroll-smooth">
	{@render children()}
</main>
