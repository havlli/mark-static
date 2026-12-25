import fs from 'node:fs/promises';
import path from 'node:path';

const [repository, output] = process.argv.slice(2);
if (!repository || !output)
	throw new Error('Usage: node prepare.mjs <expressjs.com> <new directory>');

// Merge just the English articles, versioned guides and API pages. Never
// execute Astro or overwrite an existing destination.
const root = await fs.realpath(repository);
await fs.mkdir(output);
async function copy(source, destination) {
	if ((await fs.realpath(source)) !== source || !(await fs.lstat(source)).isFile())
		throw new Error('Expected a regular file without symlinks: ' + source);
	const target = path.join(output, destination);
	await fs.mkdir(path.dirname(target), { recursive: true });
	await fs.copyFile(source, target, fs.constants.COPYFILE_EXCL);
}

for (const collection of ['pages/en', 'docs/en', 'api']) {
	const dir = path.join(root, 'src/content', collection);
	if ((await fs.realpath(dir)) !== dir) throw new Error('Unexpected collection symlink: ' + dir);
	for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile() || !entry.name.endsWith('.mdx')) continue;
		const source = path.join(entry.parentPath, entry.name);
		const relative = path.relative(dir, source);
		if (relative.split(path.sep).some((part) => part.startsWith('.') || part === 'node_modules'))
			continue;
		// api.mdx is the landing page for the sibling api/ directory.
		await copy(
			source,
			entry.name === 'api.mdx' ? path.join(path.dirname(relative), 'api/index.mdx') : relative
		);
	}
}

for (const name of [
	'clustering.png',
	'express-mw.png',
	'logos/express-kawaii.webp',
	'logos/logo-express-black.svg',
	'logos/logo-express-white.svg',
	'logos/logo-dark.svg',
	'logos/logo-white.svg'
]) {
	await copy(path.join(root, 'public/images', name), 'images/' + name);
}
