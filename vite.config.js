import tailwindcss from '@tailwindcss/vite';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import siteConfig from './markstatic.config.js';
import dataGenerator from './vite-plugin-generate-data.js';

const basePath = process.env.BASE_PATH ?? siteConfig.site?.basePath ?? '';

export default defineConfig(({ command, isPreview }) => ({
	plugins: [
		tailwindcss(),
		sveltekit({
			adapter: adapter(),
			preprocess: vitePreprocess(),
			prerender: {
				handleMissingId: 'ignore',
				handleHttpError: 'fail'
			},
			paths: {
				base: command === 'serve' && !isPreview ? '' : basePath,
				relative: false
			}
		}),
		dataGenerator()
	],
	server: { fs: { allow: ['..'] } }
}));
