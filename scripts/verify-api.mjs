import { Parser } from 'htmlparser2';
import { URL } from 'node:url';
import { TextDecoder } from 'node:util';
import { websiteBase, websitePath } from '../src/lib/review-website.js';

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

async function checkPage(url, fragments, deadline, base) {
	const signal = globalThis.AbortSignal.any([deadline, globalThis.AbortSignal.timeout(8000)]);
	let current = url;
	for (let redirects = 0; redirects <= 3; redirects++) {
		const response = await globalThis.fetch(current, {
			redirect: 'manual',
			credentials: 'omit',
			signal
		});
		const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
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
			route(next) !== route(url)
		)
			return;
		current = next;
	}
}

// Website checks are opt-in and all-or-nothing. Share a bounded page read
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
		throw new Error('Use --verify-website with at most ' + maxPages + ' distinct pages at once.');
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
			'Could not verify website destinations or exact anchors. Check the paths and connectivity before saving.\n' +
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
