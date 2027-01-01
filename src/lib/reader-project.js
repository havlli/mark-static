import { safePath } from './import-source.js';
import { instructionFile } from './visibility.js';

export const projectFile = 'mark-static-project.json';
export const maxMetadata = 512 * 1024;

const ignored = /^(?:node_modules|__MACOSX|_?drafts?|dist|build|coverage|vendor)$/i;
const supported = /\.(?:md|markdown|png|jpe?g|gif|webp|svg)$/i;
export const markdown = /\.(?:md|markdown)$/i;

export function included(path, directory = false) {
	return (
		path.length <= 512 &&
		(directory || supported.test(path)) &&
		!/(?:^|[/.])_?drafts?\.(?:md|markdown)$/i.test(path) &&
		!/[\\:\p{Cc}\p{Cf}]/u.test(path) &&
		path
			.split('/')
			.every(
				(part, depth) =>
					depth < 32 && part && part.length <= 255 && !part.startsWith('.') && !ignored.test(part)
			)
	);
}

// Inspect the original spelling, before decoding or normalizing it. A rule
// can only replace whole directories inside the selected reader.
export function repairPrefix(path) {
	return (
		typeof path === 'string' &&
		path.length <= 512 &&
		/^\/(?:[\p{L}\p{N}_~-][\p{L}\p{M}\p{N}_.~-]*\/)+$/u.test(path) &&
		included(path.slice(1, -1), true)
	);
}

export function validRepair(rule) {
	return (
		!!rule &&
		repairPrefix(rule.from) &&
		(rule.to === '/' || repairPrefix(rule.to)) &&
		rule.to !== rule.from &&
		Object.keys(rule).length === 2
	);
}

// An advisory for unmarked working notes, separate from mandatory visibility
// flags. Show matches in the picker and require a check before direct upload.
export function needsReview(path) {
	return /(?:^|[/._ -])(?:internal|private|confidential|secrets?|unpublished)(?=$|[/._ -])/i.test(
		path
	);
}

// Bind a portable image to the page and exact spelling that used it.
// Never put a GitHub address or query string in the project settings.
export async function imageReference(page, url) {
	const name = url?.split(/[?#]/, 1)[0];
	if (!name || name.length > 2048 || !globalThis.crypto?.subtle) return;
	return digest([page, name]);
}

export function projectImages(entries, hasFile) {
	const imagePaths = new Map();
	if (entries !== undefined) {
		if (!Array.isArray(entries) || entries.length > 4096) return;
		for (const pair of entries) {
			if (!Array.isArray(pair) || pair.length !== 2) return;
			const [key, path] = pair;
			if (
				typeof key !== 'string' ||
				!/^[a-f0-9]{64}$/.test(key) ||
				imagePaths.has(key) ||
				!safePath(path) ||
				!included('project/' + path) ||
				markdown.test(path) ||
				needsReview(path) ||
				!hasFile(path)
			)
				return;
			imagePaths.set(key, path);
		}
	}
	return imagePaths;
}

// Match both the reference fingerprint and the filename. Always validate
// the referenced file separately because the archive supplies the mapping.
export async function mappedImages(imagePaths, page, urls) {
	const mapped = new Map();
	if (!imagePaths?.size) return mapped;
	for (const url of new Set(urls)) {
		const key = await imageReference(page, url);
		const path = key && imagePaths.get(key);
		if (!path) continue;
		try {
			const file = decodeURIComponent(url.split(/[?#]/, 1)[0].split('/').pop()).normalize();
			if (file === path.split('/').pop()) mapped.set(url, { key, path });
		} catch {
			// An invalid escape cannot refer to an archived file.
		}
	}
	return mapped;
}

// A project can describe its original folder, never choose a directory on
// disk. The ZIP reader and the CLI both enforce the fixed project/ layout.
export function projectSettings(value, hasFile) {
	if (
		![1, 2].includes(value?.version) ||
		Object.keys(value).some(
			(key) =>
				!['version', 'prefix', 'repairs', 'legacy'].includes(key) &&
				(value.version !== 2 || !['edited', 'imagePaths'].includes(key))
		) ||
		typeof value.prefix !== 'string' ||
		(value.prefix && (!value.prefix.endsWith('/') || !included(value.prefix + 'page.md'))) ||
		!Array.isArray(value.repairs) ||
		value.repairs.length > 200 ||
		!Array.isArray(value.legacy) ||
		value.legacy.length > 200
	)
		return;
	// Portable projects can identify local drafts without including a second
	// copy of any article. A changed source then requires an explicit choice.
	const edited = value.edited === undefined ? [] : value.edited;
	if (
		!Array.isArray(edited) ||
		edited.length > 200 ||
		new Set(edited).size !== edited.length ||
		edited.some(
			(path) =>
				typeof path !== 'string' ||
				!markdown.test(path) ||
				!included('project/' + path) ||
				instructionFile.test(path) ||
				!hasFile(path)
		)
	)
		return;
	const legacy = new Map(),
		ids = new Set();
	for (const pair of value.legacy) {
		if (!Array.isArray(pair) || pair.length !== 2) return;
		const [path, id] = pair;
		if (
			typeof path !== 'string' ||
			!markdown.test(path) ||
			!included('project/' + path) ||
			instructionFile.test(path) ||
			typeof id !== 'string' ||
			!/^page-[1-9]\d{0,2}$/.test(id) ||
			legacy.has(path) ||
			ids.has(id) ||
			!hasFile(path)
		)
			return;
		legacy.set(path, id);
		ids.add(id);
	}
	const imagePaths = projectImages(value.imagePaths, hasFile);
	if (!imagePaths) return;
	const prefixes = new Set();
	for (const rule of value.repairs) {
		if (!rule || prefixes.has(rule.from)) return;
		const { evidence, ...mapping } = rule;
		if (!validRepair(mapping)) return;
		if (value.version === 1) {
			if (evidence !== undefined) return;
		} else if (
			evidence !== null &&
			(typeof evidence !== 'string' || !/^[a-f0-9]{64}$/.test(evidence))
		)
			return;
		prefixes.add(rule.from);
	}
	return {
		version: value.version,
		prefix: value.prefix,
		legacy,
		repairs: value.repairs,
		edited,
		imagePaths
	};
}

// Bind an approval to every reviewed occurrence, independent of walk order.
// Never persist link labels, page bodies or query parameters in the settings.
export async function repairEvidence({ from, to, matches }) {
	if (!globalThis.crypto?.subtle) return null;
	const rows = matches.map(({ source, before, after, count }) =>
		JSON.stringify([source, before, after, count])
	);
	return digest([from, to, rows.sort()]);
}

async function digest(value) {
	const bytes = new globalThis.TextEncoder().encode(JSON.stringify(value));
	const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
	return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
