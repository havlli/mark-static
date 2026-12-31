import { lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { websiteAsset } from '../src/lib/review-website.js';

export const publicDir = '.svelte-kit/mark-static/public';
export const markdownExtension = /\.(?:md|markdown)$/i;
export const documentExtension = /\.(?:mdx?|markdown)$/i;
export const markdownExtensions = ['.md', '.markdown'];
export const documentExtensions = [...markdownExtensions, '.mdx'];
export const summaryNames = markdownExtensions.map((ext) => 'SUMMARY' + ext);

export function isLicense(name) {
	return /^(?:licen[cs]e|copying|notice)(?:\.txt)?$/i.test(name);
}

// Only project documents can be picked up from a checkout. A snippet cannot
// turn the repository into a general-purpose mount for source or configuration.
export function projectDocument(name) {
	return (
		typeof name === 'string' &&
		(isLicense(name) ||
			/^(?:readme|authors|changelog|changes|history|contributing|code_of_conduct|security|licen[cs]e|copying|notice)\.(?:md|markdown)$/i.test(
				name
			))
	);
}

// On a case-insensitive disk the first writer sets a directory's spelling.
// Match the longest shared route prefix and leave asset-only folders intact.
export function assetDirectory(directory, routeDirectories) {
	for (let prefix = directory; prefix && prefix !== '.'; prefix = path.posix.dirname(prefix)) {
		const route = routeDirectories.get(prefix.normalize('NFC').toLowerCase());
		if (route) return route + directory.slice(prefix.length);
	}
	return directory;
}

export function isPublicPath(file) {
	return (
		typeof file === 'string' &&
		file
			.split('/')
			.every(
				(part) => part && !part.startsWith('.') && part !== 'node_modules' && !/[\\:\0]/.test(part)
			)
	);
}

// Never infer a different path for an existing file (including a skipped MDX
// file or a draft), or follow a symlink while checking a missing path.
export function absent(content, file) {
	if (!isPublicPath(file)) return false;
	let current = content;
	for (const part of file.split('/')) {
		current = path.join(current, part);
		const entry = lstatSync(current, { throwIfNoEntry: false });
		if (!entry) return true;
		if (!entry.isDirectory()) return false;
	}
	return false;
}

// Only inspect named ancestors. Cache directory spellings for one compilation.
export function literalEntries(root) {
	const entries = new Map();
	function listing(dir) {
		if (!entries.has(dir)) entries.set(dir, new Set(readdirSync(dir)));
		return entries.get(dir);
	}

	// undefined means absent. null means a competing or protected path.
	// Keep the distinction even on a case-insensitive development machine.
	function entry(name) {
		let dir = root;
		const parts = name.split('/');
		for (const [i, part] of parts.entries()) {
			const file = path.join(dir, part);
			const stat = lstatSync(file, { throwIfNoEntry: false });
			if (!stat) return;
			if (stat.isSymbolicLink() || !listing(dir).has(part)) return null;
			if (stat.isDirectory() && lstatSync(path.join(file, '.git'), { throwIfNoEntry: false }))
				return null;
			if (i === parts.length - 1) return stat;
			if (!stat.isDirectory()) return null;
			dir = file;
		}
	}

	return { entry, listing };
}

// Check every component before reading a link target, including intermediate directories.
export function publicEntry(root, file, { stayInCheckout = false } = {}) {
	if (!root || !isPublicPath(file)) return;
	let current = root;
	let stat;
	for (const segment of file.split('/')) {
		if (stat && !stat.isDirectory()) return;
		if (stayInCheckout && lstatSync(path.join(current, '.git'), { throwIfNoEntry: false })) return;
		current = path.join(current, segment);
		stat = lstatSync(current, { throwIfNoEntry: false });
		if (!stat || stat.isSymbolicLink()) return;
	}
	return stat;
}

export function filenameKey(name) {
	return name.normalize('NFC').toLowerCase();
}

// Use the directory entries already read for this manifest. A successful
// stat("scripts.md") does not tell us whether the name is actually Scripts.md.
// Include unpublished files and symlinks in conflicts, never as new pages.
export function indexFilenames(root, directories) {
	const folded = new Map();
	const exact = new Set();
	for (const [directory, entries] of directories) {
		const prefix = path.relative(root, directory).split(path.sep).join('/');
		for (const entry of entries) {
			if (!documentExtension.test(entry.name) && !websiteAsset(entry.name)) continue;
			const name = prefix ? prefix + '/' + entry.name : entry.name;
			const id = filenameKey(name);
			if (entry.isFile()) exact.add(name);
			folded.set(id, entry.isFile() && !folded.has(id) ? name : null);
		}
	}
	return (name) => {
		if (exact.has(name)) return name;
		const actual = folded.get(filenameKey(name));
		if (!actual) return actual;
		// A symlink or non-directory in the requested path must not be bypassed
		// by changing the case of one of its parent directories.
		if (!isPublicPath(name) || !isPublicPath(actual)) return null;
		if (!absent(root, name) && !publicEntry(root, name)?.isFile()) return null;
		return actual;
	};
}

export function resolveDirectory(contentRoot, setting, name) {
	if (setting === undefined) return;
	if (typeof setting !== 'string' || !setting.trim() || path.isAbsolute(setting))
		throw new Error(name + ' must be a relative directory path.');
	const root = path.resolve(contentRoot, setting);
	let current = contentRoot;
	for (const segment of path.relative(contentRoot, root).split(path.sep)) {
		current = path.join(current, segment);
		if (!lstatSync(current, { throwIfNoEntry: false })?.isDirectory())
			throw new Error(name + ' must point to a directory without symlinks: ' + setting);
	}
	return root;
}

export function resolveImageRoot(contentRoot, setting) {
	return resolveDirectory(contentRoot, setting, 'imageRoot');
}

export function imageSource(contentRoot, root, file) {
	// SVGs are already valid content assets. Keep roots outside the Markdown
	// tree raster-only, even for an explicitly configured image directory.
	const localSvg = /\.svg$/i.test(file) && root?.startsWith(contentRoot + path.sep);
	if (
		(localSvg || /\.(?:avif|gif|jpe?g|png|webp)$/i.test(file)) &&
		publicEntry(root, file)?.isFile()
	)
		return path.join(root, file);
}
