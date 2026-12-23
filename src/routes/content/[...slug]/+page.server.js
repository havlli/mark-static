import { error } from '@sveltejs/kit';
import { asset, resolve } from '$app/paths';
import { pages, pagesBySlugPath } from '#lib/generated/content.js';
import { renderMarkdownContent } from '#lib/markdown/render-content.js';

export async function load({ params, fetch }) {
	const page = pagesBySlugPath[params.slug];

	if (!page) {
		error(404, 'Not Found');
	}

	const response = await fetch(asset(page.contentFile.slice(1)));

	if (!response.ok) {
		error(404, 'Not Found');
	}

	const markdown = await response.text();
	const basePath = resolve('/').slice(0, -1);
	const content = await renderMarkdownContent(markdown, page, basePath);

	return {
		content,
		page
	};
}

export function entries() {
	return pages.map((page) => ({
		slug: page.slugPath
	}));
}
