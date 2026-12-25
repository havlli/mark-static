import { lstatSync } from 'node:fs';
import path from 'node:path';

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

// Check every component before reading a link target, including intermediate directories.
export function publicEntry(root, file) {
	if (!root || !isPublicPath(file)) return;
	let current = root;
	let stat;
	for (const segment of file.split('/')) {
		if (stat && !stat.isDirectory()) return;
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
