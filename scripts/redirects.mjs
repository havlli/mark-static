import { lstatSync } from 'node:fs';
import path from 'node:path';

// The source is a public URL before the deployment base. Publish both forms
// of clean URLs so a host can serve /old, /old.html and /old/ directly.
function outputFiles(route) {
	const name = route.slice(1);
	return name.endsWith('.html') ? [name] : [name + '.html', name + '/index.html'];
}

function checkOutput(root, file, reserved) {
	const key = file.normalize('NFC').toLowerCase();
	if (reserved.has(key)) throw new Error('Redirect conflicts with published path: /' + file);
	reserved.add(key);
	let current = root;
	for (const part of file.split('/')) {
		current = path.join(current, part);
		const stat = lstatSync(current, { throwIfNoEntry: false });
		if (!stat) return;
		if (!stat.isDirectory()) break;
	}
	throw new Error('Redirect conflicts with static path: /' + file);
}

export function isRedirectPath(route) {
	const segment = /^[\p{L}\p{M}\p{N}_-][\p{L}\p{M}\p{N}_.-]*$/u;
	return (
		route.startsWith('/') &&
		!/^\/_app(?:\/|$)/i.test(route) &&
		route
			.slice(1)
			.split('/')
			.every((part) => segment.test(part))
	);
}

export function planRedirects(entries = {}, context, resolveHeading) {
	if (!entries || typeof entries !== 'object' || Array.isArray(entries))
		throw new Error('redirects must map old site paths to published pages.');
	const redirects = new Map();
	const reserved = new Set(['index.html', 'content.html', '404.html']);
	for (const route of context.routes.keys()) {
		if (route !== '/') reserved.add(route.slice(1).normalize('NFC').toLowerCase() + '.html');
	}
	for (const [from, to] of Object.entries(entries)) {
		const [pathname, fragment = '', ...extra] = from.split('#');
		const route = pathname.replace(/\/$/, '');
		if (!isRedirectPath(route) || extra.length || from.endsWith('#') || typeof to !== 'string')
			throw new Error('Invalid redirects entry: ' + from);
		const [name, hash] = to.split(/#(.*)/s);
		const page = name.startsWith('/') ? context.routes.get(name) : context.sources.get(name);
		const id = page && hash && resolveHeading(page, hash);
		// Resolve directly to the manifest. Chains, loops, drafts and external
		// URLs cannot be used as destinations, even by an unreferenced redirect.
		if (!page || !name || (hash !== undefined && !id))
			throw new Error('Invalid redirect destination for ' + from + ': ' + to);
		if (!redirects.has(route)) {
			const files = outputFiles(route);
			for (const file of files) checkOutput(context.staticRoot, file, reserved);
			redirects.set(route, { files, targets: new Map() });
		}
		const { targets } = redirects.get(route);
		if (targets.has(fragment)) throw new Error('Duplicate redirect: ' + from);
		targets.set(fragment, { page, id });
	}
	for (const [route, { targets }] of redirects) {
		if (!targets.has('')) throw new Error('Missing default redirect for ' + route);
	}
	return redirects;
}

export function redirectHtml({ targets }, basePath = '') {
	const links = Array.from(targets, ([hash, { page, id }]) => [
		hash,
		basePath + page.route + (id ? '#' + encodeURIComponent(id) : '')
	]);
	const fallback = new Map(links)
		.get('')
		.replaceAll('&', '&amp;')
		.replaceAll('"', '&quot;')
		.replaceAll('<', '&lt;');
	// Fragments never reach the server. Select a validated destination in the
	// browser, preserving query parameters and any unmapped bookmark.
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>Page moved</title>
<link rel="canonical" href="${fallback}">
<meta name="robots" content="noindex">
<noscript><meta http-equiv="refresh" content="0;url=${fallback}"></noscript>
<script>
const links = new Map(${JSON.stringify(links).replaceAll('<', '\\u003c')});
let hash = location.hash.slice(1);
try { hash = decodeURIComponent(hash); } catch {}
const target = new URL(links.get(hash) || links.get(''), location.href);
target.search = location.search;
if (!target.hash && !links.has(hash)) target.hash = location.hash;
location.replace(target.href);
</script></head><body><a href="${fallback}">Continue to the new page</a></body></html>`;
}
