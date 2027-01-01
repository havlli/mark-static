import { Buffer } from 'node:buffer';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { publicEntry } from './content-paths.mjs';

// Check the selected file and its ancestors, even with a trailing slash.
// macOS exposes temporary files via the system's /var and /tmp aliases.
export async function importSource(input) {
	const selected = path.resolve(input);
	for (let dir = path.dirname(selected); path.dirname(dir) !== dir; dir = path.dirname(dir)) {
		if (process.platform === 'darwin' && ['/var', '/tmp', '/etc'].includes(dir)) break;
		if (!(await fs.lstat(dir)).isDirectory()) throw new Error('Choose a source without symlinks.');
	}
	const stat = await fs.lstat(selected);
	if (!stat.isFile() && !stat.isDirectory())
		throw new Error('Choose a regular file or directory without symlinks.');
	return { root: await fs.realpath(selected), stat };
}

// An output symlink in an existing ancestor must not redirect a new snapshot
// back into the original project.
export async function separateOutput(source, output) {
	let parent = path.dirname(output);
	while (true) {
		try {
			parent = await fs.realpath(parent);
			break;
		} catch (error) {
			if (error.code !== 'ENOENT' || path.dirname(parent) === parent) throw error;
			parent = path.dirname(parent);
		}
	}
	const relative = path.relative(source, parent);
	if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
		throw new Error('Choose an --out-dir outside the original project.');
}

export async function readImportFile(root, file, limit) {
	if (!(await fs.lstat(root)).isDirectory()) throw new Error('Missing or linked source folder.');
	const stat = publicEntry(root, file);
	if (!stat?.isFile() || stat.nlink !== 1) throw new Error('Missing, linked or non-regular file.');
	if (!stat.size || stat.size > limit) throw new Error('Empty or oversized file.');
	const input = await fs.open(
		path.join(root, file),
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
	);
	try {
		const opened = await input.stat();
		if (
			!opened.isFile() ||
			opened.nlink !== 1 ||
			opened.dev !== stat.dev ||
			opened.ino !== stat.ino ||
			opened.size !== stat.size
		)
			throw new Error('File changed during import.');
		const bytes = Buffer.alloc(stat.size);
		let offset = 0;
		while (offset < bytes.length) {
			const { bytesRead } = await input.read(bytes, offset, bytes.length - offset);
			if (!bytesRead) throw new Error('Incomplete file.');
			offset += bytesRead;
		}
		return bytes;
	} finally {
		await input.close();
	}
}
