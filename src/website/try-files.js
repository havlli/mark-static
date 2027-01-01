import { unzipSync, zipSync, strToU8 } from 'fflate';
import { parse } from 'yaml';
import { manualFolders, docsDirectories } from '../lib/manual-folders.js';
import { visibilityReason, isDraftSource } from '../lib/visibility.js';
import { instructionFile } from '../lib/import-source.js';
import { checkCount, included, markdown, documentPath } from './try-input.js';

const MiB = 1024 * 1024;
const decoder = new globalThis.TextDecoder('utf-8', { fatal: true });

function frontmatter(source, path) {
	const text = decoder.decode(source).replaceAll('\r\n', '\n');
	if (text.includes('\0')) return;
	const start = text.trimStart();
	if (!start.startsWith('---')) return { text };
	const match = /^---([^\n]*)\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\n|$)/m.exec(start);
	if (!match) {
		if (/(?:^|[{,\n])\s*["']?(?:draft|hidden|published|private)["']?\s*:/i.test(text))
			return { reason: 'Unfinished visibility settings' };
		return { text };
	}
	if (!/^(?:ya?ml|json)?$/i.test(match[1].trim())) return;
	// YAML rejects duplicate keys, including in JSON metadata. Also enforce
	// JSON syntax for explicitly labelled headers, as the CLI does.
	const parsed = parse(match[2], { maxAliasCount: 0, logLevel: 'error' });
	const data = /^json$/i.test(match[1].trim()) ? JSON.parse(match[2]) : (parsed ?? {});
	const reason = visibilityReason(data, path);
	if (reason) return { reason };
	const title = typeof data.title === 'string' ? data.title.trim() : '';
	return { title, text: start.slice(match[0].length) };
}

// Never expand an include in the browser or turn its entire source into
// a public article. Recognize literal mdBook, Hugo, PyMdown and MyST paths.
function referencedExcerpts(docs, folder) {
	const paths = new Set();
	const directive =
		/^(?:\{\{[#%<]\s*(?:include|rustdoc_include|playground)|;*-+8<-+|[\x60:~]{3,}\{(?:literal)?include\}|\{\*)\s+/;
	for (const { path, text } of docs) {
		let block = false;
		for (const line of text.split('\n')) {
			const token = line.trim();
			if (/^-+8<-+$/.test(token)) {
				block = !block;
				continue;
			}
			if (!block && !directive.test(token)) continue;
			const file = token
				.replace(directive, '')
				.replace(/^;\s*/, '')
				.match(/^["']?([^"']+?\.markdown)(?:[:#"'}\s]|$)/i)?.[1];
			if (!file) continue;
			for (const base of [folder, path.slice(0, path.lastIndexOf('/') + 1)]) {
				const parts = [];
				for (const segment of (base + file).split('/')) {
					if (segment === '..') parts.pop();
					else if (segment && segment !== '.') parts.push(segment);
				}
				paths.add(parts.join('/').toLowerCase());
			}
		}
	}
	return paths;
}

function extract(bytes, filter) {
	try {
		return unzipSync(bytes, { filter });
	} catch (error) {
		if (error.code === undefined && !(error instanceof RangeError)) throw error;
		throw new Error(
			'Could not read this ZIP. Try an unencrypted ZIP or select the folder instead.',
			{ cause: error }
		);
	}
}

// Inspect only names and sizes until a scope has been chosen. For ZIPs the
// first filter always declines extraction, even for an oversized entry.
export async function inspectFiles(files) {
	checkCount(files.length);
	const entries = new Map();
	const keys = new Set();
	function add(name, size, file) {
		const path = name.normalize();
		if (!included(path) && !documentPath(path)) return;
		const key = path.toLowerCase();
		if (keys.has(key))
			throw new Error('Two files have the same path. Choose one folder at a time.');
		keys.add(key);
		entries.set(path, { name, size, file });
	}
	const zip = files.find(({ path }) => /^[^/]+\.zip$/i.test(path));
	let bytes;
	if (zip) {
		if (files.length > 1) throw new Error('Open one ZIP at a time, separately from other files.');
		if (zip.file.size > 32 * MiB) throw new Error('Choose a ZIP no larger than 32 MB.');
		bytes = new Uint8Array(await zip.file.arrayBuffer());
		let count = 0;
		extract(bytes, ({ name, originalSize, size, attrs, compression }) => {
			checkCount(++count);
			if (attrs >>> 28 !== 10) add(name, compression === 0 ? size : originalSize);
			return false;
		});
	} else {
		for (const { path, file } of files) add(path, file.size, file);
	}
	const names = [...entries.keys()];
	const top = names[0]?.split('/')[0] + '/';
	const prefix =
		names.length && !isDraftSource(top) && names.every((path) => path.startsWith(top)) ? top : '';
	const items = new Map([...entries].map(([name, value]) => [name.slice(prefix.length), value]));
	const paths = [...items.keys()].filter(
		(path) => included(path) && markdown.test(path) && !instructionFile.test(path)
	);
	const folders = new Set();
	for (const path of paths) {
		for (const match of path.matchAll(/\//g)) folders.add(path.slice(0, match.index + 1));
	}
	const choices = manualFolders([
		...paths,
		...[...items.keys()].filter((path) => /(?:^|\/)book\.toml$/i.test(path))
	]);
	const label = zip?.path || prefix || (names.length === 1 ? names[0] : 'Selected files');
	return { items, paths, folders: [...folders].sort(), choices, label, bytes, prefix };
}

export function initialScope({ choices, paths, folders, prefix = '' }) {
	const readme = paths.find((path) => /^readme\.(md|markdown)$/i.test(path));
	// Dropping the manual itself is already a choice. A chapter named
	// "guide" or a table of contents must not replace the rest of the manual.
	if (
		paths.length <= 200 &&
		(docsDirectories.includes(prefix.slice(0, -1).toLowerCase()) ||
			(!readme &&
				choices.length === 1 &&
				choices[0].path === 'guide' &&
				paths.some((path) => !path.includes('/') && !/^readme\./i.test(path))))
	)
		return { folder: '' };
	if (choices.length === 1) return { folder: choices[0].path + '/' };
	if (choices.length > 1) return { choices };
	// A changelog or a second README must never opt the rest of a checkout
	// into a one-page preview. Known manuals above keep their normal scope.
	if (readme && paths.length > 1 && paths.length <= 200) {
		return { folder: '', excluded: paths.filter((path) => path !== readme) };
	}
	if (paths.length > 200 && folders.length) {
		const counts = new Map();
		for (const path of paths) {
			const root = path.split('/')[0];
			if (!path.includes('/')) continue;
			counts.set(root, (counts.get(root) ?? 0) + 1);
		}
		return { choices: [...counts].map(([path, pages]) => ({ path, pages, samples: [] })) };
	}
	return { folder: '' };
}

export async function readFiles(files, folder = '', reuse, progress) {
	const index = Array.isArray(files) ? await inspectFiles(files) : files;
	const { items, bytes, label } = index;
	const selected = new Set();
	const omitted = [];
	let total = 0,
		pages = 0,
		textSize = 0;
	for (const [path, entry] of items) {
		if (!path.startsWith(folder)) continue;
		if (!included(path) || instructionFile.test(path)) {
			if (!/book\.toml$/i.test(path))
				omitted.push({
					path,
					reason: isDraftSource(path)
						? 'draft'
						: instructionFile.test(path)
							? 'Tool instructions'
							: 'Unsupported format'
				});
			continue;
		}
		const size = index.edits?.get(path)?.length ?? entry.size;
		if (!Number.isSafeInteger(size) || size < 0 || (total += size) > 32 * MiB)
			throw new Error('Choose up to 32 MB of Markdown and images after extraction.');
		if (markdown.test(path)) {
			if (++pages > 200 || (textSize += size) > 4 * MiB || size > MiB / 2)
				throw new Error(
					'Choose up to 200 Markdown files, 512 KB each and 4 MB in total. For a larger manual, use npx mark-static dev in your project.'
				);
		} else if (size > 8 * MiB) throw new Error('Choose images no larger than 8 MB each.');
		selected.add(entry.name);
	}
	const extracted =
		bytes && extract(bytes, ({ name, attrs }) => attrs >>> 28 !== 10 && selected.has(name));
	const documents = [],
		docs = [],
		images = new Map(),
		sources = new Map(),
		folders = new Set();
	for (const [path, entry] of items) {
		if (!selected.has(entry.name)) continue;
		const file =
			index.edits?.get(path) ??
			reuse?.sources.get(path) ??
			reuse?.images.get(path) ??
			(extracted ? extracted[entry.name] : entry.file);
		if (markdown.test(path)) documents.push({ path, file });
		else images.set(path, file);
	}
	// Bound simultaneous remote reads and preserve inventory order, after
	// checking the whole selection against the size and file limits.
	for (let start = 0; start < documents.length; start += 6) {
		const batch = documents.slice(start, start + 6);
		const bytes = await Promise.all(batch.map(({ file }) => fileBytes(file)));
		if (documents.length > 6) progress?.({ done: start + batch.length, total: documents.length });
		for (const [i, { path }] of batch.entries()) {
			const data = bytes[i];
			let page;
			try {
				page = frontmatter(data, path);
			} catch {
				// A parse failure never opts a document into the public site.
			}
			if (!page?.text?.trim()) {
				omitted.push({
					path,
					reason: page?.reason || (page ? 'Empty file' : 'Unreadable text or metadata')
				});
				continue;
			}
			sources.set(path, data);
			docs.push({ path, ...page });
			for (const match of path.matchAll(/\//g)) folders.add(path.slice(0, match.index + 1));
		}
	}
	if (docs.some((page) => /\.markdown$/i.test(page.path))) {
		const snippets = referencedExcerpts(docs, folder);
		for (let i = docs.length - 1; i >= 0; i--) {
			const { path } = docs[i];
			if (!snippets.has(path.toLowerCase())) continue;
			docs.splice(i, 1);
			sources.delete(path);
			omitted.push({ path, reason: 'Included excerpt · review with the CLI' });
		}
	}
	if (!docs.length && omitted.some((entry) => /\.mdx$/i.test(entry.path))) {
		const count = omitted.filter((entry) => /\.mdx$/i.test(entry.path)).length;
		throw new Error(
			`Found ${count} MDX ${count === 1 ? 'file' : 'files'} and no readable public Markdown. The browser skips MDX. Review a static conversion with the CLI. Interactive components need manual review.`
		);
	}
	if (!docs.length)
		throw new Error(
			'No readable public Markdown found. Choose a non-empty .md or .markdown file without draft, hidden or private flags.'
		);
	return {
		label,
		prefix: index.prefix,
		docs,
		images,
		sources,
		omitted,
		skipped: omitted.length,
		folders: [...folders].sort()
	};
}

export async function fileBytes(file) {
	return file instanceof Uint8Array ? file : new Uint8Array(await file.arrayBuffer());
}

export function siteZip(html) {
	return zipSync({ 'index.html': strToU8(html) }, { level: 6 });
}

export function projectPath(path) {
	const name = 'project/' + path;
	if (!included(name))
		throw new Error('Shorten long or deeply nested paths before saving the project.');
	return name;
}

// A project is a snapshot of the reviewed sources. Never serialize the
// unfiltered checkout, excluded pages or a provider credential.
export async function snapshotFiles(collection, { folder, included, references }) {
	const files = [];
	for (const source of [...included, ...references]) {
		const bytes =
			collection.sources.get(source) ?? (await fileBytes(collection.images.get(source)));
		files.push({
			path: projectPath(source.slice(folder.length)),
			file: new globalThis.Blob([bytes])
		});
	}
	return files;
}
