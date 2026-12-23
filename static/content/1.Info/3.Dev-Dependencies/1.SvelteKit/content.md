# SvelteKit

SvelteKit is the framework used to build this project. It provides file-based routing, server-side data loading, prerendering, and adapter-based deployment while keeping the authoring model close to standard Svelte components.

## Why SvelteKit?

- **Routing**: Routes are defined by files, and this project uses a catch-all route for arbitrary content depth.
- **Performance**: Svelte components compile to efficient JavaScript and SvelteKit prerenders static pages when possible.
- **Flexibility**: SvelteKit supports server rendering, static generation, and adapter-based deployment targets.

## Usage in This Project

In this project, SvelteKit is used to handle:

- **Routing**: The `/content/[...slug]` route serves every generated content page.
- **Data Loading**: `+page.server.js` resolves generated page metadata, fetches Markdown, renders it to HTML, sanitizes it, and rewrites local asset URLs.
- **Static Site Generation**: `@sveltejs/adapter-static` prerenders the project into the `build` directory for static hosting.

### Installation

To install SvelteKit, use the following command:

```bash
pnpm add -D @sveltejs/kit @sveltejs/vite-plugin-svelte svelte vite
```

### Configuration

SvelteKit 3 reads its configuration from the `sveltekit` plugin in `vite.config.js`. This example shows how the template handles static hosting.

```js
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import siteConfig from './markstatic.config.js';

const basePath = process.env.BASE_PATH ?? siteConfig.site?.basePath ?? '';

export default defineConfig(({ command, isPreview }) => ({
	plugins: [
		sveltekit({
			adapter: adapter(),
			preprocess: vitePreprocess(),
			prerender: { handleMissingId: 'ignore', handleHttpError: 'fail' },
			paths: {
				base: command === 'serve' && !isPreview ? '' : basePath,
				relative: false
			}
		})
	]
}));
```

The development server runs at the site root. Builds and previews use `site.basePath` from `markstatic.config.js` unless you set `BASE_PATH`. Keep the template's Tailwind and content generation plugins alongside `sveltekit`.

### Additional Resources

- [SvelteKit Documentation](https://svelte.dev/docs/kit)
- [SvelteKit GitHub Repository](https://github.com/sveltejs/kit)
