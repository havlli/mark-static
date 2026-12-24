import fs from 'node:fs/promises';
import path from 'node:path';

const segment = /^[a-z0-9][a-z0-9._-]*$/i;

function normalize(entries, kind) {
	if (!Array.isArray(entries) || !entries.length)
		throw new Error(kind + ' must be a non-empty array.');
	const ids = new Set();
	const dirs = new Set();
	return entries.map((entry, index) => {
		const item = typeof entry === 'string' ? { id: entry } : entry;
		const id = item?.id;
		if (typeof id !== 'string' || !segment.test(id))
			throw new Error('Invalid ' + kind + ' id: ' + id);
		const label = item.label ?? id;
		const dir = item.dir ?? (index === 0 ? '.' : id);
		if (typeof label !== 'string' || !label.trim()) throw new Error('Invalid label for ' + id);
		if (
			!(index === 0 && dir === '.') &&
			(typeof dir !== 'string' || !segment.test(dir) || dir.toLowerCase() === 'node_modules')
		)
			throw new Error('Invalid directory for ' + id + ': ' + dir);
		if (ids.has(id.toLowerCase()) || dirs.has(dir.toLowerCase()))
			throw new Error('Duplicate id or directory in ' + kind + ': ' + id);
		ids.add(id.toLowerCase());
		dirs.add(dir.toLowerCase());
		return { ...item, id, label, dir, prefix: index === 0 ? '' : id };
	});
}

function normalizeLocale(item) {
	let locale;
	try {
		locale = new Intl.Locale(item.id);
	} catch {
		throw new Error('Invalid locale: ' + item.id);
	}
	const direction = item.direction ?? locale.textInfo?.direction ?? locale.getTextInfo().direction;
	if (!['ltr', 'rtl'].includes(direction)) throw new Error('Invalid direction for ' + item.id);
	const messages = item.messages ?? {};
	if (
		typeof messages !== 'object' ||
		Array.isArray(messages) ||
		Object.values(messages).some((value) => typeof value !== 'string')
	)
		throw new Error('Expected message strings for ' + item.id);
	return { ...item, direction, messages };
}

// Walk one directory at a time so even a symlink in a parent cannot redirect a tree.
async function directory(parent, dir) {
	if (dir === '.') return parent;
	const root = path.join(parent, dir);
	const stat = await fs.lstat(root).catch((error) => {
		if (error.code !== 'ENOENT') throw error;
	});
	if (!stat) return null;
	if (!stat.isDirectory()) throw new Error('Expected a regular directory: ' + root);
	// A mismatched spelling on a case-insensitive filesystem would also be
	// visited by the parent tree and then break on case-sensitive CI.
	const actual = path.basename(await fs.realpath(root));
	if (actual !== dir)
		throw new Error('Directory case mismatch: expected ' + dir + ', found ' + actual);
	return root;
}

export async function planEditions(config, contentRoot, excludeDir) {
	const versions = normalize(config.versions ?? ['current'], 'versions');
	const locales = normalize(config.locales ?? [config.site?.language || 'en'], 'locales').map(
		normalizeLocale
	);
	const excluded = new Set([excludeDir]);
	const editions = [];
	if (versions[0].dir === '.') {
		for (const version of versions.slice(1)) {
			if (locales.some((item) => item.dir.toLowerCase() === version.dir.toLowerCase()))
				throw new Error('Version and locale directories overlap: ' + version.dir);
		}
	}
	for (const version of versions) {
		const parent = await directory(contentRoot, version.dir);
		if (!parent || parent === excludeDir)
			throw new Error('Missing version directory: ' + version.dir);
		excluded.add(parent);
		if (
			version.prefix &&
			locales.some((item) => item.prefix.toLowerCase() === version.prefix.toLowerCase())
		)
			throw new Error('Version and locale routes overlap: ' + version.prefix);
		for (const locale of locales) {
			const root = await directory(parent, locale.dir);
			// Old versions can be translated incrementally.
			if ((!root || root === excludeDir) && locale.prefix) continue;
			if (!root || root === excludeDir)
				throw new Error('Missing default locale directory: ' + path.join(parent, locale.dir));
			excluded.add(root);
			editions.push({
				root,
				prefix: [version.prefix, locale.prefix].filter(Boolean).join('/'),
				version: version.id,
				versionLabel: version.label,
				locale: locale.id,
				localeLabel: locale.label,
				direction: locale.direction,
				messages: locale.messages
			});
		}
	}
	return { editions, excluded };
}
