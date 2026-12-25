import { absent, isPublicPath, publicEntry } from './content-paths.mjs';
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
		if (!/\.mdx?$/i.test(name)) {
			const stem = name.replace(/\.html$/i, '');
			if (!absent(context.contentRoot, stem + '.md') || !absent(context.contentRoot, stem + '.mdx'))
				return;
		}
	}
	return '/' + file;
}

// A prefix changes only the leading directories. Resolve the entire suffix
// directly in the published index, never through a second rule or a basename.
function prefixPage(context, name) {
	const { sources, stems, routes, foldedPaths, contentRoot } = context;
	if (/\.mdx?$/i.test(name)) {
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
		if (to) return prefixPage(context, (to.slice(1) + path.slice(i + 1)).replace(/\/$/, ''));
	}
}

// For import, try removing complete leading segments. Only the documentation
// root is inferred. A different destination directory needs an explicit rule.
export function prefixCandidates(context, path) {
	const matches = [];
	for (let i = path.indexOf('/', 1); i !== -1; i = path.indexOf('/', i + 1)) {
		const page = prefixPage(context, path.slice(i + 1));
		if (!page) continue;
		const from = path.slice(0, i + 1);
		if (validPrefix(from)) matches.push({ from, page });
	}
	const home = context.sources.get('');
	if (home && !home.draft && validPrefix(path + '/'))
		matches.push({ from: path + '/', page: home });
	return matches;
}
