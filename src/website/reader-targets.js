import { githubHeading, instructionFile, safePath } from '../lib/import-source.js';
import { isDraftSource } from '../lib/visibility.js';
import { githubSource } from './try-github.js';
import { included, markdown, needsReview } from './try-input.js';

export function localTarget(source, url) {
	if (!url || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url)) return;
	try {
		const [file, hash = ''] = url.split(/#(.*)/s);
		const target = decodeURIComponent(file.split('?')[0]).normalize();
		const parts = target.startsWith('/') ? [] : source.split('/').slice(0, -1);
		for (const part of target.split('/')) {
			if (!part || part === '.') continue;
			if (part === '..') {
				if (!parts.length) return;
				parts.pop();
			} else parts.push(part);
		}
		return { path: target ? parts.join('/') : source, hash: decodeURIComponent(hash) };
	} catch {
		return;
	}
}

// External URLs appear in the export and in the confirmation dialog.
// Never copy an authority with credentials or a signed access parameter.
export function externalLink(value) {
	try {
		const url = new globalThis.URL(value);
		if (url.username || url.password) return false;
		const parameters = new globalThis.URL('?' + url.hash.slice(1), url).searchParams;
		return ![...url.searchParams.keys(), ...parameters.keys()].some((key) =>
			/(?:^|[-_])(?:token|secret|signature|password|credential|api[-_]?key)$/i.test(key)
		);
	} catch {
		return false;
	}
}

function publicPath(path) {
	return (
		safePath(path) && included(path, true) && !instructionFile.test(path) && !isDraftSource(path)
	);
}

// Reconstruct the repository prefix from the validated source, including
// when a saved project has been narrowed to just the reviewed subfolder.
// A saved project can reuse verified destinations, never make requests.
export function githubTargets({ origin, githubRepository, githubPaths, baseFolder = '' }, folder) {
	if (!/^[a-f0-9]{40}$/i.test(origin?.commit)) return;
	let source;
	try {
		source = githubSource(origin.url);
	} catch {
		return;
	}
	const { project, file } = source;
	const root = file
		? file.slice(0, file.lastIndexOf('/') + 1)
		: source.folder
			? source.folder + '/'
			: '';
	const prefix = root + baseFolder + folder;
	const known = githubPaths instanceof Map ? githubPaths : new Map();
	const pending = new Map();
	const revision = project + '/' + origin.commit + '/';
	function target(page, url) {
		const name = url?.split(/[?#]/, 1)[0];
		if (!name || name.length > 2048 || /\/\/|\\|%(?:2f|5c|2e)/i.test(name)) return;
		const result = localTarget(prefix + page, url);
		if (result && publicPath(result.path)) return result;
	}
	function image(page, url) {
		if (!file || !url) return;
		// An absolute image can only name this exact repository and commit.
		for (const start of [
			'https://raw.githubusercontent.com/' + revision,
			'https://github.com/' + project + '/raw/' + origin.commit + '/',
			'https://github.com/' + project + '/blob/' + origin.commit + '/'
		]) {
			if (url.startsWith(start)) url = '/' + url.slice(start.length);
		}
		const path = target(page, url)?.path;
		if (!path || !included(path) || markdown.test(path) || needsReview(path)) return;
		// Keep neighboring images within the snapshot, never write ../ paths.
		const name = path.startsWith(prefix) ? path.slice(prefix.length) : '';
		const key = name && (!prefix || !name.startsWith('repo-root/')) ? name : 'repo-root/' + path;
		if (included('project/' + key)) return { path, key };
	}
	function queue(link, path, entry) {
		if (!pending.has(path)) {
			if (pending.size >= 4096) return;
			pending.set(path, []);
		}
		pending.get(path).push({ link, entry });
	}
	async function kind(path, requested = path) {
		if (!publicPath(path)) return;
		if (githubRepository) return githubRepository.kind(path);
		// Preserve the checked spelling as well as its destination. Having
		// verified foo.md does not prove an ambiguous foo referred to it.
		const saved = known.get(requested);
		if (saved === path) return 'blob';
		if (saved === path + '/') return 'tree';
	}
	async function destination(path) {
		const type = await kind(path);
		if (type) return { type, path };
		if (type === false) return;
		// Generated .html and extensionless routes often name a Markdown
		// source. Only use an alias when the directory has a unique match.
		if (!/\.html?$/i.test(path) && /\.[^/]+$/.test(path)) return;
		const stem = path.replace(/\.html?$/i, '');
		const matches = [];
		for (const suffix of ['.md', '.markdown']) {
			if ((await kind(stem + suffix, path)) === 'blob') matches.push(stem + suffix);
		}
		if (matches.length === 1) return { type: 'blob', path: matches[0] };
	}
	const verified = new Map();
	const references = [];
	async function resolveGroup([name, links]) {
		if (links.every(({ link }) => link.linked)) return;
		// Optional metadata failures leave the original diagnostic in place.
		const match = await destination(name).catch(() => undefined);
		if (!match) return;
		const { path, type } = match;
		const url =
			'https://github.com/' +
			project +
			'/' +
			type +
			'/' +
			origin.commit +
			'/' +
			path.split('/').map(encodeURIComponent).join('/');
		verified.set(name, path + (type === 'tree' ? '/' : ''));
		for (const { link, entry } of links) {
			if (link.linked) continue;
			let section;
			try {
				section = githubHeading(encodeURIComponent(link.hash));
			} catch {
				// Do not forward arbitrary query parameters or fragments.
			}
			link.outside = url + (section ? '#' + encodeURIComponent(section) : '');
			entry.externalLinks++;
			references.push({ path, source: entry.source });
		}
	}
	async function resolve() {
		const groups = [...pending];
		for (let i = 0; i < groups.length; i += 6)
			await Promise.all(groups.slice(i, i + 6).map(resolveGroup));
		return verified;
	}
	return { prefix, target, image, queue, resolve, references };
}
