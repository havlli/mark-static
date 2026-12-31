import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { documentExtension, indexFilenames, isPublicPath } from './content-paths.mjs';

const names = ['mkdocs.yml', 'mkdocs.yaml', 'zensical.toml', 'sidebars.json'];
const maxDepth = 48;

function text(value) {
	if (typeof value === 'string') return value.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ').trim();
}

// Only compare against the already selected source directory. Never follow a
// docs_dir or a chapter reference into a new directory on disk.
function scope(relative, docsDir) {
	if (docsDir === undefined) docsDir = relative === '.' ? '.' : 'docs';
	if (typeof docsDir !== 'string' || docsDir.split('/').includes('..')) return;
	const dir = path.posix.normalize(docsDir).replace(/\/$/, '');
	if (dir !== '.' && !isPublicPath(dir)) return;
	if (relative === dir) return '';
	if (dir === '.') return relative + '/';
	if (relative.startsWith(dir + '/')) return relative.slice(dir.length + 1) + '/';
}

async function parseSettings(name, input, relative) {
	if (name === 'sidebars.json') {
		const prefix = scope(relative);
		if (prefix === undefined) return [];
		const data = JSON.parse(input);
		const menus = Array.isArray(data) ? [data] : Object.values(data);
		return menus.filter(Array.isArray).map((items) => ({ items, prefix, docusaurus: true }));
	}
	let nav, docsDir, features;
	if (name === 'zensical.toml') {
		const { parse } = await import('smol-toml');
		const { project } = parse(input, { maxDepth, unsafeKeyBehaviour: 'throw' });
		nav = project?.nav;
		docsDir = project?.docs_dir;
		features = project?.theme?.features;
	} else {
		// Read only menu settings. MkDocs commonly uses Python tags in
		// unrelated extension settings. Do not construct them or expand aliases.
		const { parseDocument } = await import('yaml');
		const doc = parseDocument(input, { resolveKnownTags: false, logLevel: 'silent' });
		if (doc.errors.length) throw doc.errors[0];
		docsDir = doc.get('docs_dir');
		const chapters = doc.get('nav', true);
		if (chapters) {
			if (doc.warnings.some(({ pos }) => pos[0] >= chapters.range[0] && pos[0] < chapters.range[1]))
				throw new Error('Unsupported navigation tag');
			nav = chapters.toJS(doc, { maxAliasCount: 0 });
			features = doc.getIn(['theme', 'features'], true)?.toJS(doc, { maxAliasCount: 0 });
		}
	}
	const prefix = scope(relative, docsDir);
	const indexes = Array.isArray(features) && features.includes('navigation.indexes');
	return Array.isArray(nav) && prefix !== undefined ? [{ items: nav, prefix, indexes }] : [];
}

// A numeric order prefix is not part of a Docusaurus ID. Keep dates and
// version numbers such as 2025-01-news and 3.2-release intact.
function unnumber(part) {
	if (/^\d+[-_.]\d/.test(part)) return part;
	return part.replace(/^\d+\s*[-_.]+\s*(?=[^-_.\s])/, '');
}

function docIds(candidates) {
	const ids = new Map();
	for (const { document, source, page } of candidates) {
		const parts = source.replace(documentExtension, '').split('/').map(unnumber);
		if (document.docId) parts[parts.length - 1] = document.docId;
		const id = parts.join('/');
		ids.set(id, page.draft || ids.has(id) ? null : source);
	}
	return ids;
}

