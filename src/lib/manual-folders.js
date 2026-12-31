// Inputs are already filtered to safe paths. No network or filesystem reads.
export const docsDirectories = [
	'docs',
	'documentation',
	'website/docs',
	'src/content/docs',
	'packages/docs',
	'static/content',
	'src/docs',
	'doc',
	'book',
	'guide',
	'manual',
	'handbook',
	'exercises',
	'site/content'
];

const languages = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
export function language(name) {
	return /^[a-z]{2}(?:-[a-zA-Z]{2}|-[a-zA-Z]{4})?$/.test(name) && languages.of(name);
}

export function nestedManual(base, part, hasSummary) {
	if (/^(?:frameworks?\/[^/]+|source\/(?:user-)?guide)$/.test(part)) return true;
	if (/(?:^|\/)(?:docs|manual|handbook)$/.test(part)) return true;
	if (part === 'src' && /^(?:guide|book)$/.test(base)) return true;
	if (/(?:^|\/)src$/.test(part) && hasSummary()) return true;
	return /^(?:(?:guide|languages|locales)\/)?[^/]+$/.test(part) && language(part.split('/').at(-1));
}

// Identify manuals before reading their bodies or applying the reader's page
// budget. Preserve nested choices when the wider scope has other pages.
export function manualFolders(paths) {
	const entries = new Set(paths);
	const folders = new Map();
	const candidates = new Set();
	const roots = new Set();
	const hasSummary = (path) =>
		entries.has(path + '/SUMMARY.md') || entries.has(path + '/SUMMARY.markdown');
	for (const file of paths) {
		if (!/\.(?:md|markdown)$/i.test(file)) continue;
		for (const match of file.matchAll(/\//g)) {
			const path = file.slice(0, match.index);
			let item = folders.get(path);
			if (!item) {
				item = { path, pages: 0, samples: [] };
				folders.set(path, item);
			}
			item.pages++;
			if (item.samples.length < 3) item.samples.push(file.slice(path.length + 1));
		}
	}
	for (const path of folders.keys()) {
		const [head, child, leaf, extra] = path.split('/');
		if (
			docsDirectories.includes(path.toLowerCase()) ||
			(!extra && leaf === 'docs' && /^(packages|apps)$/.test(head)) ||
			(!leaf &&
				child &&
				(/^(manuals|books)$/.test(head) ||
					(/^(posts|locales|i18n)$/.test(head) && language(child)))) ||
			((path === 'src' || (child === 'src' && !leaf && language(head))) &&
				(entries.has(path.slice(0, -3) + 'book.toml') || hasSummary(path)))
		) {
			candidates.add(path);
			roots.add(path);
			continue;
		}
		for (const match of path.matchAll(/\//g)) {
			const base = path.slice(0, match.index);
			if (!roots.has(base)) continue;
			const part = path.slice(match.index + 1);
			if (nestedManual(base, part, () => hasSummary(path))) {
				candidates.add(path);
				break;
			}
		}
	}
	const choices = new Map();
	for (const path of candidates) {
		for (const match of path.matchAll(/\//g)) {
			const parent = path.slice(0, match.index);
			if (choices.get(parent)?.pages === folders.get(path).pages) choices.delete(parent);
		}
		choices.set(path, folders.get(path));
	}
	return [...choices.values()].sort((a, b) => a.path.localeCompare(b.path, 'en'));
}
