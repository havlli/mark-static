import { error } from '@sveltejs/kit';
import { pages, pagesBySlugPath } from 'virtual:mark-static/content';
import html from 'virtual:mark-static/pages';

export function load({ params }) {
	const page = pagesBySlugPath[params.slug];
	if (!page || !html.has(page.route)) error(404, 'Not Found');
	return { content: html.get(page.route), page };
}

export function entries() {
	return pages.filter((page) => page.route !== '/').map((page) => ({ slug: page.slugPath }));
}
