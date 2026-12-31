import path from 'node:path';
import { labelKey } from '../src/lib/markdown/myst.js';
import { resolveFragment } from '../src/lib/markdown/render-content.js';
import { documentExtension, publicEntry } from './content-paths.mjs';
import { orderChapters } from './summary.mjs';

// Read the first pass, before captions are substituted. A heading can
// itself contain a reference to this heading, including across live edits.
function section(document, hash) {
	const { route, prepared } = document;
	const { mystTargets, mystHeadings = prepared.headings } = prepared;
	const id = resolveFragment(prepared, hash);
	if (!id) return;
	if (!document.captions) {
		document.captions = new Map(mystHeadings.map(({ id, title }) => [id, title]));
		for (const { id, alias, title } of mystTargets) {
			if (id && title) document.captions.set(id, title);
			if (alias && title) document.captions.set(alias, title);
		}
	}
	return { route, id, title: document.captions.get(id) };
}

// Only published documents in this edition can supply a role's title or URL.
// Resolve Sphinx document names relative to the source file, never to its slug.
export function mystIndex(candidates, root, contentRoot) {
	const labels = new Map();
	const documents = new Map();
	const stems = new Map();
	for (const { prepared, source, page } of candidates) {
		const { route, title } = page;
		const file = path.posix.relative(root, source);
		const stem = file.replace(documentExtension, '');
		const document = { route, title, source, file, trees: prepared.mystTrees, prepared };
		documents.set(file, document);
		stems.set(stem, stems.has(stem) ? null : document);
		for (const { label, id, title } of prepared.mystTargets) {
			const key = labelKey(label);
			labels.set(key, !id || labels.has(key) ? null : { route, id, title });
		}
	}
	function lookup(source, target) {
		if (/^\/\/|[\\<>:?#\p{Cc}\p{Bidi_Control}]/u.test(target)) return;
		const base = path.posix.dirname(path.posix.relative(root, source));
		const file = path.posix.normalize(
			target.startsWith('/') ? target.slice(1) : path.posix.join(base, target)
		);
		return documents.get(file) ?? stems.get(file);
	}
	function resolve(source, { role, target }) {
		if (role === 'ref') return labels.get(labelKey(target));
		if (role === 'doc') return lookup(source, target);
		// Split before decoding so encoded punctuation stays in the filename.
		const [, pathname, fragment] = /^([^?#]*)(?:\?[^#]*)?(?:#(.*))?$/s.exec(target);
		let file, hash;
		try {
			file = decodeURIComponent(pathname);
			hash = decodeURIComponent(fragment || '');
		} catch {
			return;
		}
		if (!file) {
			const current = documents.get(path.posix.relative(root, source));
			if (hash) return section(current, hash) ?? labels.get(labelKey(hash));
			return;
		}
		const document = lookup(source, file);
		if (document) return hash ? section(document, hash) : document;
		if (document === undefined && !hash && !/^[./]/.test(file)) {
			const label = labels.get(labelKey(file));
			// A download wins over a same-named label during URL resolution.
			// Don't show the unrelated heading as the download's caption.
			if (
				label &&
				role === 'link' &&
				publicEntry(contentRoot, path.posix.join(path.posix.dirname(source), file))?.isFile()
			)
				return;
			return label;
		}
	}
	return { labels, resolve, lookup };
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
	for (const resource of resources) {
		const myst = resource.implicit ? { role: 'link', target: resource.url } : resource.myst;
		if (!myst || myst.caption) continue;
		const title = index.resolve(source, myst)?.title;
		if (title) titles.set(myst.role + ':' + myst.target, title);
	}
	return titles;
}
