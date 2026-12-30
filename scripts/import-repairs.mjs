import { hash } from 'node:crypto';
import { imageSource, resolveImageRoot } from './compile-docs.mjs';
import { actions, repeatsDestination, similarHeading } from './link-suggestions.mjs';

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

// Bind the selection to the proposed setting, never its position in a list.
function suggestion(setting, from, to, occurrences, source, evidence, scope) {
	const identity = [setting, from, to];
	if (scope) identity.push(scope);
	const id = hash('sha256', JSON.stringify(identity)).slice(0, 12);
	return { id, setting, from, to, occurrences, source, evidence };
}

export function suggestUrlPrefixes(missing, conflicts) {
	const groups = new Map();
	for (const link of missing) {
		const { source, url, file, prefixMatches, canRepair, severity } = link;
		if (!canRepair || !prefixMatches) continue;
		for (const { from, to, target, route, fragment } of prefixMatches) {
			const key = JSON.stringify([from, to]);
			if (!groups.has(key))
				groups.set(key, {
					from,
					to,
					pages: new Set(),
					matches: new Map(),
					scope: [],
					local: true
				});
			const group = groups.get(key);
			// A saved rule would also rewrite the conflicting link. Withhold
			// the entire proposal, even when other pages establish the prefix.
			if (
				(source === target && !fragment && from !== '/' + file + '/') ||
				repeatsDestination(link, route, fragment)
			)
				group.conflict = true;
			const { pages, matches, scope } = group;
			// A landing can benefit from an established rule, never establish it.
			if (from !== '/' + file + '/') pages.add(target);
			if (!source.startsWith(to.slice(1))) group.local = false;
			if (!matches.has(url)) matches.set(url, { url, target, fragment, source, occurrences: 0 });
			matches.get(url).occurrences++;
			scope.push(JSON.stringify([source, url, target, fragment, severity]));
		}
	}
	const candidates = [...groups.values()].filter((group) => group.pages.size >= 2);
	const suggestions = [];
	for (const candidate of candidates) {
		if (candidate.conflict || conflicts?.has(candidate.from)) continue;
		const { from, to, pages, matches, scope } = candidate;
		// Copies of a manual can share most paths. Prefer a substitution
		// only when all its references come from that tree. Never decide
		// between editions by name, number of links or traversal order.
		if (
			candidates.some(
				(other) =>
					other !== candidate &&
					(other.from.startsWith(from) || from.startsWith(other.from)) &&
					(to === '/' || other.to === '/' || !candidate.local || other.local)
			)
		)
			continue;
		const examples = [...matches.values()];
		const evidence =
			pages.size +
			' distinct published pages match after ' +
			(to === '/' ? 'removing this prefix' : 'replacing this prefix with ' + to);
		const repair = suggestion(
			'urlPrefixes',
			from,
			to,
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
			evidence:
				!group && first.suggestion?.to === to
					? first.suggestion.evidence
					: /^https:\/\//i.test(to)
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
