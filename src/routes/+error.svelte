<script>
	import { getDocs } from '#lib/docs-context.js';
	const docs = getDocs();
	const messages = $derived(docs().messages);

	let { error } = $props();
</script>

<div class="flex flex-col items-center justify-center w-full">
	<div class="flex items-end justify-start">
		<h1 class="h1 font-bold pr-2">{error.status}</h1>
		<p class="h3 font-bold opacity-90">
			{error.status === 404 ? messages.notFound : error.message}
		</p>
	</div>
	<span class="opacity-60">{messages.error}</span>
</div>
