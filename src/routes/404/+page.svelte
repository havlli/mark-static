<script>
	import { getDocs } from '#lib/docs-context.js';
	const docs = getDocs();
	const messages = $derived(docs().messages);
</script>

<div class="flex flex-col items-center justify-center w-full">
	<div class="flex items-end justify-start">
		<h1 class="h1 font-bold pr-2">404</h1>
		<p class="h3 font-bold opacity-90">{messages.notFound}</p>
	</div>
	<span class="opacity-60">{messages.error}</span>
</div>
