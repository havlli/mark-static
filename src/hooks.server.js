import { contentManifest, pagesBySlugPath } from 'virtual:mark-static/content';

const editions = new Map(contentManifest.editions.map((item) => [item.prefix, item]));

export function handle({ event, resolve }) {
	const page = pagesBySlugPath[event.params.slug ?? ''];
	const { locale, direction } = editions.get(page?.edition ?? '');
	return resolve(event, {
		transformPageChunk: ({ html }) =>
			html.replace(/<html lang="[^"]*">/, '<html lang="' + locale + '" dir="' + direction + '">')
	});
}
