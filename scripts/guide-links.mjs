import { createSearch } from '../src/lib/search.js';
import { sourceOf } from './compile-docs.mjs';

// Markdown text and filenames are untrusted terminal input.
export const line = (value) => value.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ');

export function count(amount, noun) {
	return amount + ' ' + noun + (amount === 1 ? '' : 's');
}

function printLinks(links, start) {
	for (const [
		i,
		{ id, source, kind, severity, label, url, occurrences, suggestion, action }
	] of links.entries()) {
		const number = start === undefined ? '' : start + i + 1 + '. ';
		const text = label ? ' “' + label + '”' : '';
		const repeated = occurrences > 1 ? ' (' + occurrences + ' uses)' : '';
		console.log(
			line(`  ${number}[${id}] ${severity} · ${source} · ${kind}${text} → ${url}${repeated}`)
		);
		if (suggestion)
			console.log(line('    Suggested ' + suggestion.to + ' · ' + suggestion.evidence));
		else if (action) console.log(line('    ' + action));
	}
}

function printGroup({ id, destination, kind, files, errors, warnings }, number) {
	const prefix = number ? number + '. ' : '';
	const totals = [errors && count(errors, 'error'), warnings && count(warnings, 'warning')]
		.filter(Boolean)
		.join(', ');
	console.log(
		line(`  ${prefix}[${id}] ${kind} · ${destination} (${totals} across ${count(files, 'file')})`)
	);
}

export function printLinkReport({ unresolvedLinks, linkRepairGroups }) {
	const remaining = new Map(unresolvedLinks.map((link) => [link.id, link]));
	if (linkRepairGroups.length) {
		console.log('\nShared destinations');
		for (const group of linkRepairGroups) {
			printGroup(group);
			printLinks(group.linkIds.map((id) => remaining.get(id)));
			for (const id of group.linkIds) remaining.delete(id);
		}
		console.log(
			'Use --repair-group ' + linkRepairGroups[0].id + '=destination to fix a whole group.'
		);
	}
	if (remaining.size) {
		console.log('\nIndividual links and images');
		printLinks([...remaining.values()]);
	}
	console.log(
		'Use --repair-link ' + unresolvedLinks[0].id + '=destination. Repeat for more links.'
	);
	console.log('Choose a Markdown path, a path with #anchor, an image path or an HTTPS URL.');
}

export function replayFlags(items) {
	return items
		.map(({ setting, id, to, linkIds }) => {
			if (setting !== 'linkRepairs') return '--accept-repair ' + id;
			const flag = linkIds ? '--repair-group' : '--repair-link';
			return flag + " '" + id + '=' + to.replaceAll("'", "'\\''") + "'";
		})
		.join(' ');
}

const size = 8;

function navigation(items) {
	return items.length > size ? 'n/p for next/previous, ' : '';
}

function move(items, start, answer) {
	if (answer === 'p') return Math.max(0, start - size);
	return start + size < items.length ? start + size : start;
}

