# Svelte Static Adapter

`@sveltejs/adapter-static` is the SvelteKit adapter used to build this project as a static site. It writes prerendered HTML, assets, and client-side JavaScript into the `build` directory.

## Why @sveltejs/adapter-static?

- **Static Site Generation**: Generates static HTML files for your SvelteKit project.
- **SEO Friendly**: Pre-renders pages, making them SEO-friendly.
- **Hosting Flexibility**: Can be hosted on any static site hosting platform, such as GitHub Pages, Netlify, or Vercel.

## Usage in This Project

In this project, @sveltejs/adapter-static is used to:

- **Generate Static Files**: Convert dynamic SvelteKit components into static HTML files for deployment.
- **Pre-render Pages**: Ensure all pages are pre-rendered to HTML for better performance and SEO.

### Installation

To install `@sveltejs/adapter-static`, use the following command:

```bash
pnpm add -D @sveltejs/adapter-static
```

### Configuration

Pass the static adapter to the SvelteKit 3 plugin in `vite.config.js`. A minimal setup looks like this.

```js
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [sveltekit({ adapter: adapter() })]
});
```

### Example Usage

Enable prerendering for all routes in `src/routes/+layout.js`.

```js
export const prerender = true;
```

The template also exports an `entries` function from `src/routes/content/[...slug]/+page.server.js` so the build includes every Markdown page, even pages without incoming links.

### Additional Resources

- [SvelteKit Documentation](https://svelte.dev/docs/kit)
- [SvelteKit GitHub Repository](https://github.com/sveltejs/kit)
- [Static Adapter Documentation](https://svelte.dev/docs/kit/adapter-static)

Feel free to explore these resources to get a deeper understanding of how @sveltejs/adapter-static works and how you can leverage it in your projects.
