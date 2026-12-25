import { createSearch } from '../src/lib/search.js';
import { sourceOf } from './compile-docs.mjs';

// Markdown text and filenames are untrusted terminal input.
export const line = (value) => value.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ');

export function count(amount, noun) {
	return amount + ' ' + noun + (amount === 1 ? '' : 's');
}

function printLinks(links, start) {
	for (const [i, { id, source, kind, severity, label, url, occurrences }] of links.entries()) {
		const number = start === undefined ? '' : start + i + 1 + '. ';
		const text = label ? ' “' + label + '”' : '';
		const repeated = occurrences > 1 ? ' (' + occurrences + ' uses)' : '';
		console.log(
			line(`  ${number}[${id}] ${severity} · ${source} · ${kind}${text} → ${url}${repeated}`)
		);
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
		.map(({ setting, id, to }) =>
			setting === 'linkRepairs'
				? "--repair-link '" + id + '=' + to.replaceAll("'", "'\\''") + "'"
				: '--accept-repair ' + id
		)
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

async function chooseDestination(rl, link, manifest, search, accept) {
	printLinks([link]);
	let results = [];
	if (link.kind === 'heading') {
		const page = manifest.pages.find((page) => sourceOf(page) === link.target);
		console.log(line('Headings in ' + link.target));
		results = page.headings.map(({ title, id }) => ({ title, to: '#' + encodeURIComponent(id) }));
	} else if (link.kind === 'link') {
		// The broken label itself matches the article that contains it.
		// Only include that article when the reader explicitly searches.
		const source = manifest.pages.find((page) => sourceOf(page) === link.source);
		results = search(link.label || link.url, source.route);
	}
	const image = link.kind === 'image';
	let start = 0;
	for (;;) {
		for (const [i, { title, to }] of results.slice(start, start + size).entries())
			console.log(line('  ' + (start + i + 1) + '. ' + title + ' → ' + to));
		const hint = image
			? 'Image path'
			: 'Number, ?search, Markdown path' + (link.target ? ', #id' : '');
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
		const to = /^\d+$/.test(answer) ? results[Number(answer) - 1]?.to : answer;
		if (!to) {
			console.log('Choose a listed destination number.');
			continue;
		}
		try {
			const next = await accept(link.id + '=' + to);
			console.log(line('Selected ' + to + (/^https:\/\//i.test(to) ? ' (unverified)' : '')));
			return next;
		} catch (error) {
			if (!error.message.startsWith('Invalid linkRepairs')) throw error;
			console.log(line(error.message) + ' Try again or press Enter to skip.');
		}
	}
}

export async function guideLinks(rl, plan, manifest, recheck) {
	let find;
	function search(query, excludeRoute) {
		find ??= createSearch(manifest.searchIndex);
		return find(query)
			.filter(({ entry }) => entry.route !== excludeRoute)
			.map(({ entry, heading, route }) => ({
				title: heading && heading !== entry.title ? entry.title + ' › ' + heading : entry.title,
				to: route
			}));
	}

	const selections = [];
	let start = 0;
	while (plan.unresolvedLinks.length) {
		const links = plan.unresolvedLinks;
		console.log('\nIndividual links and images (' + links.length + ' remaining)');
		printLinks(links.slice(start, start + size), start);
		const answer = (
			await rl.question('Link number or ID (' + navigation(links) + 'Enter to finish): ')
		).trim();
		if (!answer) break;
		if (links.length > size && /^[np]$/.test(answer)) {
			start = move(links, start, answer);
			continue;
		}
		const link =
			links.find(({ id }) => id === answer) ??
			(/^[1-9]\d*$/.test(answer) ? links[answer - 1] : undefined);
		if (!link) {
			console.log('Choose a listed link number or ID.');
			continue;
		}
		const next = await chooseDestination(rl, link, manifest, search, async (choice) => {
			const checked = await recheck([...selections, choice]);
			selections.push(choice);
			return checked;
		});
		if (next) {
			plan = next;
			console.log(
				`Validation now finds ${count(plan.errors.length, 'error')} and ${count(plan.warnings.length, 'warning')}.`
			);
			if (start >= plan.unresolvedLinks.length) start = Math.max(0, start - size);
		}
	}
	return plan;
}
