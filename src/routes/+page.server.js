import { contentManifest, pagesByRoute } from 'virtual:mark-static/content';
import { articleData } from '#lib/server/article.js';

export function load() {
	const { firstPageRoute, useFirstPage } = contentManifest.editions[0];
	const page = pagesByRoute['/'] ?? (useFirstPage && pagesByRoute[firstPageRoute]);
	return articleData(page);
}
