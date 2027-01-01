import { markdown, repairEvidence, repairPrefix, validRepair } from '../lib/reader-project.js';

export { validRepair } from '../lib/reader-project.js';

export function repairable(url) {
	const path = url.split(/[?#]/, 1)[0].replace(/\/$/, '');
	return repairPrefix(path + '/');
}

// Index complete suffixes of actual reader routes. An edition can have
// its own copy of a page. Only favor it when the referring pages agree.
function destinations(pages, resolve) {
	const index = new Map();
	for (const page of pages) {
		const stem = page.path.replace(markdown, '');
		const aliases = [page.path, stem, stem.replace(/\/(?:index|readme)$/i, '')];
		for (const alias of new Set(aliases)) {
			if (resolve(alias) !== page) continue;
			for (const { index: i } of ('/' + alias).matchAll(/\//g)) {
				const to = '/' + alias.slice(0, i);
				const suffix = alias.slice(i);
				if (!index.has(suffix)) index.set(suffix, new Map());
				index.get(suffix).set(to, page);
			}
		}
	}
	return index;
}

function candidate(index, path, links, resolve) {
	// Prefer the longest matching suffix. Never use a shorter one to
	// disambiguate a conflict between two versions of the same manual.
	for (let i = path.indexOf('/', 1); i !== -1; i = path.indexOf('/', i + 1)) {
		const from = path.slice(0, i + 1);
		const suffix = path.slice(i + 1);
		const choices = index.get(suffix) ?? index.get(suffix.replace(/\.html?$/i, ''));
		if (!choices) continue;
		const options = [...choices.keys()];
		const owners = options.filter(
			(to) => to !== '/' && links.some(({ source }) => source.startsWith(to.slice(1)))
		);
		const targets = owners.length ? owners : options;
		if (targets.length !== 1) return;
		const [to] = targets;
		const page = choices.get(to);
		// Check the complete new URL too. An excluded name.html.md can
		// take priority over a selected name.md for the same HTML alias.
		if (validRepair({ from, to }) && resolve(to.slice(1) + suffix) === page)
			return { from, to, page };
		return;
	}
}

// Run after collecting heading IDs. Suggestions and approved rules go
// through the same checks, including on a refresh or a change of selection.
export async function reviewRepairs(pages, pending, rules, resolve) {
	const groups = new Map();
	const missing = new Map();
	function group(from, to) {
		const key = from + ' ' + to;
		if (!groups.has(key))
			groups.set(key, {
				from,
				to,
				count: 0,
				paths: new Set(),
				destinations: new Set(),
				matches: new Map(),
				links: []
			});
		return groups.get(key);
	}
	for (const rule of rules) {
		if (!rule) continue;
		const { evidence, ...pair } = rule;
		if (validRepair(pair)) group(pair.from, pair.to).approval = { evidence };
	}
	if (pending.length) {
		const index = destinations(pages, resolve);
		for (const [path, links] of Map.groupBy(pending, (link) => link.path)) {
			const match = candidate(index, path, links, resolve);
			const item = match && group(match.from, match.to);
			if (!item?.approval) {
				for (let i = path.indexOf('/', 1); i !== -1; i = path.indexOf('/', i + 1)) {
					const from = path.slice(0, i + 1);
					missing.set(from, (missing.get(from) ?? 0) + 1);
				}
			}
			if (!match) continue;
			const { page } = match;
			for (const link of links) {
				if (link.hash && !page.headings.has(link.hash)) continue;
				if (item.approval) item.links.push({ link, page });
				item.count++;
				item.paths.add(path);
				item.destinations.add(page.path);
				const hash = /^[\p{L}\p{M}\p{N}_.-]{1,128}$/u.test(link.hash) ? '#' + link.hash : '';
				const before = path + hash;
				const key = link.source + '\n' + before;
				if (!item.matches.has(key))
					item.matches.set(key, { source: link.source, before, after: page.path + hash, count: 0 });
				item.matches.get(key).count++;
			}
		}
	}
	const suggested = [];
	const applied = [];
	const approvals = [];
	for (const {
		from,
		to,
		approval,
		count,
		paths,
		destinations,
		matches,
		links
	} of groups.values()) {
		// Require two distinct pages and coverage of at least half the missing
		// paths. A few matching filenames in a missing sibling manual are weak
		// evidence, even when those links appear hundreds of times.
		if (!approval && (destinations.size < 2 || paths.size * 2 < missing.get(from))) continue;
		const rule = {
			from,
			to,
			count,
			pages: destinations.size,
			matches: [...matches.values()]
		};
		if (!approval) {
			suggested.push(rule);
			continue;
		}
		// Only a new decision can establish evidence. A failed
		// comparison keeps the original proof through saves and re-exports.
		// The public report may withhold a filename or a complex fragment.
		// Hash the actual paths and anchors without exposing them in the report.
		const occurrences = new Map();
		for (const { link, page } of links) {
			const hash = link.hash ? '#' + link.hash : '';
			const source = link.sourcePath;
			const before = link.path + hash;
			const after = page.path + hash;
			const key = JSON.stringify([source, before, after]);
			if (!occurrences.has(key)) occurrences.set(key, { source, before, after, count: 0 });
			occurrences.get(key).count++;
		}
		const evidence = await repairEvidence({ from, to, matches: [...occurrences.values()] });
		const stored = approval.evidence === undefined ? evidence : approval.evidence;
		approvals.push({ from, to, evidence: stored });
		if (approval.evidence !== undefined && (!evidence || stored !== evidence)) {
			suggested.push({ ...rule, stale: true });
			continue;
		}
		for (const { link, page } of links) link.linked = page;
		applied.push(rule);
	}
	suggested.sort((a, b) => b.count - a.count);
	return { suggested, applied, approvals };
}
