// Repeated sources and fragments of one URL share a single network check.
export const websiteBatchSize = 32;

export function websiteScope(urls) {
	const destinations = new Set(urls.map((url) => url.split('#')[0])).size;
	return { destinations, batches: Math.ceil(destinations / websiteBatchSize) };
}

// Shared by the static report and CLI. Check the original spelling before URL
// parsing can normalize dot segments, credentials, encoded separators or ports.
const segment = /^(?!\.)[\w@~.-]+$/;
const publicPath = (path) =>
	path
		.replace(/\/$/, '')
		.split('/')
		.every((part) => segment.test(part) && part.toLowerCase() !== 'node_modules');

export function websiteBase(value) {
	if (typeof value !== 'string' || value.length > 2048) return;
	const match = /^https:\/\/([\w.-]+)(?:\/(.*))?$/i.exec(value);
	if (!match || (match[2] && !publicPath(match[2]))) return;
	const host = match[1].toLowerCase();
	if (!/\.[a-z][a-z0-9-]*$/.test(host) || /\.(localhost|local|internal)$/.test(host)) return;
	if (!host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) return;
	let url;
	try {
		url = new globalThis.URL(value);
	} catch {
		return;
	}
	if (url.hostname !== host) return;
	return url.href.endsWith('/') ? url.href : url.href + '/';
}

// Only relative, literal public paths are editable. A review cannot introduce
// another origin, escape the author's mount, or forward a query string.
export function websitePath(path) {
	if (typeof path !== 'string' || path.length > 2048) return false;
	const [name, fragment] = path.split(/#(.*)/s);
	return publicPath(name) && (fragment === undefined || /^[\w.:-]+$/.test(fragment));
}

// Image formats can change when a site optimizes its graphics. Keep other
// downloads in the reviewed format, even when the path is edited offline.
export function websiteAsset(path) {
	if (/\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(path)) return 'image';
	return /\.(pdf|zip|csv|json|mp4|webm|mp3|wav|ogg)$/i.exec(path)?.[1].toLowerCase();
}

export function websiteTarget(base, path, asset) {
	if (!base || !websitePath(path)) return;
	if (asset && (path.includes('#') || websiteAsset(path) !== asset)) return;
	return base + path;
}
