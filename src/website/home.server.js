import { readFile } from 'node:fs/promises';
import path from 'node:path';
import hljs from 'highlight.js';
import { compileDocs, assertValid } from '../../scripts/compile-docs.mjs';
import { recoveryExample } from './recovery.server.js';

// Run the same compiler as the CLI at prerender time. Only this small, trusted
// example is sent to the browser. The public site's own search stays separate.
export async function load() {
	const rootDir = path.resolve('src/website/example');
	const { version } = JSON.parse(await readFile('package.json', 'utf8'));
	const { manifest, html, errors, warnings } = await compileDocs({
		rootDir,
		contentDir: 'docs',
		config: {},
		includeDrafts: false
	});
	assertValid([...errors, ...warnings]);
	const id = (page) => 'example-' + (page.slugPath || 'index');
	const files = await Promise.all(
		manifest.pages.map(async (item) => {
			const { route, sourcePath, title } = item;
			const markdown = await readFile(path.join(rootDir, 'docs', sourcePath), 'utf8');
			// Keep links inside the miniature guide and nest its headings below the hero.
			const article = html
				.get(route)
				.replace(/href="([^"]+)"/g, (_, href) => {
					const page = manifest.pages.find((entry) => entry.route === href);
					if (!page) throw new Error('Unknown example page ' + href);
					return 'href="#' + id(page) + '"';
				})
				.replace(/<(\/?)(h[12])\b/g, (_, slash, tag) => '<' + slash + (tag === 'h1' ? 'h2' : 'h3'));
			return {
				route,
				title,
				sourcePath,
				article,
				id: id(item),
				source: hljs.highlight(markdown.trimEnd(), { language: 'markdown' }).value
			};
		})
	);
	return {
		files,
		searchIndex: manifest.searchIndex,
		version,
		recovery: await recoveryExample(rootDir)
	};
}
