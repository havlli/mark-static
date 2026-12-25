import { error } from '@sveltejs/kit';
import { pages, pagesBySlugPath } from 'virtual:mark-static/content';
import { articleData } from '#lib/server/article.js';

export function load({ params }) {
	const page = pagesBySlugPath[params.slug];
	if (!page) error(404, 'Not Found');
	return articleData(page);
}

export function entries() {
	return pages.filter((page) => page.route !== '/').map((page) => ({ slug: page.slugPath }));
}
