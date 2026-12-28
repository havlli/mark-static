import { isMainThread } from 'node:worker_threads';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import siteConfig from './markstatic.config.js';
import { publicDir } from './scripts/content-paths.mjs';

async function sitePlugins(options) {
	// Kit resolves this config again in its analysis and prerender workers.
	// Both read the built modules and staged files from the original build.
	if (options.build && !isMainThread && process.env.SVELTEKIT_FORK === 'true') return [];
	const [{ default: dataGenerator }, { default: tailwindcss }] = await Promise.all([
		import('./vite-plugin-generate-data.js'),
		import('@tailwindcss/vite')
	]);
	return [dataGenerator(options), tailwindcss()];
}

export default defineConfig(({ command, isPreview }) => {
	const base =
		command === 'serve' && !isPreview
			? ''
			: (process.env.BASE_PATH ?? siteConfig.site?.basePath ?? '');
	return {
		plugins: [
			sitePlugins({
				rootDir: import.meta.dirname,
				config: siteConfig,
				pluginRoot: process.env.MARK_STATIC_PROJECT,
				contentDir: process.env.MARK_STATIC_SOURCE ?? siteConfig.content?.dir ?? 'static/content',
				excludeDir: process.env.MARK_STATIC_OUTPUT,
				basePath: base,
				preview: command === 'serve' && !isPreview,
				build: command === 'build'
			}),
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
			warmup: { ssrFiles: ['./src/app.css', './src/routes/+layout.svelte'] },
			fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/*.{md,MD,markdown,mdx}'] }
		}
	};
});
