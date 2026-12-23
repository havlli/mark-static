# Advanced Techniques in SvelteKit

In this tutorial, we will explore some advanced techniques to enhance your SvelteKit applications.

## Server-Side Rendering (SSR)

SvelteKit supports server-side rendering out of the box. This allows you to pre-render pages on the server before sending them to the client.

### Enabling SSR

To render pages on a Node.js server at request time, install `@sveltejs/adapter-node` and disable prerendering for those routes.

```bash
pnpm add -D @sveltejs/adapter-node
```

In `vite.config.js`, pass the adapter to the SvelteKit plugin.

```js
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [sveltekit({ adapter: adapter() })]
});
```

## Fetching Data

You can fetch data from external APIs and use it in your components. Here's an example of fetching data in a `load` function:

```js
export async function load({ fetch }) {
	const response = await fetch('https://api.example.com/data');
	const data = await response.json();

	return {
		data
	};
}
```

Use the fetched data in your Svelte component:

```svelte
<script>
	let { data } = $props();
</script>

<main>
	<h1>Data from API</h1>
	<pre>{JSON.stringify(data, null, 2)}</pre>
</main>
```

## Using Stores

Svelte stores provide a reactive way to manage state across your application. Here's an example of creating and using a writable store:

```js
// src/lib/stores.js
import { writable } from 'svelte/store';

export const count = writable(0);
```

The template maps `#lib/*` to `./src/lib/*` in the `imports` field of `package.json`. Use that alias to import the store in a Svelte component.

```svelte
<script>
	import { count } from '#lib/stores.js';

	function increment() {
		count.update((n) => n + 1);
	}
</script>

<button onclick={increment}>Clicked {$count} times</button>
```

These techniques will help you build more dynamic and efficient SvelteKit applications.
