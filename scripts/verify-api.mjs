import { Parser } from 'htmlparser2';
import { Buffer } from 'node:buffer';
import { URL } from 'node:url';
import { TextDecoder } from 'node:util';
import { websiteAsset, websiteBase, websitePath } from '../src/lib/review-website.js';

const maxPages = 32;
const maxBytes = 2 * 1024 * 1024;

// Read static HTML only. Keep the requested anchors and page titles, never
// run scripts or load resources referenced by the document.
async function inspectPage(body, fragments) {
	const titles = [];
	const anchors = new Set();
	let title,
		ignored = 0;
	const inert = new Set(['script', 'style', 'template', 'noscript']);
	const parser = new Parser({
		onopentag(name, attrs) {
			if (inert.has(name)) ignored++;
			if (ignored) return;
			if (name === 'title' || name === 'h1') title = '';
			if (fragments.has(attrs.id)) anchors.add(attrs.id);
			if (name === 'a' && fragments.has(attrs.name)) anchors.add(attrs.name);
		},
		ontext(text) {
			if (!ignored && title !== undefined) title += text;
		},
		onclosetag(name) {
			if (inert.has(name)) ignored--;
			if (!ignored && title !== undefined && (name === 'title' || name === 'h1')) {
				titles.push(title);
				title = undefined;
			}
		}
	});
	const decoder = new TextDecoder();
	let bytes = 0;
	for await (const chunk of body) {
		bytes += chunk.length;
		if (bytes > maxBytes) return;
		parser.write(decoder.decode(chunk, { stream: true }));
	}
	parser.end(decoder.decode());
	if (!bytes || titles.some((text) => /\b(?:404|not found|page missing)\b/i.test(text))) return;
	return { anchors, titles };
}

const route = (url) => url.pathname.toLowerCase().replace(/\.html$|\/$/, '');

