import { absent, documentExtensions, isPublicPath } from './content-paths.mjs';

// Learn the deployment directory and URL style from links back to published
// articles. Multiple fragments on one article only count as one match.
function documentationSite(hosted, pages) {
	const sites = new Map();
	for (const { origin, pathname } of hosted) {
		const suffix = pathname.endsWith('.html') ? '.html' : pathname.endsWith('/') ? '/' : '';
		const stem = pathname.slice(1, pathname.length - suffix.length);
		for (let start = 0; start < stem.length; ) {
			const source = stem.slice(start);
			if (documentExtensions.some((ext) => pages.has(source + ext))) {
				const base = origin + '/' + stem.slice(0, start);
				const key = base + suffix;
				if (!sites.has(key)) sites.set(key, { origin, base, suffix, paths: new Set() });
				sites.get(key).paths.add(source);
				break;
			}
			const slash = stem.indexOf('/', start);
			if (slash < 0) break;
			start = slash + 1;
		}
	}
	const matches = [...sites.values()].filter(({ paths }) => paths.size >= 2);
	if (matches.length !== 1) return;
	const [site] = matches;
	// A coincidental filename on another site is common. A second URL
	// for one of the matched guides makes the convention ambiguous.
	for (const other of sites.values()) {
		if (other !== site && !site.paths.isDisjointFrom(other.paths)) return;
	}
	return site;
}

// TypeDoc's Markdown plugin writes links to generated files which may be
// absent from the source checkout. Keep every member mapping exact.
const apiFile =
	/^((?:api|api-reference|reference)\/(?:@[\w-]+\/[\w-]+\/)?(?:classes|enums|enumerations|functions|interfaces|modules|namespaces|type-aliases|types|variables)\/[\w$][\w$.-]*)\.(?:mdx?|markdown)$/;

export function hostedApiSuggestions(content, hosted, missing, homepage, context) {
	const { pages, frameworks = [], homepageConflict } = context;
	if (homepageConflict || (!homepage && !frameworks.includes('TypeDoc'))) return [];
	const candidates = missing.filter(({ file, asset, url, hash }) => {
		if (file !== asset || !apiFile.test(file) || !/^[\w$.:-]*$/.test(hash)) return false;
		const raw = url.split('#', 1)[0].replace(/^(?:\/|(?:\.\.?\/)+)/, '');
		return (
			/^[\w@$/.-]+$/.test(raw) &&
			isPublicPath(raw) &&
			(!url.includes('#') || (hash && url.endsWith('#' + hash)))
		);
	});
	if (!candidates.length) return [];
	const site = documentationSite(hosted, pages);
	if (!site || (homepage && site.origin !== homepage)) return [];

	const results = [];
	const groups = Map.groupBy(candidates, ({ file, hash }) => file + (hash ? '#' + hash : ''));
	for (const [pattern, links] of groups) {
		const { file, source, hash } = links[0];
		const [, stem] = apiFile.exec(file);
		if (['', ...documentExtensions, '.html'].some((ext) => !absent(content, stem + ext))) continue;
		results.push({
			hostedApi: true,
			pattern,
			url: site.base + stem + site.suffix + (hash ? '#' + hash : ''),
			occurrences: links.length,
			evidence: 'TypeDoc reference and ' + site.paths.size + ' matching HTTPS documentation paths',
			example: { source, file }
		});
	}
	return results;
}
