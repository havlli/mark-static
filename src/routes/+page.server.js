import { homepage } from '#lib/site-config.js';
import { pagesByRoute, firstPageRoute } from 'virtual:mark-static/content';
import { articleData } from '#lib/server/article.js';

export function load() {
	const page = pagesByRoute['/'] ?? (homepage.useFirstPage && pagesByRoute[firstPageRoute]);
	return articleData(page);
}