async function chooseDestination(rl, members, manifest, search, accept) {
	const [link] = members;
	let results = [];
	if (link.kind === 'heading') {
		const page = manifest.pages.find((page) => sourceOf(page) === link.target);
		console.log(line('Headings in ' + link.target));
		results = page.headings.map(({ title, id }) => ({ title, to: '#' + encodeURIComponent(id) }));
	} else if (link.kind === 'link') {
		// Avoid suggesting any article just because it contains the broken
		// label. Explicit searches still cover the whole site.
		const sources = new Set(members.map(({ source }) => source));
		const routes = manifest.pages
			.filter((page) => sources.has(sourceOf(page)))
			.map((page) => page.route);
		results = search(link.label || link.url, new Set(routes));
	}
	const image = link.kind === 'image';
	const suggestion = members.length === 1 && link.suggestion;
	let start = 0;
	for (;;) {
		for (const [i, { title, to }] of results.slice(start, start + size).entries())
			console.log(line('  ' + (start + i + 1) + '. ' + title + ' → ' + to));
		const hint =
			(suggestion ? '! for suggested destination, ' : '') +
			(image ? 'Image path' : 'Number, ?search, Markdown path' + (link.target ? ', #id' : ''));
		const answer = (
			await rl.question(hint + ' or HTTPS URL (' + navigation(results) + 'Enter to skip): ')
		).trim();
		if (!answer) return;
		if (!image && answer.startsWith('?')) {
			results = search(answer.slice(1));
			start = 0;
			if (!results.length) console.log('No published pages matched. Try another search.');
			continue;
		}
		if (results.length > size && /^[np]$/.test(answer)) {
			start = move(results, start, answer);
			continue;
		}
		const to =
			answer === '!' && suggestion
				? suggestion.to
				: /^\d+$/.test(answer)
					? results[Number(answer) - 1]?.to
					: answer;
		if (!to) {
			console.log('Choose a listed destination number.');
			continue;
		}
		try {
			const next = await accept(to);
			console.log(line('Selected ' + to + (/^https:\/\//i.test(to) ? ' (unverified)' : '')));
			return next;
		} catch (error) {
			if (!error.message.startsWith('Invalid linkRepairs')) throw error;
			console.log(line(error.message) + ' Try again or press Enter to skip.');
		}
	}
}

async function chooseMembers(rl, group, links) {
	const byId = new Map(links.map((link) => [link.id, link]));
	const members = group.linkIds.map((id) => byId.get(id));
	printGroup(group);
	let start = 0;
	for (;;) {
		printLinks(members.slice(start, start + size), start);
		const answer = (
			await rl.question(
				`Type "all" for ${members.length} entries or choose numbers separated by spaces (${navigation(members)}Enter to skip): `
			)
		).trim();
		if (!answer) return;
		if (members.length > size && /^[np]$/.test(answer)) {
			start = move(members, start, answer);
			continue;
		}
		if (answer === 'all') return members;
		const numbers = new Set(answer.split(/[ ,]+/));
		if ([...numbers].every((n) => /^[1-9]\d*$/.test(n) && members[n - 1]))
			return members.filter((_, i) => numbers.has(String(i + 1)));
		console.log('Choose listed entry numbers or type all.');
	}
}

function addSelection(previous, item, members, to) {
	if (item.linkIds?.length === members.length)
		return { ...previous, groupRepairs: [...previous.groupRepairs, item.id + '=' + to] };
	// A subset must replay as individual IDs, even if a new article starts
	// using this URL between the dry run and the write.
	const choices = members.map(({ id }) => id + '=' + to);
	return { ...previous, linkRepairs: [...previous.linkRepairs, ...choices] };
}

export async function guideLinks(rl, plan, manifest, recheck) {
	let find;
	function search(query, excludeRoutes) {
		find ??= createSearch(manifest.searchIndex);
		return find(query)
			.filter(({ entry }) => !excludeRoutes?.has(entry.route))
			.map(({ entry, heading, route }) => ({
				title: heading && heading !== entry.title ? entry.title + ' › ' + heading : entry.title,
				to: route
			}));
	}

	let selections = { linkRepairs: [], groupRepairs: [] };
	let grouped = plan.linkRepairGroups.length > 0;
	let start = 0;
	while (plan.unresolvedLinks.length) {
		const { unresolvedLinks, linkRepairGroups } = plan;
		const items = grouped ? linkRepairGroups : unresolvedLinks;
		const page = items.slice(start, start + size);
		if (grouped) {
			const groupedLinks = items.reduce((sum, group) => sum + group.linkIds.length, 0);
			console.log(
				`\nShared destinations (${count(items.length, 'group')} covering ${groupedLinks} of ${unresolvedLinks.length} entries)`
			);
			page.forEach((group, i) => printGroup(group, start + i + 1));
		} else {
			console.log('\nIndividual links and images (' + items.length + ' remaining)');
			printLinks(page, start);
		}
		const toggle = grouped
			? 'i for individual links, '
			: linkRepairGroups.length
				? 'g for groups, '
				: '';
		const prompt = grouped ? 'Group' : 'Link';
		const answer = (
			await rl.question(
				prompt + ' number or ID (' + toggle + navigation(items) + 'Enter to finish): '
			)
		).trim();
		if (!answer) break;
		if (linkRepairGroups.length && answer === (grouped ? 'i' : 'g')) {
			grouped = !grouped;
			start = 0;
			continue;
		}
		if (items.length > size && /^[np]$/.test(answer)) {
			start = move(items, start, answer);
			continue;
		}
		const item =
			items.find(({ id }) => id === answer) ??
			(/^[1-9]\d*$/.test(answer) ? items[answer - 1] : undefined);
		if (!item) {
			console.log('Choose a listed ' + (grouped ? 'group' : 'link') + ' number or ID.');
			continue;
		}
		const members = grouped ? await chooseMembers(rl, item, unresolvedLinks) : [item];
		if (!members) continue;
		if (grouped) {
			const uses = members.reduce((sum, link) => sum + link.occurrences, 0);
			console.log(
				'Choosing one destination for ' +
					count(uses, item.kind === 'image' ? 'image' : 'link') +
					'.'
			);
		} else printLinks(members);
		const next = await chooseDestination(rl, members, manifest, search, async (to) => {
			const choices = addSelection(selections, item, members, to);
			const checked = await recheck(choices);
			selections = choices;
			return checked;
		});
		if (next) {
			plan = next;
			console.log(
				`Validation now finds ${count(plan.errors.length, 'error')} and ${count(plan.warnings.length, 'warning')}.`
			);
			if (grouped && !plan.linkRepairGroups.length) {
				grouped = false;
				start = 0;
			}
			const remaining = grouped ? plan.linkRepairGroups : plan.unresolvedLinks;
			if (start >= remaining.length) start = Math.max(0, start - size);
		}
	}
	return plan;
}
