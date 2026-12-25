import fs from 'node:fs/promises';
import path from 'node:path';
import { marker } from './plugins/npm-docs.mjs';

async function read(root, file) {
	return (await fs.readFile(path.join(root, file), 'utf8')).replaceAll('\r\n', '\n');
}

// The release may differ from the checkout between placeholders. Match only
// the two lines bordering each generated block, so local prose stays intact.
function extract(source, published, file) {
	const blocks = {};
	for (const { 0: key, index } of source.matchAll(marker)) {
		const start = /\n[^\n]+\n+$/.exec(source.slice(0, index))?.[0];
		const end = /^\n+[^\n]+\n/.exec(source.slice(index + key.length))?.[0];
		const parts = published.split(start);
		const tail = parts[1]?.split(end);
		if (
			!start ||
			!end ||
			parts.length !== 2 ||
			tail.length !== 2 ||
			!tail[0].trim() ||
			tail[0].includes(key)
		)
			throw new Error(`Cannot identify ${key} in generated ${file}. Check your npm release.`);
		blocks[key] = tail[0];
	}
	return blocks;
}

// Only Markdown and package metadata are read. The exported plugin receives
// the extracted text in its options and needs neither npm nor the checkout.
export async function readSections(root, release = root) {
	const { name, version } = JSON.parse(await read(root, 'package.json'));
	const published = JSON.parse(await read(release, 'package.json'));
	if (name !== 'npm' || published.name !== name || !version || version !== published.version)
		throw new Error('Use generated docs from the same npm version as the checkout.');
	const sections = {};
	const commands = await fs.readdir(path.join(root, 'docs/lib/content/commands'), {
		withFileTypes: true
	});
	const files = commands
		.filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
		.map((entry) => 'commands/' + entry.name);
	for (const file of [...files, 'using-npm/config.md']) {
		const template = await read(root, 'docs/lib/content/' + file);
		const generated = await read(release, 'docs/content/' + file);
		sections[file] = extract(template, generated, file);
	}
	return { version, sections };
}
