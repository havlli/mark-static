import { deploySite, isSiteId, netlifyUrl } from '../lib/netlify.js';

const key = 'mark-static:reader:destinations';
export function destinations() {
	try {
		const saved = JSON.parse(localStorage.getItem(key));
		return saved
			.filter(
				(item) =>
					isSiteId(item?.site) &&
					netlifyUrl(item.url) === item.url &&
					item.url &&
					Array.isArray(item.pages) &&
					item.pages.length <= 200 &&
					item.pages.every((path) => typeof path === 'string')
			)
			.slice(0, 20);
	} catch {
		return [];
	}
}

export function remember(site, result) {
	const list = destinations().filter((item) => item.site !== site);
	if (result) list.unshift({ site, url: result.url, pages: result.pages });
	localStorage.setItem(key, JSON.stringify(list.slice(0, 20)));
}

export function changes(previous, paths) {
	return {
		added: paths.filter((path) => !previous.includes(path)),
		removed: previous.filter((path) => !paths.includes(path))
	};
}

export async function publishReader(preview, token, destination, options = {}) {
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
		token
	});
}
