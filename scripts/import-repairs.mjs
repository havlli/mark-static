import { hash } from 'node:crypto';
import { imageSource, resolveImageRoot } from './compile-docs.mjs';

const actions = {
	url: 'Correct the URL or put example text in a code span.',
	id: 'Use a stable anchor without malformed percent escapes and update links to it.',
	heading: 'Check the section name on the destination page or map the old ID in fragmentAliases.',
	anchor:
		'Check the matching definition or ID in the source. Restore the missing anchor with a standalone {#id} line.',
	link: 'Restore the missing pages or map confirmed hosted destinations in externalLinks.',
	image: 'Restore the images or set imageRoot for root-relative URLs.',
	template:
		'Generate the Markdown with resolved template URLs or replace these expressions with links.',
	repository: 'Set site.repositoryUrl and site.repositoryPath to keep source links.',
	include:
		'Check include paths and ranges. Restore examples or map trusted folders in includeRoots.',
	'empty-article':
		'Check for stripped components or missing generated content. Add visible Markdown.',
	'api-reference':
		'Provide matching Python source with --repository or pythonPackages, or use --generated-docs with rendered Markdown.',
	'api-limit':
		'Select fewer members or split the reference across pages. For oversized source files, supply rendered Markdown with --generated-docs.',
	'api-cross-reference':
		'Check the qualified name, publish a unique declaration in this edition or use an explicit Markdown link in the guide.',
	'api-option':
		'Use a boolean for show_submodules and a boolean or list of names for inherited_members. Check local base classes or import rendered Markdown with --generated-docs.',
	'api-directive': 'Move the directive to a Markdown block or put literal examples in code.',
	'api-fence': 'Check for a missing closing fence before the API directive.',
	'template-call': 'Expand templates before importing or put literal examples in code.',
	'mdx-import': 'Convert component imports and their content to static Markdown.',
	title: 'Add a page title, an H1 or a fallbackTitles entry.',
	duplicate: 'Give sibling headings distinct titles.',
	alt: 'Describe the image in Markdown or add a fallbackImageAlts entry.',
	alias: 'Check that the fragmentAliases entry points to a published heading.'
};