// Normalize both formats to a portable tree. Keep labels as text and retain
// only matched Markdown paths. Never copy unrelated configuration into a site.
function chapters({ items, prefix, docusaurus, indexes }, lookup, warnings) {
	function visit(entries, depth) {
		if (depth > maxDepth) throw new Error('Navigation nesting is too deep');
		const result = [];
		function add(target, label, nested) {
			let title = text(label);
			let file;
			if (typeof target === 'string') {
				const ref = target
					.trim()
					.replace(/^(?:\.\/)+/, '')
					.split(/[?#]/, 1)[0];
				if (
					isPublicPath(ref) &&
					ref.startsWith(prefix) &&
					(docusaurus || documentExtension.test(ref))
				) {
					const key = ref.slice(prefix.length);
					file = lookup(key, docusaurus);
					if (!file) warnings.add('Missing or ambiguous chapter: ' + text(key));
				}
			}
			const children = Array.isArray(nested) ? visit(nested, depth + 1) : [];
			// Material and Zensical can use the first index as the section link.
			const first = children[0];
			if (
				indexes &&
				first?.file &&
				!first.children &&
				/(?:^|\/)index\.(?:mdx?|markdown)$/i.test(first.file)
			) {
				file = children.shift().file;
				title ||= first.title;
			}
			if (!file && !children.length) return;
			// Some MkDocs projects use an empty key to group a section without
			// a label. Do not invent a heading or drop the section's children.
			if (!file && !title) {
				result.push(...children);
				return;
			}
			const item = {};
			if (file) item.file = file;
			if (title) item.title = title;
			if (children.length) item.children = children;
			result.push(item);
		}
		for (const entry of entries) {
			if (typeof entry === 'string') add(entry);
			else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
				if (docusaurus && typeof entry.type === 'string') {
					if (entry.type === 'category')
						add(entry.link?.type === 'doc' ? entry.link.id : undefined, entry.label, entry.items);
					else if (entry.type === 'doc' || entry.type === 'ref') add(entry.id, entry.label);
				} else {
					for (const [label, value] of Object.entries(entry)) {
						if (Array.isArray(value)) add(undefined, label, value);
						else if (!docusaurus) add(value, label);
					}
				}
			}
		}
		return result;
	}
	return visit(items, 0);
}

export async function discoverNavigation(context, project, watch, warn) {
	const { candidates, contentRoot, directories, rootDir } = context;
	const source = project.source ?? contentRoot;
	const published = new Set(
		candidates.filter(({ page }) => !page.draft).map(({ source }) => source)
	);
	let filename, ids;
	function lookup(key, docusaurus) {
		if (docusaurus) {
			ids ??= docIds(candidates);
			return ids.get(key);
		}
		if (published.has(key)) return key;
		filename ??= indexFilenames(contentRoot, directories);
		const actual = filename(key);
		if (published.has(actual)) return actual;
	}

	// Nearest site wins. A matched checkout is authoritative even when the
	// Markdown folder was copied elsewhere. Watch absent files for live edits.
	// Without a known checkout, don't look above the working project or
	// beyond the immediate parent of an external Markdown folder.
	const boundary =
		project.projectRoot ?? (source.startsWith(rootDir + path.sep) ? rootDir : path.dirname(source));
	for (let root = source; root !== path.dirname(root); root = path.dirname(root)) {
		const relative = path.relative(root, source).split(path.sep).join('/') || '.';
		const matches = [];
		for (const name of names) {
			if (name === 'sidebars.json' && scope(relative) === undefined) continue;
			const file = path.join(root, name);
			try {
				const entry = lstatSync(file, { throwIfNoEntry: false });
				if (entry && !entry.isFile()) continue;
				watch?.(file, 'navigation');
				if (!entry) continue;
				if (entry.size > 1024 * 1024) {
					warn(name, 'Navigation file exceeds 1 MiB.');
					continue;
				}
				const input = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
				const menus = await parseSettings(name, input, relative);
				for (const menu of menus) {
					const warnings = new Set();
					const items = chapters(menu, lookup, warnings);
					if (items.length) matches.push({ source: name, items, warnings });
					else if (menus.length === 1 && warnings.size)
						warn(name, 'No navigation entries matched published chapters.');
				}
			} catch {
				// Parser errors can include arbitrary lines from a private file.
				warn(name, 'Cannot read navigation as static data.');
			}
		}
		if (matches.length > 1) {
			warn(
				matches.map((m) => m.source).join(', '),
				'Multiple navigation lists match. Using folder order.'
			);
			return;
		}
		if (matches.length) {
			const { source, items, warnings } = matches[0];
			for (const message of warnings) warn(source, message);
			return { source, items };
		}
		if (root === boundary) break;
		try {
			if (lstatSync(path.join(root, '.git'), { throwIfNoEntry: false })) break;
		} catch {
			break;
		}
	}
}

// An imported project stores a data snapshot, not a path back to a checkout.
export function savedNavigation(value) {
	function validate(items, depth) {
		if (depth > maxDepth || !Array.isArray(items)) throw new Error('Invalid navigation items.');
		for (const item of items) {
			if (
				!item ||
				(item.file === undefined && !item.children) ||
				(item.file !== undefined &&
					(!isPublicPath(item.file) || !documentExtension.test(item.file))) ||
				(item.title !== undefined && !text(item.title)) ||
				(!item.file && !item.title)
			)
				throw new Error('Expected a Markdown file or a named group in navigation.');
			if (item.children !== undefined) validate(item.children, depth + 1);
		}
	}
	validate(value?.items, 0);
	return { source: names.includes(value.source) ? value.source : 'navigation', items: value.items };
}
