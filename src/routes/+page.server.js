import { homepage } from '#lib/site-config.js';
import { pagesByRoute, firstPageRoute } from 'virtual:mark-static/content';
import html from 'virtual:mark-static/pages';

export function load() {
	const page = pagesByRoute['/'] ?? (homepage.useFirstPage && pagesByRoute[firstPageRoute]);
	return page ? { page, content: html.get(page.route) } : {};
}
