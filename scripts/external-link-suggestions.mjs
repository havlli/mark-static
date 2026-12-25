import { lstatSync } from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { isPublicPath } from './compile-docs.mjs';

// Use only the origin and public path of an actual HTTPS hyperlink. Never
// copy credentials, signed queries or fragments into suggested settings.
function hostedPage(href) {
	const match = /^https:\/\/[\w.-]+\/([\w./~-]+)(?:#.*)?$/i.exec(href);
	if (!match || !isPublicPath(match[1].replace(/\/$/, ''))) return;
	const url = URL.parse(href);
	if (url?.hostname.includes('.')) return url;
}

function pageLink({ file, asset, url }) {
	const raw = url.split(/[?#]/, 1)[0];
	// Allow ../ from a nested page only when the compiler resolved it
	// inside the content root. Don't infer mounts from encoded path segments.
	const relative = raw.replace(/^(?:\/|(?:\.\.?\/)+)/, '').replace(/\/$/, '');
	return (
		file === asset &&
		isPublicPath(file) &&
		/^[\w./~-]+$/.test(raw) &&
		isPublicPath(relative) &&
		['', '.html', '.htm'].includes(path.posix.extname(file).toLowerCase())
	);
}

// Only mount a wholly missing directory. A wildcard would also affect other
// unresolved links under it, including any that already have repository rules.
export function suggestExternalLinks(content, homepage, hosted, missing, repositoryLinks = {}) {
	const groups = new Map();
	const reserved = new Set(Object.keys(repositoryLinks).map((key) => key.split('/')[0]));
	for (const link of missing) {
		const prefix = link.file.split('/')[0];
		if (!pageLink(link)) reserved.add(prefix);
		if (reserved.has(prefix)) continue;
		if (!groups.has(prefix)) groups.set(prefix, []);
		groups.get(prefix).push(link);
	}

	if (!groups.size) return [];
	const pages = [...hosted].map(hostedPage).filter(Boolean);
	const suggestions = [];
	for (const [prefix, links] of groups) {
		const files = new Set(links.map(({ file }) => file));
		files.delete(prefix);
		if (!files.size || reserved.has(prefix)) continue;
		if (lstatSync(path.join(content, prefix), { throwIfNoEntry: false })) continue;

		// Match the entire missing path, including its directory. A shared
		// basename such as index.html is too weak to identify a companion site.
		const matches = new Set();
		const bases = new Set();
		const destinations = new Set();
		for (const { origin, pathname } of pages) {
			const start = pathname.lastIndexOf('/' + prefix + '/');
			if (start === -1) continue;
			const file = pathname.slice(start + 1).replace(/\/$/, '');
			if (!files.has(file)) continue;
			matches.add(file);
			destinations.add(origin + pathname);
			bases.add(origin + pathname.slice(0, start) + '/' + prefix + '/');
		}
		if (bases.size > 1) continue;
		const example = links[0];
		const suggest = (pattern, url, evidence) =>
			suggestions.push({
				pattern,
				url,
				occurrences: links.length,
				evidence,
				example: { source: example.source, file: example.file }
			});
		const [base] = bases;
		if (matches.size >= 2) {
			suggest(prefix + '/*', base, matches.size + ' matching HTTPS paths in published pages');
		} else if (files.size >= 2 && homepage && links.every((link) => link.absolute)) {
			const url = homepage + '/' + prefix + '/';
			if (!base || base === url)
				suggest(prefix + '/*', url, 'Site-relative links and package.json homepage');
		} else if (
			destinations.size === 1 &&
			links.every(({ file, url }) => matches.has(file) && !/[?#]/.test(url))
		) {
			const [url] = destinations;
			suggest(example.file, url, 'Matching HTTPS path in a published page');
		}
	}
	return suggestions.sort(
		(a, b) => b.occurrences - a.occurrences || a.pattern.localeCompare(b.pattern)
	);
}
