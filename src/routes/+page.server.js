import { contentManifest, pagesByRoute } from 'virtual:mark-static/content';
import { articleData } from '#lib/server/article.js';

const loaders = import.meta.glob('/src/website/home.server.js', { eager: true, import: 'load' });

export async function load() {
	const { firstPageRoute, useFirstPage } = contentManifest.editions[0];
	const page = pagesByRoute['/'] ?? (useFirstPage && pagesByRoute[firstPageRoute]);
	const data = articleData(page);
	const loadHome = loaders['/src/website/home.server.js'];
	if (!page && !contentManifest.editions[0].overview && loadHome) data.home = await loadHome();
	return data;
}
