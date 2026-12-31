// Rank entry points without changing sidebar order, URLs or the search index.
// Match whole names so "installing plugins" doesn't outrank a project's intro.
function priority(name) {
	const key = name
		.split(/[|–—]/, 1)[0]
		.normalize('NFKD')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]/gu, '');
	if (/^(gettingstarted|getstarted|quickstart|quickstartguide|ersteschritte|zaciname)$/.test(key))
		return 6;
	if (/^(introduction|intro|welcome|start|home|einfuhrung|uvod)$/.test(key)) return 5;
	if (/^(firststeps|gettingstartedguide|setup|schnellstart)$/.test(key)) return 5;
	if (/^(overview|basics|tour|installation|install|uberblick|prehled|instalace)$/.test(key))
		return 4;
	if (/^(guide|userguide|tutorial|usage|summary|handbuch|prirucka)$/.test(key)) return 3;
	if (/^(examples|concepts|terminology|configuration|features|tutorials|guides)$/.test(key))
		return 2;
	return 0;
}

function rank({ page, source }) {
	const name = source
		.split('/')
		.pop()
		.replace(/\.(?:mdx?|markdown)$/i, '')
		.replace(/^\d+[ ._-]+/, '');
	const depth = page.breadcrumb.length - 1;
	const topic = Math.max(
		priority(page.title),
		priority(name),
		priority(page.breadcrumb.at(-1).slug)
	);
	const path = page.slugPath.slice(page.edition.length);
	const secondary =
		/\b(deprecated|legacy|migration|migrations|upgrading|upgrade|changelog|releases?|archives?|advanced|faq|troubleshooting|blog|news|errors?|comparison|sponsors?|contributing)\b/i.test(
			path + ' ' + page.title
		);
	// A root introduction is preferable to a quick start for a specific
	// subsystem. Conventional guide sections are project-wide entry points.
	const guide = /^(guides?|introduction|tutorials?|getting-started|learn)$/.test(
		page.breadcrumb[0].slug
	);
	return topic * 10 - depth * 3 - (depth && !guide ? 10 : 0) - (secondary ? 80 : 0);
}

function recommendations(ranked) {
	// Repeated titles like "Introduction" are common across sections.
	// Prefer varied titles, and bound the payload even for large sites.
	const titles = new Set();
	const links = [];
	const rest = [];
	for (const { page } of ranked) {
		const title = page.title.toLowerCase();
		if (titles.has(title)) rest.push(page);
		else {
			titles.add(title);
			links.push(page);
			if (links.length === 7) break;
		}
	}
	return links.concat(rest.slice(0, 7 - links.length)).map((page, index) => ({
		route: page.route,
		title: page.title,
		...(index === 0
			? { description: page.description }
			: { section: page.breadcrumb.at(-2)?.title })
	}));
}

export function planHomepage(candidates, edition, config) {
	const { homepage, site } = config;
	const root = candidates.find(({ page }) => page.slugPath === edition.prefix);
	const start = !edition.prefix ? homepage?.startPage : undefined;
	const preferred = candidates.find(({ source }) => source === start);
	if (start !== undefined && !preferred?.visible)
		throw new Error(
			'homepage.startPage must name a non-empty published Markdown file in the default edition: ' +
				start
		);
	if (root?.visible) return { firstPageRoute: preferred?.page.route ?? root.page.route };

	const articles = candidates.filter(
		(item) =>
			item !== root &&
			item.visible &&
			(item === preferred || item.page.route !== edition.summaryRoute)
	);
	// A numeric prefix or explicit order on the first item is an author's
	// choice. Otherwise break equal scores with the existing navigation order.
	const first = articles[0];
	const pinned = preferred ?? (first?.ordered ? first : undefined);
	const ranked = articles.map((item) => ({
		page: item.page,
		score: item === pinned ? Infinity : rank(item)
	}));
	ranked.sort((a, b) => b.score - a.score);
	const firstPageRoute = (ranked[0] ?? candidates[0]).page.route;
	// A missing index has no Markdown source. Keep it out of the manifest's
	// page list and let the existing root route serve the overview.
	if (!root) {
		if (edition.prefix) return { firstPageRoute };
		const custom = homepage && Object.keys(homepage).some((key) => key !== 'startPage');
		if (homepage?.useFirstPage || (!custom && candidates.length === 1))
			return { firstPageRoute, useFirstPage: true };
		if (custom) return { firstPageRoute };
	}

	const name = /^(docs|documentation|content)$/i.test(site?.name) ? undefined : site?.name;
	return {
		firstPageRoute,
		overview: {
			route: root?.page.route ?? '/',
			title: root?.page.frontmatter.title || root?.fallbackTitle || name,
			description: root?.page.description || root?.subtitle || site?.description,
			links: recommendations(ranked)
		}
	};
}
