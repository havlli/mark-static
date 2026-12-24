import fs from 'node:fs/promises';
import path from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { assertValid, createDocsCompiler } from './scripts/compile-docs.mjs';
import { manifestModule } from './scripts/generate-content.mjs';

const contentId = 'virtual:mark-static/content';
const pagesId = 'virtual:mark-static/pages';
export const publicDir = '.svelte-kit/mark-static/public';

function inside(root, file) {
	const relative = path.relative(root, file);
	return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

async function stageAssets(rootDir, contentRoot, assets, previous, changed) {
	const target = path.join(rootDir, publicDir);
	const reset = !previous || changed.some((file) => !inside(contentRoot, file));
	if (reset) {
		await fs.rm(target, { recursive: true, force: true });
		await fs.cp(path.join(rootDir, 'static'), target, {
			recursive: true,
			filter: async (file) =>
				!inside(contentRoot, file) &&
				!/\.(md|markdown|mdx)$/i.test(file) &&
				!(await fs.lstat(file)).isSymbolicLink()
		});
	} else {
		for (const file of previous.keys()) {
			if (!assets.has(file)) await fs.rm(path.join(target, 'content', file), { force: true });
		}
	}
	for (const [file, source] of assets) {
		if (!reset && previous.has(file) && !changed.some((name) => inside(name, source))) continue;
		const output = path.join(target, 'content', file);
		await fs.mkdir(path.dirname(output), { recursive: true });
		await fs.copyFile(source, output);
	}
}

export default function dataGenerator(options) {
	const { rootDir, contentDir, config } = options;
	const { site, theme, homepage, content } = config;
	const publicConfig = JSON.stringify({ site, theme, homepage, content });
	const contentRoot = path.resolve(rootDir, contentDir);
	const compile = createDocsCompiler(options);
	let previous;
	let modules;
	async function refresh(changed = []) {
		const { manifest, html, assets, errors } = await compile(changed);
		if (options.build) assertValid(errors);
		else for (const error of errors) console.warn(error);

		await stageAssets(rootDir, contentRoot, assets, previous, changed);
		previous = assets;
		// Avoid including the absolute source location in a managed site's bundle.
		if (path.isAbsolute(contentDir)) manifest.contentDir = '.';
		modules = new Map([
			['virtual:mark-static/config', 'export default ' + publicConfig + ';'],
			[contentId, manifestModule(manifest)],
			[pagesId, `export default new Map(${JSON.stringify([...html])});`]
		]);
	}

	return {
		name: 'mark-static-content',
		async config() {
			await refresh();
		},
		resolveId(id) {
			if (modules.has(id)) return '\0' + id;
		},
		load(id) {
			if (id.startsWith('\0')) return modules.get(id.slice(1));
		},
		configureServer(server) {
			let timeout;
			const pending = new Set();
			let queue = Promise.resolve();
			async function update(changed) {
				try {
					await refresh(changed);
					for (const { moduleGraph } of Object.values(server.environments)) {
						for (const id of modules.keys()) {
							const mod = moduleGraph.getModuleById('\0' + id);
							if (mod) moduleGraph.invalidateModule(mod);
						}
					}
					server.ws.send({ type: 'full-reload' });
				} catch (error) {
					previous = null;
					server.config.logger.error(error.message);
					server.ws.send({ type: 'error', err: { message: error.message, stack: error.stack } });
				}
			}

			const staticRoot = path.join(rootDir, 'static');
			server.watcher.add([contentRoot, staticRoot]);
			server.watcher.on('all', (event, file) => {
				if (!inside(contentRoot, file) && !inside(staticRoot, file)) return;
				if (inside(path.join(rootDir, '.svelte-kit'), file)) return;
				if (options.excludeDir && inside(options.excludeDir, file)) return;
				pending.add(file);
				clearTimeout(timeout);
				timeout = setTimeout(() => {
					const changed = [...pending];
					pending.clear();
					queue = queue.then(() => update(changed));
				}, 75);
			});
			server.httpServer?.once('close', () => clearTimeout(timeout));
		}
	};
}
