import { theme } from '#lib/site-config.js';
import { contentManifest, pagesBySlugPath } from 'virtual:mark-static/content';

const editions = new Map(contentManifest.editions.map((item) => [item.prefix, item]));

// A standalone scaffold also needs the configured colors before hydration.
const preset = ['default', 'forest', 'mono'].includes(theme.preset) ? theme.preset : 'default';
const background = ['none', 'aurora', 'grid'].includes(theme.background)
	? theme.background
	: 'none';

export function handle({ event, resolve }) {
	const page = pagesBySlugPath[event.params.slug ?? ''];
	const { locale, direction } = editions.get(page?.edition ?? '');
	return resolve(event, {
		transformPageChunk: ({ html }) =>
			html
				.replace(/<html lang="[^"]*">/, '<html lang="' + locale + '" dir="' + direction + '">')
				.replace(/<body\b[^>]*>/, (body) =>
					body
						.replace(/data-ms-theme="[^"]*"/, 'data-ms-theme="' + preset + '"')
						.replace(/data-ms-background="[^"]*"/, 'data-ms-background="' + background + '"')
				)
	});
}
