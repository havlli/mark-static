import { lstatSync } from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { absent, isPublicPath, markdownExtensions } from './content-paths.mjs';
import { legacyMember } from './heading-repairs.mjs';
import { historicalSuggestions } from './historical-references.mjs';
import { hostedApiSuggestions } from './hosted-api.mjs';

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
export function suggestExternalLinks(
	content,
	homepage,
	hosted,
	missing,
	repositoryLinks = {},
	fragments = [],
	context
) {
	const groups = new Map();
	const reserved = new Set(Object.keys(repositoryLinks).map((key) => key.split('/')[0]));
	for (const link of missing) {
		const prefix = link.file.split('/')[0];
		if (!pageLink(link)) reserved.add(prefix);
		if (reserved.has(prefix)) continue;
		if (!groups.has(prefix)) groups.set(prefix, []);
		groups.get(prefix).push(link);
	}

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
	suggestions.push(...legacySuggestions(suggestions, missing, fragments));
	if (context) {
		const absentLinks = missing.filter(({ asset }) => absent(content, asset));
		const candidates = [
			...historicalSuggestions(pages, absentLinks, fragments, homepage, context),
			...hostedApiSuggestions(content, pages, absentLinks, homepage, context)
		];
		for (const item of candidates) {
			if (
				!suggestions.some(
					({ pattern }) =>
						pattern === item.pattern ||
						(pattern.endsWith('/*') && item.pattern.startsWith(pattern.slice(0, -1)))
				)
			)
				suggestions.push(item);
		}
	}
	return suggestions.sort(
		(a, b) => b.occurrences - a.occurrences || a.pattern.localeCompare(b.pattern)
	);
}

// Some API indexes used #module_Class-member before splitting the reference
// into per-class pages. Keep the old fragment for the host's compatibility
// script. Require both a suggested mount and evidence of that class's URL
// convention in multiple distinct links. These still need explicit review.
function legacySuggestions(suggestions, missing, fragments) {
	const mounts = new Map(suggestions.map(({ pattern, url }) => [pattern, url]));
	const groups = new Map();
	for (const link of fragments) {
		const { file, hash, target, url } = link;
		if (!/^[\w-]+\.html$/.test(file) || !url.endsWith('#' + hash) || url.includes('?')) continue;
		const prefix = file.slice(0, -5);
		if (!markdownExtensions.some((ext) => target === prefix + ext) || !mounts.has(prefix + '/*'))
			continue;
		const pattern = file + '#' + hash;
		if (!groups.has(pattern)) groups.set(pattern, []);
		groups.get(pattern).push(link);
	}
	const results = [];
	for (const [pattern, links] of groups) {
		const { file, hash, source } = links[0];
		const symbol = legacyMember(
			hash,
			links.map(({ label }) => label)
		);
		if (!symbol) continue;
		const prefix = file.slice(0, -5);
		const page = symbol.module + '.html';
		const examples = new Set(
			missing
				.filter(
					(entry) =>
						entry.file === prefix + '/' + page &&
						entry.hash.startsWith(symbol.module + '_' + symbol.type + '-')
				)
				.map((entry) => entry.hash)
		);
		if (examples.size < 2) continue;
		results.push({
			pattern,
			url: mounts.get(prefix + '/*') + page + '#' + hash,
			occurrences: links.length,
			evidence: examples.size + ' matching legacy API references to ' + page,
			example: { source, file }
		});
	}
	return results;
}
