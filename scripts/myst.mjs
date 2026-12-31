import path from 'node:path';
import { labelKey } from '../src/lib/markdown/myst.js';

// Only published documents in this edition can supply a role's title or URL.
// Resolve Sphinx document names relative to the source file, never to its slug.
export function mystIndex(candidates, root) {
	const labels = new Map();
	const documents = new Map();
	for (const { prepared, source, page } of candidates) {
		const { route, title } = page;
		const file = path.posix.relative(root, source);
		const stem = file.replace(/\.mdx?$/i, '');
		const document = { route, title, source };
		documents.set(file, document);
		documents.set(stem, documents.has(stem) ? null : document);
		for (const { label, id, title } of prepared.mystTargets) {
			const key = labelKey(label);
			labels.set(key, !id || labels.has(key) ? null : { route, id, title });
		}
	}
	function resolve(source, { role, target }) {
		if (role === 'ref') return labels.get(labelKey(target));
		if (/^\/\/|[\\<>:?#\p{Cc}\p{Bidi_Control}]/u.test(target)) return;
		const base = path.posix.dirname(path.posix.relative(root, source));
		const file = path.posix.normalize(
			target.startsWith('/') ? target.slice(1) : path.posix.join(base, target)
		);
		return documents.get(file);
	}
	return { labels, resolve };
}

export function mystTitles(index, source, resources) {
	const titles = new Map();
	for (const { myst } of resources) {
		if (!myst || myst.caption) continue;
		const title = index.resolve(source, myst)?.title;
		if (title) titles.set(myst.role + ':' + myst.target, title);
	}
	return titles;
}
