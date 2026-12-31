import path from 'node:path';
import { labelKey } from '../src/lib/markdown/myst.js';
import { orderChapters } from './summary.mjs';

// Only published documents in this edition can supply a role's title or URL.
// Resolve Sphinx document names relative to the source file, never to its slug.
export function mystIndex(candidates, root) {
	const labels = new Map();
	const documents = new Map();
	const stems = new Map();
	for (const { prepared, source, page } of candidates) {
		const { route, title } = page;
		const file = path.posix.relative(root, source);
		const stem = file.replace(/\.mdx?$/i, '');
		const document = { route, title, source, file, trees: prepared.mystTrees };
		documents.set(file, document);
		stems.set(stem, stems.has(stem) ? null : document);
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
		return documents.get(file) ?? stems.get(file);
	}
	return { labels, resolve };
}

// Sphinx uses hidden toctrees to define the sidebar even when no list
// appears in the article. Share chapter order with search and pagination.
export function mystNavigation(navigation, context, index) {
	const home = context.candidates.find(({ page }) => page.slugPath === page.edition && !page.draft);
	if (!home?.prepared.mystTrees.length) return;
	const visited = new Set([home.source]);
	function children(source, trees, depth) {
		const items = [];
		for (const { caption, entries } of trees) {
			const group = [];
			for (const entry of entries) {
				if (entry.external) continue;
				const doc = index.resolve(source, entry);
				if (!doc || visited.has(doc.source)) continue;
				visited.add(doc.source);
				group.push({
					file: doc.file,
					title: entry.caption,
					children: depth < 32 ? children(doc.source, doc.trees, depth + 1) : []
				});
			}
			if (caption && group.length) items.push({ title: caption, children: group });
			else items.push(...group);
		}
		return items;
	}
	return orderChapters(navigation, context, children(home.source, home.prepared.mystTrees, 0));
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
