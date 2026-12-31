import { hash } from 'node:crypto';
import { readReport } from '../src/lib/server/import-report.js';
import { websiteBase, websitePath, websiteTarget } from '../src/lib/review-website.js';
import { sourceOf } from './compile-docs.mjs';

export async function readReview(file) {
	let review;
	try {
		review = readReport(file);
	} catch {
		throw new Error('Invalid review file. Download the selected repairs as JSON.');
	}
	const { version, repairs, recovery, website } = review ?? {};
	const valid = (ids, pattern) =>
		Array.isArray(ids) && ids.every((id) => typeof id === 'string' && pattern.test(id));
	if (version === 3 && !validWebsite(website))
		throw new Error(
			'Invalid review file. Expected an HTTPS website and selected IDs with optional relative paths.'
		);
	const fields = Object.keys(review ?? {}).length;
	const format =
		(version === 1 && fields === 2) ||
		(valid(recovery, /^(?:mdx|generated|mapping)-[a-f0-9]{20}$/) &&
			((version === 2 && fields === 3) || (version === 3 && fields === 4)));
	if (
		!format ||
		!valid(repairs, /^[a-f0-9]{20}$/) ||
		!(repairs.length || recovery?.length || website)
	)
		throw new Error('Invalid review file. Expected a selection of review IDs.');
	if (recovery && new Set(recovery).size !== recovery.length)
		throw new Error('Duplicate recovery option. Download the selected repairs again.');
	return review;
}

function validWebsite(value) {
	return (
		value &&
		Object.keys(value).length === 2 &&
		typeof value.base === 'string' &&
		websiteBase(value.base) === value.base &&
		Array.isArray(value.links) &&
		value.links.length > 0 &&
		value.links.every(
			(entry) =>
				typeof entry?.id === 'string' &&
				/^[a-f0-9]{20}$/.test(entry.id) &&
				(Object.keys(entry).length === 1 ||
					(Object.keys(entry).length === 2 && websitePath(entry.path)))
		)
	);
}

export function trustedWebsite(value) {
	if (value === undefined) return;
	const base = websiteBase(value);
	if (!base)
		throw new Error(
			'Use --website with a public HTTPS base such as https://docs.example.org/guide/ without credentials, a port, a query or a fragment.'
		);
	return base;
}

// Recompute eligibility and scope after applying project options. The author
// supplies the trust boundary independently of the reviewer's download.
export function reviewedWebsiteLinks(links, website, base) {
	if (!website) return [];
	if (!base || website.base !== base)
		throw new Error(
			'Supply the same trusted HTTPS base with --website as in the review. Check it independently before importing.'
		);
	const current = new Map(
		links.filter((link) => link.website).map((link) => [link.website.id, link])
	);
	return website.links.map(({ id, path }) => {
		const link = current.get(id);
		if (!link)
			throw new Error(
				'Unknown, stale or duplicate website repair. Rebuild the review site and select links again.'
			);
		current.delete(id);
		const to = websiteTarget(base, path ?? link.website.path, link.website.asset);
		if (!to) throw new Error('Invalid website repair path.');
		return { id: link.id, to };
	});
}

function token(kind, scope) {
	return kind + '-' + hash('sha256', JSON.stringify(scope)).slice(0, 20);
}

// Bind a mapping to the reviewed occurrences as well as the destination.
// A wildcard can have the same CLI ID after a different page starts using it.
function mappingScope({ missing, fragments }) {
	const scopes = new Map();
	function add(key, link) {
		if (!scopes.has(key)) scopes.set(key, []);
		scopes.get(key).push([link.source, link.url, link.label, link.severity]);
	}
	for (const link of [...missing, ...fragments]) {
		const { file, url, prefixMatches } = link;
		add(file + url.slice(url.split(/[?#]/, 1)[0].length), link);
		if (link.target) continue;
		add(file.split('/')[0] + '/*', link);
		for (const { from, to } of prefixMatches ?? []) add(JSON.stringify([from, to]), link);
	}
	return scopes;
}

// Run at the same three points in the import pipeline when producing and
// consuming the report. An unchecked generated page must stay unchecked
// even though a normal import reconstructs every available page.
export function reviewRecovery(ids) {
	const pending = ids && new Set(ids);
	const options = [];
	return {
		options,
		mdx(compiled) {
			const files = compiled.manifest.pages.filter((page) => /\.mdx$/i.test(sourceOf(page)));
			if (!files.length) return;
			const sources = files.map(sourceOf);
			const id = token(
				'mdx',
				files.map((page, i) => {
					const { body, title } = compiled.pages.get(sources[i]);
					return [sources[i], page.route, title, hash('sha256', body)];
				})
			);
			options.push({ id, setting: 'staticMdx', sources });
			pending?.delete(id);
		},
		generated({ generatedDocs, generatedRepairs }, { fragments }) {
			const groups = Map.groupBy(generatedRepairs, (entry) => entry.source);
			const references = Map.groupBy(fragments, (link) => link.target);
			for (const [source, value] of Object.entries(generatedDocs)) {
				const id = token('generated', [source, value]);
				const evidence = [...new Set(groups.get(source).map((entry) => entry.evidence))];
				const links = (references.get(source) ?? []).map((link) => [link.source, link.url]);
				options.push({ id, setting: 'generatedDocs', source, evidence, links });
				if (pending && !pending.delete(id)) delete generatedDocs[source];
			}
			return generatedRepairs.filter(({ source }) => Object.hasOwn(generatedDocs, source));
		},
		mappings(compiled, suggestions, external) {
			const selected = [];
			if (!pending) this.missing = compiled.missing.map(({ source, url }) => [source, url]);
			if (!suggestions.length && !pending?.size) return selected;
			const scopes = mappingScope(compiled);
			let routes;
			const hosted = new Set(external.filter((item) => item.hostedApi).map((item) => item.pattern));
			for (const item of suggestions) {
				const { setting, from, to, occurrences, evidence, source } = item;
				if (setting !== 'externalLinks' && setting !== 'urlPrefixes') continue;
				const scope = scopes.get(setting === 'urlPrefixes' ? JSON.stringify([from, to]) : from);
				if (!scope?.length) continue;
				const id = token('mapping', [item.id, from, to, occurrences, scope.sort()]);
				let examples;
				if (setting === 'urlPrefixes') {
					routes ??= new Map(compiled.manifest.pages.map((page) => [sourceOf(page), page.route]));
					examples = item.matches.slice(0, 3).map(({ url, target, fragment }) => {
						const query = url.split('#', 1)[0].match(/\?.*$/s)?.[0] ?? '';
						const anchor = fragment ? '#' + encodeURIComponent(fragment) : '';
						return { url, href: routes.get(target) + query + anchor };
					});
				}
				options.push({
					id,
					setting,
					from,
					to,
					occurrences,
					evidence,
					source,
					hostedApi: hosted.has(from),
					affectedPages: new Set(scope.map(([source]) => source)).size,
					destinations: examples
						? new Set(item.matches.map(({ target }) => target)).size
						: undefined,
					...(examples && { examples }),
					links: scope.map(([source, url]) => [source, url])
				});
				if (pending?.delete(id)) selected.push(item.id);
			}
			if (pending?.size)
				throw new Error(
					'Unknown or stale recovery option. Rebuild the review site and select repairs again.'
				);
			return selected;
		}
	};
}
