import fs from 'node:fs/promises';
import path from 'node:path';
import { findOne, innerText } from 'domutils';
import { instructionFile, safePath } from '../src/lib/import-source.js';
import { isDraftSource } from '../src/lib/visibility.js';
import { importSource, readImportFile, separateOutput } from './import-files.mjs';

const htmlFile = /\.html?$/i;
const indexFile = /^index\.html?$/i;
const publicFile = (file) =>
	safePath(file) &&
	!isDraftSource(file.replace(htmlFile, '.md')) &&
	!instructionFile.test(file.replace(htmlFile, '.md'));

// Only HTML selected by the user is a page. An href never expands the
// inventory, and a single file cannot bring in neighboring HTML documents.
export async function htmlFiles(input, output, maxPages, report, skip) {
	const { root: selected, stat } = await importSource(input);
	const name = path.basename(selected);
	const single = stat.isFile();
	const root = single ? path.dirname(selected) : selected;
	const folder = path.basename(root);
	if (
		!publicFile(name) ||
		(single && !htmlFile.test(name)) ||
		folder.startsWith('.') ||
		isDraftSource(folder + '/')
	)
		throw new Error('Choose a public HTML file or export folder.');
	const files = [];
	let entries = 0;
	async function visit(folder) {
		const dir = await fs.opendir(path.join(root, folder));
		for await (const entry of dir) {
			if (++entries > 10000)
				throw new Error('Over 10,000 export entries. Select a smaller folder.');
			const file = folder + entry.name;
			if (!publicFile(file) || entry.isSymbolicLink() || isDraftSource(file + '/')) {
				if (entry.isDirectory() || htmlFile.test(file) || entry.isSymbolicLink())
					skip(undefined, 'Hidden, unsafe or linked path');
				continue;
			}
			// Confluence stores uploads, including HTML files, below numeric
			// attachment directories. Only referenced images belong in the site.
			if (entry.isDirectory() && /^attachments\/\d+$/i.test(file)) continue;
			if (entry.isDirectory()) await visit(file + '/');
			else if (htmlFile.test(file)) {
				if (entry.isFile()) files.push(file);
				else skip(undefined, 'Non-regular HTML file');
			}
		}
	}
	if (single) files.push(name);
	else {
		await separateOutput(root, output);
		await visit('');
		// Prefer a top-level index, then the shallowest page. Keep duplicate
		// slug numbering independent of filesystem directory ordering.
		files.sort(
			(a, b) =>
				Number(indexFile.test(b)) - Number(indexFile.test(a)) ||
				a.split('/').length - b.split('/').length ||
				(a < b ? -1 : a > b ? 1 : 0)
		);
	}
	report.scope = report.source = name;
	report.maxPages = maxPages;
	report.discoveredPageUrls = files.length;
	for (const file of files.slice(maxPages)) skip(file, 'Page limit');
	let remaining = 32 * 1024 * 1024;
	return {
		files: files.slice(0, maxPages),
		inventory: files,
		single,
		async read(file, limit) {
			const bytes = await readImportFile(root, file, Math.min(remaining, limit));
			remaining -= bytes.length;
			return bytes;
		}
	};
}

// Work entirely in the relative export namespace. Decode one segment at a
// time so an encoded slash or dot segment cannot change the path boundary.
export function localReference(value, source) {
	if (!value || value.length > 2048 || /[\\?\p{Cc}]|^\/\/|^[a-z][\w+.-]*:/iu.test(value)) return;
	const [raw, fragment] = value.split(/#(.*)/s);
	try {
		const id = decodeURIComponent(fragment ?? '');
		if (id && !/^[\p{L}\p{M}\p{N}_.:-]+$/u.test(id)) return;
		let file = source;
		if (raw) {
			const parts = raw.split('/');
			if (
				parts.some(
					(part) => part && part !== '.' && part !== '..' && !safePath(decodeURIComponent(part))
				)
			)
				return;
			if (/%2f/i.test(raw)) return;
			const parent = raw.startsWith('/') ? '' : path.posix.dirname(source);
			file = path.posix.join(parent, decodeURIComponent(raw).replace(/^\//, ''));
			if (file === '.' || file === './') file = '';
			else if (!publicFile(file.replace(/\/$/, ''))) return;
		}
		return { url: { href: file }, hash: id ? '#' + encodeURIComponent(id) : '', local: true };
	} catch {
		// Malformed percent encoding is not a literal filesystem name.
	}
}

export function localLinks(pages, inventory) {
	const links = new Map(pages.map((page) => [page.url.href, page]));
	const aliases = new Map();
	function alias(key, page) {
		aliases.set(key, aliases.has(key) ? null : page);
	}
	// A failed or excluded page can still make an extensionless link ambiguous.
	for (const file of inventory) {
		const page = links.get(file);
		alias(file.replace(htmlFile, ''), page);
		if (indexFile.test(path.posix.basename(file))) {
			const dir = file.slice(0, file.lastIndexOf('/') + 1);
			alias(dir, page);
			if (dir) alias(dir.slice(0, -1), page);
		}
	}
	return ({ href }) => links.get(href) ?? aliases.get(href);
}

const hasClass = (node, name) => node.attribs.class?.split(/\s+/).includes(name);

// These structures come from the offline HTML exports. Keep Notion page
// headers and callouts, and separate Confluence's title and wiki content
// from its breadcrumbs, author metadata and attachment inventory.
export function exportArticle(document) {
	const { body } = document;
	const notion = findOne(
		(node) => node.name === 'article' && hasClass(node, 'page'),
		body.children
	);
	if (notion && findOne((node) => hasClass(node, 'page-body'), notion.children)) {
		return { ...document, main: notion, format: 'notion' };
	}
	const confluence = findOne(
		(node) => node.attribs.id === 'main-content' && hasClass(node, 'wiki-content'),
		body.children
	);
	if (confluence) {
		const titleNode = findOne(
			(node) => node.attribs.id === 'title-heading' || node.attribs.id === 'title-text',
			body.children
		);
		const title = innerText(titleNode ?? []).trim() || document.title;
		return { ...document, main: confluence, title, format: 'confluence' };
	}
	return document;
}

export function exportPageName(file, format) {
	if (format === 'notion') return file.replace(/ [\da-f]{32}(?=\/|\.html?$)/gi, '');
	if (format === 'confluence') return file.replace(/_\d+(?=\.html?$)/i, '');
	return file;
}
