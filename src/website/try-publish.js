import { deploySite, isDeployId, isSiteId, netlifyUrl } from '../lib/netlify.js';
import { included, markdown } from './try-input.js';

const settings = new Map([
	[':repairs', 'Link repairs'],
	[':bookmarks', 'Old page bookmarks']
]);
function address(value) {
	if (
		!isSiteId(value?.site) ||
		!value.url ||
		netlifyUrl(value.url) !== value.url ||
		!Array.isArray(value.pages) ||
		value.pages.length > 200 ||
		!value.pages.every((path) => typeof path === 'string' && included(path) && markdown.test(path))
	)
		return null;
	return { site: value.site, url: value.url, pages: [...value.pages] };
}

// Project records may come from an older version or untrusted browser storage.
// Keep just the verified publication metadata, never credentials or source bytes.
export function readerDestination(value) {
	const saved = address(value);
	const manifest = value?.manifest;
	if (
		!saved ||
		!isDeployId(value.deploy) ||
		!manifest ||
		typeof manifest !== 'object' ||
		Array.isArray(manifest)
	)
		return null;
	const files = Object.keys(manifest);
	if (
		files.filter((key) => !settings.has(key)).length > 30000 ||
		Object.hasOwn(manifest, ':bookmarks') !== Object.hasOwn(manifest, ':repairs') ||
		!saved.pages.length ||
		!saved.pages.every((path) => Object.hasOwn(manifest, path)) ||
		files.some(
			(path) =>
				(!settings.has(path) && !included(path)) ||
				(markdown.test(path) && !saved.pages.includes(path)) ||
				typeof manifest[path] !== 'string' ||
				!/^[a-f\d]{64}$/i.test(manifest[path])
		)
	)
		return null;
	return { ...saved, deploy: value.deploy, manifest: { ...manifest } };
}

// Older installations saved addresses globally, without a verified deploy ID.
// They can still be viewed and forgotten, but cannot authorize a project update.
const key = 'mark-static:reader:destinations';
export function destinations() {
	try {
		const saved = JSON.parse(localStorage.getItem(key));
		const unique = new Map();
		for (const value of saved ?? []) {
			const item = address(value);
			if (item) unique.set(item.site, item);
			if (unique.size === 20) break;
		}
		return [...unique.values()];
	} catch {
		return [];
	}
}

export function remember(site, result) {
	const list = destinations().filter((item) => item.site !== site);
	const saved = result && address({ ...result, site });
	if (saved) list.unshift(saved);
	localStorage.setItem(key, JSON.stringify(list.slice(0, 20)));
}

export function changes(previous, paths) {
	if (Array.isArray(previous))
		return {
			added: paths.filter((path) => !previous.includes(path)),
			removed: previous.filter((path) => !paths.includes(path))
		};
	const files = Object.keys(paths).filter((path) => !settings.has(path));
	const changed = [];
	for (const [key, label] of settings) {
		if (previous[key] !== paths[key]) changed.push(label);
	}
	return {
		...(changed.length && {
			settings: changed,
			...(!Object.hasOwn(previous, ':repairs') && { untracked: true })
		}),
		added: files.filter((path) => !Object.hasOwn(previous, path)),
		removed: Object.keys(previous).filter(
			(path) => !settings.has(path) && !Object.hasOwn(paths, path)
		),
		edited: files.filter((path) => Object.hasOwn(previous, path) && previous[path] !== paths[path])
	};
}

export async function publishReader(preview, token, destination, options = {}) {
	if (
		destination &&
		(!isSiteId(destination.site) ||
			!destination.url ||
			netlifyUrl(destination.url) !== destination.url ||
			((options.includeDeploy || destination.pages || destination.manifest) &&
				!isDeployId(destination.deploy)))
	)
		throw new Error(
			'Cannot verify this saved destination. Review it in Netlify or create a new site.'
		);
	// Upload exactly the self-contained HTML the user reviewed. The header
	// lets this tab compare the live response byte-for-byte without credentials.
	const entries = {
		'index.html': new Uint8Array(await preview.arrayBuffer()),
		_headers: new globalThis.TextEncoder().encode(
			'/*\n  Access-Control-Allow-Origin: *\n  X-Content-Type-Options: nosniff\n'
		)
	};
	return deploySite(entries, {
		...options,
		site: destination?.site,
		expectedUrl: destination?.url,
		expectedDeploy: destination?.deploy,
		token
	});
}
