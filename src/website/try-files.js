import { unzipSync, zipSync, strToU8 } from 'fflate';
import { parse } from 'yaml';
import { checkCount, included, markdown } from './try-input.js';

const MiB = 1024 * 1024;
const decoder = new globalThis.TextDecoder('utf-8', { fatal: true });

function frontmatter(source) {
	const text = decoder.decode(source).replaceAll('\r\n', '\n');
	if (text.includes('\0')) return;
	if (!text.startsWith('---')) return { text };
	const match = /^---([^\n]*)\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\n|$)/m.exec(text);
	if (!match) {
		// Incomplete visibility metadata must not expose an unfinished draft.
		if (/^---(?:ya?ml|json)?[ \t]*\n/i.test(text) && /^(?:draft|hidden|published):/m.test(text))
			return;
		return { text };
	}
	if (!/^(?:ya?ml|json)?$/i.test(match[1].trim())) return;
	const data = parse(match[2], { maxAliasCount: 0, logLevel: 'error' }) ?? {};
	if (typeof data !== 'object' || Array.isArray(data)) return;
	if (data.draft || data.hidden || String(data.published).toLowerCase() === 'false') return;
	const title = typeof data.title === 'string' ? data.title.trim() : '';
	return { title, text: text.slice(match[0].length) };
}

// Apply the same limits to selections and ZIP entries. fflate's filter runs
// before allocating its output buffer. Stored entries use the compressed size.
export async function readFiles(files) {
	checkCount(files.length);
	const entries = new Map();
	const keys = new Set();
	let count = 0;
	let total = 0;
	let pages = 0;
	let textSize = 0;
	function accept(path, size) {
		if (!included(path)) return false;
		const key = path.normalize().toLowerCase();
		if (keys.has(key))
			throw new Error('Two files have the same path. Choose one folder at a time.');
		keys.add(key);
		if (!Number.isSafeInteger(size) || size < 0 || (total += size) > 32 * MiB)
			throw new Error('Choose up to 32 MB of Markdown and images after extraction.');
		if (markdown.test(path)) {
			if (++pages > 200 || (textSize += size) > 4 * MiB || size > MiB / 2)
				throw new Error('Choose up to 200 Markdown files, 512 KB each and 4 MB in total.');
		} else if (size > 8 * MiB) throw new Error('Choose images no larger than 8 MB each.');
		return true;
	}

	let label;
	const zip = files.find(({ path }) => /^[^/]+\.zip$/i.test(path));
	if (zip) {
		if (files.length > 1) throw new Error('Open one ZIP at a time, separately from other files.');
		if (zip.file.size > 32 * MiB) throw new Error('Choose a ZIP no larger than 32 MB.');
		label = zip.path;
		const bytes = new Uint8Array(await zip.file.arrayBuffer());
		try {
			const extracted = unzipSync(bytes, {
				filter({ name, originalSize, size, attrs, compression }) {
					checkCount(++count);
					if (attrs >>> 28 === 10) return false; // Unix symlink
					return accept(name, compression === 0 ? size : originalSize);
				}
			});
			for (const [path, data] of Object.entries(extracted)) entries.set(path, data);
		} catch (error) {
			if (error.code === undefined && !(error instanceof RangeError)) throw error;
			throw new Error(
				'Could not read this ZIP. Try an unencrypted ZIP or select the folder instead.',
				{ cause: error }
			);
		}
	} else {
		for (const { path, file } of files) {
			if (accept(path, file.size)) entries.set(path, file);
		}
	}
	const paths = [...entries.keys()];
	const top = paths[0]?.split('/')[0] + '/';
	const prefix = paths.every((path) => path.startsWith(top)) ? top : '';
	label ??= prefix || (paths.length === 1 ? paths[0] : 'Selected files');
	const docs = [];
	const images = new Map();
	const folders = new Set();
	let skipped = 0;
	for (const [name, file] of entries) {
		const path = name.slice(prefix.length).normalize();
		if (!markdown.test(path)) {
			images.set(path, file);
			continue;
		}
		const bytes = await fileBytes(file);
		let page;
		try {
			page = frontmatter(bytes);
		} catch {
			// Don't publish a file whose visibility settings couldn't be parsed.
		}
		if (!page?.text.trim()) {
			skipped++;
			continue;
		}
		docs.push({ path, ...page });
		for (const match of path.matchAll(/\//g)) folders.add(path.slice(0, match.index + 1));
	}
	if (!docs.length)
		throw new Error(
			'No readable public Markdown found. Choose a non-empty .md or .markdown file without draft or hidden flags.'
		);
	return { label, docs, images, skipped, folders: [...folders].sort() };
}

// A project ZIP can contain a README and unrelated notes alongside its docs.
// Start in the manual when possible. The parent stays available in the picker.
export function initialFolder(folders) {
	for (const conventional of [
		'docs/',
		'documentation/',
		'website/docs/',
		'src/content/docs/',
		'src/docs/'
	]) {
		const choice = folders.find((path) => path.toLowerCase() === conventional);
		if (choice) return choice;
	}
	return '';
}

export async function fileBytes(file) {
	return file instanceof Uint8Array ? file : new Uint8Array(await file.arrayBuffer());
}

export function siteZip(html) {
	return zipSync({ 'index.html': strToU8(html) }, { level: 6 });
}
