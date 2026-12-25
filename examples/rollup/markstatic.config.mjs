import { readFile } from 'node:fs/promises';
import path from 'node:path';

const dir = path.resolve(process.env.ROLLUP_DOCS ?? '../rollup/docs');
const file = path.join(dir, 'guide/en/slugs-and-pages-by-legacy-slugs.json');
const redirects = { '/guide/en': 'introduction/index.md' };
for (const [hash, [page, id]] of Object.entries(JSON.parse(await readFile(file, 'utf8')))) {
	redirects['/guide/en#' + hash] = page + '/index.md' + (id ? '#' + id : '');
}

export default {
	site: { name: 'Rollup', repositoryUrl: 'https://github.com/rollup/rollup' },
	content: { dir },
	imageRoot: 'public',
	redirects,
	plugins: ['./plugins/vitepress.mjs'],
	fallbackTitles: { 'CLAUDE.md': 'Contributor instructions' },
	fallbackImageAlts: {
		'migration/index.md': { '/rollup-5.svg': 'Rollup 5' },
		'rollup-5-announcement/index.md': { '/rollup-5.svg': 'Rollup 5' }
	}
};