// A definition or inline ID can be lost when rendering another generator's
// syntax. Use the source only to veto a guess, never to validate a target.
export function sourceAnchors({ fragments, pages }) {
	const anchors = new Set();
	for (const target of new Set(fragments.map((link) => link.target))) {
		const { body } = pages.get(target);
		const add = (id) => anchors.add(target + '#' + id.toLowerCase());
		for (const [, id] of body.matchAll(/^ *`([\w.:-]+)` *\r?\n *: /gm)) add(id);
		for (const [, id] of body.matchAll(/<[^<>]+?\sid\s*=\s*["']([\w.:-]+)["']/gi)) add(id);
		for (const line of body.split('\n')) {
			if (/^ *#/.test(line)) continue;
			for (const [, id] of line.matchAll(/\{ *#([\w.:-]+) *\}/g)) add(id);
		}
	}
	return anchors;
}

function groupTarget(kind, target) {
	if (kind !== 'link' && kind !== 'image') return target;
	// Directory mounts can fix many URLs at once. Keep individual root
	// files separate and use resolved paths, never the literal link text.
	return target.match(/^(?:\.\.\/)*(?!\.\.\/)[^/]+\//)?.[0] ?? target;
}

export function groupIssues(diagnostics, anchors) {
	const groups = new Map();
	for (const { severity, kind: type, message, source, target, hash } of diagnostics) {
		let kind = type;
		if (type === 'heading' && anchors.has(target + '#' + hash.toLowerCase())) kind = 'anchor';
		if ((type === 'link' || type === 'image') && /\{[{%][^{}]*[%}]\}/.test(target))
			kind = 'template';
		const destination = kind === 'template' ? undefined : groupTarget(kind, target);
		const key = JSON.stringify([severity, kind, destination]);
		if (!groups.has(key))
			groups.set(key, {
				severity,
				kind,
				target: destination,
				count: 0,
				sources: new Set(),
				examples: [],
				action: actions[kind]
			});
		const group = groups.get(key);
		group.count++;
		if (group.examples.length < 3 && !group.sources.has(source)) group.examples.push(message);
		if (source) group.sources.add(source);
	}
	return [...groups.values()]
		.map(({ sources, ...group }) => ({ ...group, files: sources.size }))
		.sort((a, b) => a.severity.localeCompare(b.severity) || b.count - a.count);
}

// Compare adjacent letter pairs across punctuation and word boundaries.
// A label can corroborate an old fragment, never select a heading by itself.
function pairs(value) {
	const letters = Array.from(
		value
			.normalize()
			.toLowerCase()
			.replace(/[^\p{L}\p{M}\p{N}]/gu, '')
	);
	const result = new Set();
	for (let i = 1; i < letters.length; i++) result.add(letters[i - 1] + letters[i]);
	return result;
}

function similarity(a, b) {
	let common = 0;
	for (const pair of a) if (b.has(pair)) common++;
	return (2 * common) / (a.size + b.size);
}

function similarHeading(links) {
	const { hash, headings } = links[0];
	if (hash.length > 160 || !/^[\p{L}\p{M}\p{N}._ -]+$/u.test(hash)) return;
	const fragment = pairs(hash);
	if (fragment.size < 5) return;
	const labels = [...new Set(links.map(({ label }) => label))].map(pairs);
	const numbers = (text) => text.match(/\d+/g)?.join(' ');
	let best,
		score = 0,
		runnerUp = 0;
	for (const heading of headings) {
		if (heading.title.length > 160 || numbers(heading.title) !== numbers(hash)) continue;
		const title = pairs(heading.title);
		const match = similarity(fragment, title);
		if (match > score) {
			runnerUp = score;
			score = match;
			best = heading;
		} else runnerUp = Math.max(runnerUp, match);
	}
	if (score < 0.7 || score - runnerUp < 0.1) return;
	const title = pairs(best.title);
	if (labels.every((label) => similarity(label, title) >= 0.5)) return best;
}

// Bind the selection to the proposed setting, never its position in a list.
function suggestion(setting, from, to, occurrences, source, evidence, scope) {
	const identity = [setting, from, to];
	if (scope) identity.push(scope);
	const id = hash('sha256', JSON.stringify(identity)).slice(0, 12);
	return { id, setting, from, to, occurrences, source, evidence };
}

export function suggestUrlPrefixes(missing) {
	const groups = new Map();
	for (const { source, url, file, prefixMatches, canRepair, severity } of missing) {
		if (!canRepair || !prefixMatches) continue;
		for (const { from, target, fragment } of prefixMatches) {
			if (!groups.has(from)) groups.set(from, { pages: new Set(), matches: new Map(), scope: [] });
			const { pages, matches, scope } = groups.get(from);
			// A site root can point to the homepage under any prefix. It
			// contributes to the count only after other pages confirm the rule.
			if (from !== '/' + file + '/') pages.add(target);
			if (!matches.has(url)) matches.set(url, { url, target, fragment, source, occurrences: 0 });
			matches.get(url).occurrences++;
			scope.push(JSON.stringify([source, url, target, fragment, severity]));
		}
	}
	const candidates = [...groups].filter(([, group]) => group.pages.size >= 2);
	const suggestions = [];
	for (const [from, { pages, matches, scope }] of candidates) {
		// If stripping different numbers of segments is equally plausible,
		// leave both interpretations for individual or grouped review.
		if (
			candidates.some(
				([other]) => other !== from && (other.startsWith(from) || from.startsWith(other))
			)
		)
			continue;
		const examples = [...matches.values()];
		const evidence = pages.size + ' distinct published pages match after removing this prefix';
		const repair = suggestion(
			'urlPrefixes',
			from,
			'/',
			scope.length,
			examples[0].source,
			evidence,
			scope.sort()
		);
		suggestions.push({ ...repair, matches: examples });
	}
	return suggestions;
}

export function suggestRepairs(content, { fragments, images, prefixes }, external, roots, anchors) {
	const suggestions = [
		...prefixes,
		...external.map(({ pattern, url, occurrences, example, evidence }) =>
			suggestion('externalLinks', pattern, url, occurrences, example.source, evidence)
		)
	];
	const hosted = new Set(external.map(({ pattern }) => pattern));
	const groups = Map.groupBy(fragments, ({ target, hash }) => target + '#' + hash);
	for (const [from, links] of groups) {
		const { target, hash } = links[0];
		if (anchors.has(target + '#' + hash.toLowerCase())) continue;
		// An alias would take precedence over a hosted legacy reference.
		if (
			links.some(({ target, file, hash }) => target.includes('#') || hosted.has(file + '#' + hash))
		)
			continue;
		const heading = similarHeading(links);
		if (heading)
			suggestions.push(
				suggestion(
					'fragmentAliases',
					from,
					'#' + heading.id,
					links.length,
					links[0].source,
					'Fragment and link text resemble “' + heading.title + '” on the same page'
				)
			);
	}
	if (roots.length > 1) {
		for (const dir of roots) {
			const root = resolveImageRoot(content, dir);
			const matches = images.filter(
				({ absolute, asset }) => absolute && imageSource(content, root, asset)
			);
			if (matches.length)
				suggestions.push(
					suggestion(
						'imageRoot',
						null,
						dir,
						matches.length,
						matches[0].source,
						'Contains ' + matches[0].asset + '. Choose only one image directory'
					)
				);
		}
	}
	return suggestions.sort((a, b) => b.occurrences - a.occurrences);
}

export function applyRepairs(config, suggestions, ids, acceptExternalLinks) {
	const selected = new Set(ids);
	const available = new Set(suggestions.map(({ id }) => id));
	for (const id of selected) {
		if (!available.has(id))
			throw new Error(
				'Unknown or stale repair ID ' + JSON.stringify(id) + '. Run import --guide again.'
			);
	}
	const applied = [],
		remaining = [];
	for (const item of suggestions) {
		const { id, setting, from, to } = item;
		if (!selected.has(id) && !(acceptExternalLinks && setting === 'externalLinks')) {
			remaining.push(item);
			continue;
		}
		if (setting === 'imageRoot') {
			if (config.imageRoot) throw new Error('Choose only one imageRoot repair.');
			config.imageRoot = to;
		} else {
			(config[setting] ??= {})[from] = to;
		}
		applied.push(item);
	}
	return {
		appliedRepairs: applied,
		repairSuggestions: remaining.filter(
			({ setting }) => setting !== 'imageRoot' || !config.imageRoot
		)
	};
}

// Keep separate articles, fragments and queries independent. A reference
// definition used several times in one article needs only one decision.
export function individualLinks(resources) {
	const links = new Map();
	for (const { source, url, kind, severity, label, target, canRepair } of resources) {
		if (!canRepair) continue;
		const key = JSON.stringify([source, kind, url, target]);
		if (!links.has(key)) {
			links.set(key, {
				id: hash('sha256', key).slice(0, 12),
				source,
				kind: kind === 'repository' ? 'link' : kind,
				url,
				label,
				target,
				severity,
				occurrences: 0
			});
		}
		links.get(key).occurrences++;
	}
	return [...links.values()].sort(
		(a, b) => a.severity.localeCompare(b.severity) || b.occurrences - a.occurrences
	);
}

// The compiler knows which published page a missing heading belongs to.
// Otherwise only an exact root-relative URL is independent of the source.
export function linkRepairGroups(links) {
	const buckets = new Map();
	for (const link of links) {
		const { kind, target, url } = link;
		let suffix = url;
		if (kind === 'heading') suffix = url.slice(url.search(/[?#]/));
		else if (!url.startsWith('/') || url.startsWith('//')) continue;
		const key = JSON.stringify([kind, target, suffix]);
		if (!buckets.has(key)) buckets.set(key, { destination: (target ?? '') + suffix, members: [] });
		buckets.get(key).members.push(link);
	}
	const groups = [];
	for (const { destination, members } of buckets.values()) {
		if (members.length < 2) continue;
		// Bind replay to the reviewed scope, independent of discovery order.
		const scope = members
			.map(({ id, severity, occurrences }) => [id, severity, occurrences])
			.sort();
		let errors = 0,
			warnings = 0;
		for (const link of members) {
			if (link.severity === 'error') errors += link.occurrences;
			else warnings += link.occurrences;
		}
		groups.push({
			id: hash('sha256', JSON.stringify(scope)).slice(0, 12),
			kind: members[0].kind,
			destination,
			linkIds: members.map(({ id }) => id),
			files: new Set(members.map(({ source }) => source)).size,
			occurrences: errors + warnings,
			errors,
			warnings
		});
	}
	return groups.sort(
		(a, b) => b.errors - a.errors || b.warnings - a.warnings || a.id.localeCompare(b.id)
	);
}

function selectionParts(value, flag) {
	const match = /^([a-f0-9]{12})=(.+)$/s.exec(value);
	if (!match) throw new Error('Use ' + flag + ' ID=destination. Run import --guide for IDs.');
	return match.slice(1);
}

export function applyLinkRepairs(config, links, selections, groupSelections = []) {
	const available = new Map(links.map((link) => [link.id, link]));
	const applied = [];
	function apply(ids, to, group) {
		const first = available.get(ids[0]);
		for (const id of ids) {
			const { source, kind, url: from } = available.get(id);
			(config.linkRepairs ??= []).push({ source, kind, from, to });
			available.delete(id);
		}
		applied.push({
			id: group?.id ?? first.id,
			setting: 'linkRepairs',
			source: first.source,
			kind: first.kind,
			from: group?.destination ?? first.url,
			to,
			occurrences: group?.occurrences ?? first.occurrences,
			...(group && { linkIds: ids, files: group.files }),
			evidence: /^https:\/\//i.test(to)
				? 'User-selected HTTPS destination (unverified)'
				: 'User-selected local destination'
		});
	}

	// Individual exceptions come first. A group reviewed after fixing one
	// member must replay against precisely the remaining set of links.
	for (const selection of selections) {
		const [id, to] = selectionParts(selection, '--repair-link');
		if (!available.has(id))
			throw new Error('Unknown, stale or duplicate link ID ' + id + '. Run import --guide again.');
		apply([id], to);
	}
	if (groupSelections.length) {
		const groups = new Map(linkRepairGroups(available.values()).map((group) => [group.id, group]));
		for (const selection of groupSelections) {
			const [id, to] = selectionParts(selection, '--repair-group');
			const group = groups.get(id);
			if (!group)
				throw new Error(
					'Unknown, stale or duplicate group ID ' + id + '. Run import --guide again.'
				);
			groups.delete(id);
			apply(group.linkIds, to, group);
		}
	}
	return applied;
}
