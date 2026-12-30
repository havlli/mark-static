import { lstatSync } from 'node:fs';
import path from 'node:path';

export const publicDir = '.svelte-kit/mark-static/public';

export function isLicense(name) {
	return /^(?:licen[cs]e|copying|notice)(?:\.txt)?$/i.test(name);
}

// Only project documents can be picked up from a checkout. A snippet cannot
// turn the repository into a general-purpose mount for source or configuration.
export function projectDocument(name) {
	return (
		typeof name === 'string' &&
		(isLicense(name) ||
			/^(?:readme|changelog|changes|history|contributing|code_of_conduct|security|licen[cs]e|copying|notice)\.(?:md|markdown)$/i.test(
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