// Check both the declared format and a short prefix. A fallback HTML page
// can return 200 even for a missing file. Never parse SVG as active content.
/* eslint-disable no-control-regex -- File signatures contain non-printable bytes. */
const formats = {
	png: ['image/png', /^\x89PNG\r\n\x1a\n/],
	jpg: ['image/jpeg', /^\xff\xd8\xff/],
	gif: ['image/gif', /^GIF8[79]a/],
	webp: ['image/webp', /^RIFF.{4}WEBP/s],
	avif: ['image/avif', /^.{4}ftyp(?:avif|avis)/s],
	svg: ['image/svg+xml', /^\s*<svg[\s/>]/i],
	pdf: ['application/pdf', /^%PDF-/],
	zip: ['application/zip', /^PK(?:\x03\x04|\x05\x06|\x07\x08)/],
	csv: ['text/csv', /^\s*[^<\s]/],
	json: ['application/json', /^\s*(?:[[{"\d-]|(?:true|false|null)\b)/],
	mp4: ['video/mp4', /^.{4}ftyp/s],
	webm: ['video/webm', /^\x1a\x45\xdf\xa3/],
	mp3: ['audio/mpeg', /^(?:ID3|\xff[\xe0-\xff])/],
	wav: ['audio/wav', /^RIFF.{4}WAVE/s],
	ogg: ['audio/ogg', /^OggS/]
};
/* eslint-enable no-control-regex */

async function inspectAsset(response, type, path) {
	const ext = path.split('.').pop().toLowerCase();
	const [mime, signature] = formats[ext === 'jpeg' ? 'jpg' : ext];
	if (type !== mime || !response.body) {
		await response.body?.cancel();
		return false;
	}
	const prefix = Buffer.alloc(4096);
	let bytes = 0;
	for await (const chunk of response.body) {
		const part = chunk.subarray(0, prefix.length - bytes);
		prefix.set(part, bytes);
		bytes += part.length;
		if (bytes === prefix.length) break;
	}
	let start = prefix.toString('latin1', 0, bytes).replace(/^\xef\xbb\xbf/, '');
	if (ext === 'svg') start = start.replace(/<!--.*?-->|<\?xml[^>]*>|<!DOCTYPE\s+svg[^>]*>/gis, '');
	return signature.test(start);
}

async function checkPage(url, fragments, deadline, base) {
	const signal = globalThis.AbortSignal.any([deadline, globalThis.AbortSignal.timeout(8000)]);
	const asset = base && websiteAsset(url.pathname);
	let current = url;
	for (let redirects = 0; redirects <= 3; redirects++) {
		const response = await globalThis.fetch(current, {
			redirect: 'manual',
			credentials: 'omit',
			signal
		});
		const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
		if (asset && response.status === 200) {
			if ((await inspectAsset(response, type, current.pathname)) && !fragments.size)
				return { url: current.href };
			return;
		}
		if (base && response.status === 200 && /\.(?:txt|xml|rss|atom)$/i.test(current.pathname)) {
			await response.body?.cancel();
			const valid = /\.txt$/i.test(current.pathname)
				? type === 'text/plain'
				: /^(?:application\/(?:rss\+|atom\+)?xml|text\/xml)$/.test(type);
			if (valid && !fragments.size) return { url: current.href };
			return;
		}
		if (response.status === 200 && type === 'text/html') {
			const page = await inspectPage(response.body, fragments);
			if (page) return { ...page, url: current.href };
			return;
		}
		await response.body?.cancel();
		if (![301, 302, 303, 307, 308].includes(response.status)) return;
		const location = response.headers.get('location');
		const next = location && URL.parse(location, current);
		// A site may lowercase the symbol or strip .html. Never follow
		// redirects to a login page, another product or another origin.
		if (
			!next ||
			next.origin !== url.origin ||
			(base && !next.href.startsWith(base)) ||
			next.username ||
			next.password ||
			/[?#]/.test(next.href) ||
			(asset
				? next.pathname.toLowerCase() !== url.pathname.toLowerCase()
				: route(next) !== route(url))
		)
			return;
		current = next;
	}
}

// Website checks are opt-in and all-or-nothing. Share a bounded read
// across every selected occurrence and fragment of the same destination.
export async function verifyWebsite(links, base) {
	if (
		!base ||
		websiteBase(base) !== base ||
		links.some(({ to }) => !to.startsWith(base) || !websitePath(to.slice(base.length)))
	)
		throw new Error('All website destinations must be under the trusted HTTPS base.');
	const pages = Map.groupBy(links, ({ to }) => to.split('#')[0]);
	if (pages.size > maxPages)
		throw new Error(
			'Use --verify-website with at most ' + maxPages + ' distinct destinations at once.'
		);
	const deadline = globalThis.AbortSignal.timeout(30000);
	const failed = [];
	const queue = pages.entries();
	async function worker() {
		for (const [address, entries] of queue) {
			const fragments = new Set(entries.map(({ to }) => new URL(to).hash.slice(1)).filter(Boolean));
			const page =
				!deadline.aborted &&
				(await checkPage(new URL(address), fragments, deadline, base).catch(() => undefined));
			for (const { to } of entries) {
				const fragment = new URL(to).hash.slice(1);
				if (!page || (fragment && !page.anchors.has(fragment))) failed.push(to);
			}
		}
	}
	await Promise.all([worker(), worker(), worker()]);
	if (failed.length)
		throw new Error(
			'Could not verify website destinations, file formats or exact anchors. Check the paths and connectivity before saving.\n' +
				[...new Set(failed)].join('\n')
		);
}

function confirmed(page, { example, url }) {
	if (!page) return false;
	const fragment = new URL(url).hash.slice(1);
	if (fragment && !page.anchors.has(fragment)) return false;
	const symbol = example.file
		.split('/')
		.pop()
		.replace(/\.(?:mdx?|html)$/, '');
	return page.titles.some((text) =>
		text.split(/[^\w$.-]+/).some((word) => word === symbol || word === '_' + symbol)
	);
}

// A guide selection replans the import. Reuse the same verification results
// for that selection, but never persist them across CLI invocations.
export function apiReview(value) {
	const origin = value && URL.parse(value)?.origin;
	if (value !== undefined && (!origin || !/^https:\/\/[\w.-]+\.[\w-]+\/?$/i.test(value)))
		throw new Error(
			'Use --verify-api with a single HTTPS origin such as https://docs.example.org.'
		);
	const cache = new Map();
	return async (suggestions, notes) => {
		const candidates = suggestions.filter((item) => item.hostedApi);
		if (!candidates.length) {
			if (origin) notes.add('No suggested TypeDoc pages to verify.');
			return suggestions;
		}
		if (!origin) {
			for (const site of new Set(candidates.map(({ url }) => new URL(url).origin)))
				notes.add('To check API pages and anchors on this site, use --verify-api ' + site);
			return suggestions;
		}
		const matching = candidates.filter(({ url }) => new URL(url).origin === origin);
		if (matching.length < candidates.length)
			notes.add(
				`Skipped API mappings outside ${origin}. Check the suggested origin before retrying.`
			);
		const pages = Map.groupBy(matching, ({ url }) => url.split('#')[0]);
		const pending = [...pages].filter(([address]) => !cache.has(address));
		if (pending.length + cache.size > maxPages)
			notes.add(`API verification is limited to ${maxPages} distinct pages per import.`);
		const deadline = globalThis.AbortSignal.timeout(30000);
		const queue = pending.slice(0, maxPages - cache.size).values();
		async function worker() {
			for (const [address, items] of queue) {
				if (deadline.aborted) break;
				const fragments = new Set(items.map(({ url }) => new URL(url).hash.slice(1)));
				const page = await checkPage(new URL(address), fragments, deadline).catch(() => undefined);
				cache.set(address, page);
			}
		}
		await Promise.all([worker(), worker(), worker()]);
		if (deadline.aborted) notes.add('API verification reached the 30-second time limit.');
		let verified = 0;
		const results = [];
		for (const item of suggestions) {
			if (!item.hostedApi) {
				results.push(item);
				continue;
			}
			const page = cache.get(item.url.split('#')[0]);
			if (!confirmed(page, item)) continue;
			const { hash } = new URL(item.url);
			verified++;
			results.push({
				...item,
				verified: true,
				url: page.url + hash,
				evidence:
					item.evidence +
					(hash ? '. Verified API symbol and exact anchor' : '. Verified API symbol')
			});
		}
		if (matching.length)
			notes.add(`Verified ${verified} of ${matching.length} suggested API mappings on ${origin}.`);
		if (verified) notes.add(`Keep --verify-api ${origin} when accepting verified mappings by ID.`);
		if (verified < matching.length)
			notes.add(
				'Unconfirmed API references remain unresolved. Check connectivity, page titles and exact anchors.'
			);
		return results;
	};
}
