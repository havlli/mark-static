import {
	documentExtension,
	documentExtensions,
	absent,
	isPublicPath,
	publicEntry
} from './content-paths.mjs';
import { isRedirectPath } from './redirects.mjs';

function validPrefix(value) {
	return (
		typeof value === 'string' &&
		value.endsWith('/') &&
		isRedirectPath(value.slice(0, -1)) &&
		isPublicPath(value.slice(1, -1))
	);
}

export function urlPrefixes(entries = {}) {
	if (!entries || typeof entries !== 'object' || Array.isArray(entries))
		throw new Error('urlPrefixes must map site URL prefixes to local documentation paths.');
	const prefixes = new Map();
	for (const [from, to] of Object.entries(entries)) {
		if (!validPrefix(from) || (to !== '/' && !validPrefix(to)) || from === to)
			throw new Error('Invalid urlPrefixes entry: ' + from + '. Use paths such as /en/docs/ → /.');
		prefixes.set(from, to);
	}
	return prefixes;
}

// Inspect the original spelling before any path normalization. An encoded
// separator, a private path or a symlink must never select another document.
export function prefixPath(context, raw, pathname, file, asset) {
	if (
		!raw.startsWith('/') ||
		/%(?:2f|5c)/i.test(raw) ||
		/[%?#\p{Cc}\p{Bidi_Control}]/u.test(pathname) ||
		!isPublicPath(pathname.slice(1).replace(/\/$/, ''))
	)
		return;
	for (const name of new Set([file, asset])) {
		if (!absent(context.contentRoot, name)) return;
		// A clean URL can also name an unpublished source or symlink.
		// Keep it unresolved even when a different live page fits the prefix.
		if (!documentExtension.test(name)) {
			const stem = name.replace(/\.html$/i, '');
			if (documentExtensions.some((ext) => !absent(context.contentRoot, stem + ext))) return;
		}
	}
	return '/' + file;
}

// A prefix changes only the leading directories. Resolve the entire suffix
// directly in the published index, never through a second rule or a basename.
function prefixPage(context, name) {
	const { sources, stems, routes, foldedPaths, contentRoot } = context;
	if (documentExtension.test(name)) {
		const page = sources.get(name);
		return page?.draft ? undefined : page;
	}
	const stem = name.replace(/\.html$/i, '');
	if (foldedPaths.get(stem.toLowerCase()) === null) return;
	const source = stems.get(stem) ?? sources.get(stem);
	const route = routes.get('/content/' + stem);
	if (source && route && source !== route) return;
	const parent = stem.replace(/(?:^|\/)index$/i, '');
	const page = source ?? route ?? (parent !== stem && sources.get(parent));
	if (!page || page.draft) return;
	if (name && !absent(contentRoot, name) && !publicEntry(contentRoot, name)?.isDirectory()) return;
	return page;
}

export function mappedPage(context, path) {
	for (let i = path.length; i > 0; i = path.lastIndexOf('/', i - 1)) {
		const to = context.urlPrefixes.get(path.slice(0, i) + '/');
		if (to) return destination(context, to, path.slice(i + 1));
	}
}

function destination(context, to, suffix) {
	return prefixPage(context, (to.slice(1) + suffix).replace(/\/$/, ''));
}

// Index complete suffixes once, including source filenames, clean paths,
// directory landings and published slugs. The index only proposes folders.
// The same resolver as a saved rule must still confirm each destination.
function foldersBySuffix({ sources, stems, routes }) {
	const folders = new Map();
	function add(name, page) {
		if (!page || page.draft) return;
		for (let i = name.indexOf('/'); i !== -1; i = name.indexOf('/', i + 1)) {
			const to = '/' + name.slice(0, i + 1);
			if (!validPrefix(to)) continue;
			const suffix = name.slice(i + 1);
			if (!folders.has(suffix)) folders.set(suffix, new Set());
			folders.get(suffix).add(to);
		}
	}
	for (const [name, page] of sources) add(name, page);
	for (const [name, page] of stems) add(name, page);
	for (const [route, page] of routes)
		if (route.startsWith('/content/')) add(route.slice('/content/'.length), page);
	return folders;
}

// Group missing paths before looking up candidates. A single path cannot
// establish a rule, however often it is linked or how many anchors it has.
export function matchPrefixes(context, links, match) {
	const groups = new Map();
	for (const [path, references] of links) {
		for (let i = path.indexOf('/', 1); i !== -1; i = path.indexOf('/', i + 1)) {
			const from = path.slice(0, i + 1);
			if (!validPrefix(from)) continue;
			if (!groups.has(from)) groups.set(from, new Map());
			groups.get(from).set(path.slice(i + 1), references);
		}
	}
	let folders;
	for (const [from, suffixes] of groups) {
		if (suffixes.size < 2) continue;
		folders ??= foldersBySuffix(context);
		const last = from.lastIndexOf('/', from.length - 2);
		const destinations = new Map();
		const conflicts = new Set();
		for (const [suffix, references] of suffixes) {
			const stem = suffix.replace(/\.html$/i, '');
			const candidates = new Set(['/', ...(folders.get(stem) ?? [])]);
			if (/\/index$/i.test(stem))
				for (const to of folders.get(stem.slice(0, -6)) ?? []) candidates.add(to);
			// A source tree with this path is evidence even if it lacks the
			// requested anchor or only one of its pages is linked. A global
			// substitution must never send that link into another copy.
			const owners = [...candidates].filter(
				(to) => to !== '/' && references.some(({ source }) => source.startsWith(to.slice(1)))
			);
			for (const to of candidates) {
				if (to !== '/' && owners.some((owner) => owner !== to)) conflicts.add(to);
				// Keep shared directories in the suffix. /docs/api/ → /latest/api/
				// is already covered by /docs/ → /latest/.
				if (from === to || (last > 0 && to.endsWith(from.slice(last)))) continue;
				if (!destinations.has(to)) destinations.set(to, []);
				destinations.get(to).push(suffix);
			}
		}
		for (const [to, paths] of destinations) {
			if (paths.length < 2 || conflicts.has(to)) continue;
			const landing = links.get(from.slice(0, -1));
			if (landing) paths.push('');
			for (const suffix of paths) {
				const page = destination(context, to, suffix);
				if (page) match(suffix ? suffixes.get(suffix) : landing, from, to, page);
			}
		}
	}
}
