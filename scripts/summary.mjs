import path from 'node:path';
import { Lexer } from 'marked';
import { headingTitle } from '../src/lib/markdown/metadata.js';
import { documentExtension, indexFilenames, isPublicPath } from './content-paths.mjs';

// mdBook prefix and suffix chapters can be consecutive lines in one paragraph.
// Ordinary prose containing a link, code examples and blockquotes aren't chapters.
function chapterLinks(block) {
	if (block?.type !== 'paragraph' && block?.type !== 'text') return [];
	const links = [];
	let newLine = true;
	for (const token of block.tokens) {
		if (token.type === 'br' || (token.type === 'text' && !token.text.trim())) {
			if (token.type === 'br' || token.text.includes('\n')) newLine = true;
		} else if (newLine && token.type === 'link') {
			links.push(token);
			newLine = false;
		} else return [];
	}
	return links;
}

function relativeFile(href) {
	const raw = href.split(/[?#]/, 1)[0];
	if (!raw || /%2f/i.test(raw) || /^[a-z][a-z\d+.-]*:/i.test(raw)) return;
	let file;
	try {
		file = decodeURIComponent(raw);
		if (file.startsWith('/') || file.split('/').includes('..')) return;
		file = path.posix.normalize(file);
	} catch {
		return;
	}
	if (isPublicPath(file)) return file;
}

function label(token) {
	return headingTitle(token.tokens.filter((item) => item.type !== 'html')).trim();
}

function summaryItems(summary) {
	function chapter(link) {
		const file = relativeFile(link.href);
		if (file && documentExtension.test(file)) return { file, title: label(link), children: [] };
	}
	function list(block, parent) {
		for (const item of block.items) {
			const [first] = item.tokens;
			const links = chapterLinks(first);
			const nested = item.tokens.filter((token) => token.type === 'list');
			let node;
			if (links.length === 1) node = chapter(links[0]);
			else if (
				nested.length &&
				['text', 'paragraph'].includes(first?.type) &&
				!first.tokens.some((t) => t.type === 'link')
			)
				node = { title: label(first), children: [] };
			if (node) parent.push(node);
			for (const child of nested) list(child, node?.children ?? parent);
		}
	}

	const chapters = [];
	let parent = chapters;
	let firstBlock = true;
	for (const block of Lexer.lex(summary.document.body)) {
		if (block.type === 'space' || block.type === 'def' || block.type === 'html') continue;
		if (block.type === 'heading' && !(firstBlock && block.depth === 1)) {
			const part = { title: label(block), children: [] };
			chapters.push(part);
			parent = part.children;
		} else if (block.type === 'hr') parent = chapters;
		else if (block.type === 'list') list(block, parent);
		else {
			for (const link of chapterLinks(block)) {
				const node = chapter(link);
				if (node) parent.push(node);
			}
		}
		firstBlock = false;
	}
	return chapters;
}

export function bookNavigation(navigation, context, summary) {
	return orderChapters(navigation, context, summaryItems(summary), { summary });
}

// Build a second view of the existing pages. Slugs, asset bases and translation
// keys have already been assigned from their real filesystem parents.
export function orderChapters(
	navigation,
	{ candidates, contentRoot, editionRoot, directories },
	items,
	{ summary, onMissing } = {}
) {
	const byRoute = new Map(candidates.map((item) => [item.page.route, item]));
	let filename;
	const byFile = new Map();
	const directory = path.relative(contentRoot, editionRoot).split(path.sep).join('/');
	for (const { page, source } of candidates) {
		if (!page.draft && page !== summary?.page) byFile.set(source, page);
	}
	const used = new Set();
	const duplicates = new Set();
	let groups = 0;
	function group(title) {
		const id = '#part-' + ++groups;
		return { id, title, slug: id, slugPath: id, route: null, children: [] };
	}
	function chapter(file, title) {
		const source = path.posix.join(directory, file);
		// Share the link checker's exact spelling and ambiguity rules. The
		// edition's own published pages remain the only eligible destinations.
		let page = byFile.get(source);
		if (!page) {
			filename ??= indexFilenames(contentRoot, directories);
			page = byFile.get(filename(source));
		}
		if (!page) {
			onMissing?.(file);
			return;
		}
		if (used.has(page.route)) {
			duplicates.add(file);
			return;
		}
		used.add(page.route);
		const { node } = byRoute.get(page.route);
		return { ...node, title: title || node.title, children: [] };
	}
	function resolve(entries, parent) {
		for (const { file, title, children } of entries) {
			const node = file ? chapter(file, title) : group(title);
			if (node) parent.push(node);
			// A missing parent must not swallow a published child.
			if (children) resolve(children, node?.children ?? parent);
		}
	}
	const chapters = [];
	resolve(items, chapters);
	if (!used.size) return;

	// Keep local order overrides within their new sibling group. A complete
	// summary takes precedence over filenames and imported sidebar positions.
	function order(items) {
		const visible = [];
		for (const node of items) {
			node.children = order(node.children);
			if (!node.route && !node.children.length) continue;
			const page = byRoute.get(node.route)?.page;
			node.order = page?.frontmatter.order ?? visible.length + 1;
			if (page) page.order = node.order;
			node.firstPageRoute = node.route ?? node.children[0].firstPageRoute;
			visible.push(node);
		}
		return visible.sort((a, b) => a.order - b.order);
	}
	const result = order(chapters);
	const summaryRoute = summary?.page.route;
	// Unlisted pages stay reachable, including descendants of a chapter that
	// moved. Keep a separate authored homepage ahead of the book.
	function remaining(items) {
		return items.flatMap((node) => {
			const children = remaining(node.children);
			if (used.has(node.route) || node.route === summaryRoute) return children;
			if (!node.route && !children.length) return [];
			return { ...node, children, firstPageRoute: node.route ?? children[0].firstPageRoute };
		});
	}
	const extra = remaining(navigation);
	const home = byRoute.get(extra[0]?.route)?.page;
	if (home && home.slugPath === home.edition) result.unshift(extra.shift());
	result.push(...extra);
	if (summary) result.push({ ...summary.node, children: [] });

	const sequence = [];
	function visit(items, ancestors) {
		for (const { title, slug, route, children } of items) {
			const breadcrumb = [...ancestors, { title, slug, route }];
			if (route) {
				const entry = byRoute.get(route);
				entry.page.breadcrumb = breadcrumb;
				if (used.has(route)) entry.ordered = true;
				sequence.push(entry);
			}
			visit(children, breadcrumb);
		}
	}
	visit(result, []);
	return { navigation: result, candidates: sequence, summaryRoute, duplicates };
}
