import tailwindcss from '@tailwindcss/vite';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import siteConfig from './markstatic.config.js';
import dataGenerator, { publicDir } from './vite-plugin-generate-data.js';

export default defineConfig(({ command, isPreview }) => {
	const base =
		command === 'serve' && !isPreview
			? ''
			: (process.env.BASE_PATH ?? siteConfig.site?.basePath ?? '');
	return {
		plugins: [
			dataGenerator({
				rootDir: import.meta.dirname,
				config: siteConfig,
				pluginRoot: process.env.MARK_STATIC_PROJECT,
				contentDir: process.env.MARK_STATIC_SOURCE ?? siteConfig.content?.dir ?? 'static/content',
				excludeDir: process.env.MARK_STATIC_OUTPUT,
				basePath: base,
				preview: command === 'serve' && !isPreview,
				build: command === 'build'
			}),
			tailwindcss(),
			sveltekit({
				adapter: adapter(),
				preprocess: vitePreprocess(),
				files: { assets: publicDir },
				prerender: {
					// A single root README has no /content/* entries to prerender.
					handleUnseenRoutes({ routes, message }) {
						if (routes.some((route) => route !== '/content/[...slug]')) throw new Error(message);
					},
					handleMissingId: 'fail',
					handleHttpError: 'fail'
				},
				paths: { base, relative: false }
			})
		],
		server: {
			fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/*.{md,MD,markdown,mdx}'] }
		}
	};
});
