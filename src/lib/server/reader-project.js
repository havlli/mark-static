import { lstatSync, statSync } from 'node:fs';
import path from 'node:path';
import { sourceOf } from '../../../scripts/compile-docs.mjs';
import { publicEntry } from '../../../scripts/content-paths.mjs';
import { maxMetadata, projectFile, projectSettings, repairEvidence } from '../reader-project.js';
import { readReport } from './import-report.js';

// Only the selected root can opt in. Never search ancestors or interpret
// prefix (the reader's original folder) as a path on this machine.
export function readReaderProject(root) {
	if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) return;
	const file = path.join(root, projectFile);
	const stat = lstatSync(file, { throwIfNoEntry: false });
	if (!stat) return;
	const content = path.join(root, 'project');
	if (!lstatSync(content, { throwIfNoEntry: false })?.isDirectory())
		throw new Error('Expected a project/ folder without symlinks beside ' + projectFile + '.');
	let settings;
	if (stat.isFile() && stat.size <= maxMetadata) {
		try {
			settings = projectSettings(readReport(file), (name) => publicEntry(content, name)?.isFile());
		} catch {
			// Do not echo arbitrary JSON, credentials or filenames from an invalid project.
		}
	}
	if (!settings)
		throw new Error(
			'Invalid mark-static project settings. Import the Markdown folder directly to ignore them.'
		);
	return { ...settings, content };
}

// A CLI proposal groups URLs across files for display. Reconstruct the
// source-specific occurrences from the compiler, including repeated links.
function matchingLinks({ from, to }, missing) {
	const matches = new Map();
	for (const { source, url, hash, canRepair, prefixMatches } of missing) {
		if (!canRepair) continue;
		const match = prefixMatches?.find((item) => item.from === from && item.to === to);
		if (!match) continue;
		const before = url.split(/[?#]/, 1)[0].replace(/\/$/, '') + (hash ? '#' + hash : '');
		const after = match.target + (match.fragment ? '#' + match.fragment : '');
		const key = JSON.stringify([source, before, after]);
		if (!matches.has(key)) matches.set(key, { source, before, after, count: 0 });
		matches.get(key).count++;
	}
	return [...matches.values()];
}

// The CLI can already resolve some root-relative URLs (notably /docs/).
// Report those separately only when the rendered routes point to the
// expected local files. This check can never create a new setting.
function alreadyResolved({ from, to }, { pages, manifest, missing, fragments }) {
	if (
		missing.some(({ url }) => url.startsWith(from)) ||
		fragments.some(({ url }) => url.startsWith(from))
	)
		return 0;
	const routes = new Map(manifest.pages.map((page) => [page.route, sourceOf(page)]));
	let count = 0;
	for (const { resources } of pages.values()) {
		for (const { key, url, attribs } of resources) {
			if (key !== 'href' || !url.startsWith(from)) continue;
			const target = routes.get(attribs.href?.split(/[?#]/, 1)[0]);
			if (!target) return 0;
			const suffix = url.slice(from.length).split(/[?#]/, 1)[0].replace(/\/$/, '');
			const name = to.slice(1) + suffix;
			const stem = target.replace(/\.(md|markdown)$/i, '');
			const clean = name.replace(/\.html?$/i, '');
			if (
				name !== target &&
				clean !== stem &&
				clean !== stem.replace(/(?:^|\/)(index|readme)$/i, '')
			)
				return 0;
			count++;
		}
	}
	return count;
}

export async function readerApprovals(project, compiled) {
	const { prefixes, missing } = compiled;
	const { version, prefix, legacy, repairs } = project;
	const applied = [],
		resolved = [],
		stale = [];
	for (const { from, to, evidence } of repairs) {
		// Old exports only saved the pair. Even then, require a unique,
		// currently safe CLI proposal, never a setting supplied by the file.
		const choices = prefixes.filter((item) => item.from === from);
		const proposal = choices.length === 1 && choices[0].to === to && choices[0];
		if (!proposal) {
			const occurrences = alreadyResolved({ from, to }, compiled);
			if (occurrences) resolved.push({ from, to, occurrences });
			else stale.push({ from, to, reason: 'No matching CLI proposal. Check the current links.' });
			continue;
		}
		if (version === 2) {
			const matches = matchingLinks(proposal, missing);
			if (!evidence || evidence !== (await repairEvidence({ from, to, matches }))) {
				stale.push({
					from,
					to,
					reason: 'The current link matches differ from the exported review.'
				});
				continue;
			}
		}
		applied.push({ from, to, id: proposal.id, occurrences: proposal.occurrences });
	}
	return { version, prefix, legacyBookmarks: legacy.size, applied, resolved, stale };
}
