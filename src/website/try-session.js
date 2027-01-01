import {
	initialScope,
	inspectFiles,
	readFiles,
	siteZip,
	snapshotFiles,
	fileBytes
} from './try-files.js';
import { dependencies } from './reader-dependencies.js';
import { needsReview } from './try-input.js';
import { compareDrafts, localDrafts, resolveDrafts, sourceText } from './try-refresh.js';
import { buildSite, legacyLinks, pageId } from './try-site.js';
import { githubFiles } from './try-github.js';
import { projectArchive, archiveSettings } from './try-archive.js';

async function reviewedFiles(collection, { folder, included, references }) {
	return Promise.all(
		[...included, ...references].map(async (path) => [
			path.slice(folder.length),
			collection.sources.get(path) ?? (await fileBytes(collection.images.get(path)))
		])
	);
}

async function manifest(files, { review, approvals, included, folder }, legacy) {
	if (!globalThis.crypto?.subtle) return;
	// Colons cannot appear in project paths. Reserve two non-file keys so
	// older saved destinations can still be compared by source bytes.
	const active = new Set(review.applied.filter((rule) => rule.count).map((rule) => rule.from));
	const encode = (rows) => new globalThis.TextEncoder().encode(JSON.stringify(rows.sort()));
	const bookmarks = included
		.map((name) => name.slice(folder.length))
		.filter((name) => legacy?.has(name))
		.map((name) => [name, legacy.get(name)]);
	files.push(
		[':bookmarks', encode(bookmarks)],
		[
			':repairs',
			encode(approvals.filter((rule) => active.has(rule.from)).map((rule) => rule.evidence))
		]
	);
	return Object.fromEntries(
		await Promise.all(
			files.map(async ([path, bytes]) => {
				const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
				return [path, Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')];
			})
		)
	);
}

// A refresh uses a separate session until the user accepts the comparison.
// Re-select only previously reviewed paths. Never substitute another manual.
function refreshScope(refresh, folder, paths) {
	const accepted = new Set(refresh.pages.map((path) => folder + path));
	const excluded = paths.filter((path) => !accepted.has(path));
	if (excluded.length === paths.length)
		throw new Error(
			'None of the selected pages were found. Check the original folder or open a separate project to review the new files.'
		);
	return excluded;
}

// One worker owns a project. No file handles, credentials or unreviewed
// sources cross into a saved project or its portable archive.
export function readerSession(css, script, githubSource = githubFiles, progress) {
	let index, collection, current, previous, origin, comparisons;
	let repairs = [],
		baseFolder = '',
		drafts = new Map();
	return async function handle(data) {
		let { files, folder = '', excluded = [], github, saved, legacy, refresh, edit } = data;
		try {
			if (data.save || data.archive) {
				const prefix = current.folder || collection.prefix;
				if (data.archive)
					return {
						archive: await projectArchive(await reviewedFiles(collection, current), {
							prefix,
							legacy: previous,
							edited: [...drafts.keys()],
							imagePaths: current.imagePaths,
							repairs
						})
					};
				return {
					snapshot: await snapshotFiles(collection, current),
					legacy: previous,
					prefix,
					origin,
					repairs,
					githubPaths: current.githubPaths,
					imagePaths: current.imagePaths,
					originals: new Map([...drafts].map(([path, draft]) => [path, draft.base])),
					edited: drafts.size > 0,
					baseFolder: baseFolder + current.folder
				};
			}
			if (data.read) {
				if (!current.included.includes(data.read))
					throw new Error('Choose a selected page to edit.');
				return {
					path: data.read,
					text: sourceText(collection, data.read)
				};
			}
			let archiveSettingsFromInput = false;
			if (github || files) {
				const remote = github && (await githubSource(github));
				index = await inspectFiles(remote ? remote.files : files);
				const portable = !remote && !saved && !refresh && archiveSettings(index);
				origin = remote?.source ?? saved?.origin;
				index.githubRepository = remote?.repository;
				index.githubPaths = saved?.githubPaths;
				index.originals =
					saved?.originals ??
					new Map(
						(saved?.edited ? index.paths : (portable?.edited ?? [])).map((path) => [
							path,
							undefined
						])
					);
				if (remote) {
					index.label = remote.label;
					index.prefix = remote.prefix;
				}
				archiveSettingsFromInput = Boolean(portable);
				const settings = saved || portable;
				index.imagePaths = refresh?.imagePaths ?? settings?.imagePaths;
				if (settings) {
					index.prefix = settings.prefix ?? '';
					baseFolder = saved?.baseFolder ?? '';
				}
				previous = refresh?.legacy ?? settings?.legacy;
				// An older saved pair has no reviewed occurrences to compare.
				// Keep the proposed rule pending until the user reviews it.
				repairs = (refresh?.repairs ?? settings?.repairs ?? []).map((rule) => ({
					...rule,
					evidence: rule?.evidence ?? null
				}));
				if (refresh) {
					folder = refresh.folder;
					// The folder picker also accepts the selected manual itself.
					// Keep its original path for a later refresh from the checkout.
					if (
						!remote &&
						folder &&
						index.prefix === folder &&
						!index.paths.some((path) => path.startsWith(folder))
					) {
						baseFolder = folder;
						folder = '';
					}
				} else if (settings || remote?.explicit) folder = '';
				else {
					const scope = initialScope(index);
					if (scope.choices) return { choices: scope.choices, folders: index.folders, origin };
					folder = scope.folder;
					excluded = scope.excluded ?? [];
				}
			}
			if (data.resolve) {
				if (!comparisons) throw new Error('Start a new refresh to compare these pages.');
				folder = current.folder;
			}
			const switching = current && current.folder !== folder;
			const links = legacy ? await legacyLinks(legacy) : switching ? undefined : previous;
			let rules = switching ? [] : repairs;
			if (!switching && data.repairs) {
				// The UI sends only active pairs. Keep unrelated pending decisions
				// and replace their evidence only on explicit reapproval.
				const stale = current?.review.suggested.filter((rule) => rule.stale) ?? [];
				rules = repairs.filter(
					({ from }) =>
						stale.some((s) => s.from === from) &&
						from !== data.discard &&
						!data.repairs.some((r) => r.from === from)
				);
				for (const pair of data.repairs) {
					const retained =
						!stale.some((s) => s.from === pair.from) &&
						repairs.find((r) => r.from === pair.from && r.to === pair.to);
					rules.push(retained || pair);
				}
			}
			let nextIndex = data.resolve
				? resolveDrafts(index, folder, comparisons, data.resolve)
				: index;
			if (edit) {
				if (!current.included.includes(edit.path) || switching || typeof edit.text !== 'string')
					throw new Error('Choose a selected page to edit.');
				if (edit.text.length > 512 * 1024)
					throw new Error('Keep each Markdown file within 512 KB.');
				const originals = new Map(index.originals);
				if (!originals.has(edit.path)) originals.set(edit.path, sourceText(collection, edit.path));
				nextIndex = {
					...index,
					originals,
					edits: new Map(index.edits).set(edit.path, new globalThis.TextEncoder().encode(edit.text))
				};
			}
			const next =
				!edit && !data.resolve && current && !switching
					? collection
					: await readFiles(
							nextIndex,
							folder,
							edit || data.resolve ? collection : undefined,
							progress
						);
			if ((edit || data.resolve) && origin?.pinned) {
				for (const [key, bytes] of collection.images) next.images.set(key, bytes);
			}
			const paths = next.docs.map(({ path }) => path).sort();
			if (edit || data.resolve) {
				const selected = new Set(current.included);
				if (data.resolve) for (const path of nextIndex.originals.keys()) selected.add(path);
				if ([...selected].some((path) => !next.sources.has(path)))
					throw new Error(
						'This edit would hide a selected page. Check its content, visibility flags and includes.'
					);
				excluded = paths.filter((path) => !selected.has(path));
			}
			if (refresh) excluded = refreshScope(refresh, folder, paths);
			else if (!current && !saved && !archiveSettingsFromInput && !data.confirmed) {
				const safe = paths.filter((path) => !excluded.includes(path) && !needsReview(path));
				if (safe.length) excluded = [...new Set([...excluded, ...paths.filter(needsReview)])];
				excluded = excluded.filter((path) => paths.includes(path));
			} else if (!current && excluded.length)
				excluded = excluded.filter((path) => paths.includes(path));
			// Widening a folder can reveal unrelated siblings. Show the prior
			// selection first, including when a previously hidden file reappears.
			if (
				data.inspectSiblings ||
				(switching && !data.confirmed && paths.some((path) => !current.included.includes(path)))
			)
				return { choosePages: paths, folder };
			if (paths.every((path) => excluded.includes(path))) return { choosePages: paths, folder };
			const { html, approvals, ...stats } = await buildSite(
				{
					...next,
					origin,
					baseFolder,
					githubRepository: data.live ? undefined : index.githubRepository,
					githubPaths: index.githubPaths ?? current?.githubPaths,
					imagePaths: !folder && index.imagePaths
				},
				folder,
				css,
				script,
				excluded,
				links,
				rules
			);
			const preview = new globalThis.Blob([html], { type: 'text/html;charset=utf-8' });
			if (data.live) return { preview, anchor: edit ? pageId(edit.path.slice(folder.length)) : '' };
			const zip = new globalThis.Blob([siteZip(html)], { type: 'application/zip' });
			const hashes = await manifest(
				await reviewedFiles(next, { folder, ...stats }),
				{ folder, approvals, ...stats },
				links
			);

			const nextDrafts = localDrafts(next, { folder, ...stats }, nextIndex.originals);
			const nextComparisons = refresh ? compareDrafts(refresh, next, folder, nextIndex) : undefined;
			const neighbors = dependencies(nextIndex, folder, stats);
			delete stats.githubLinks;

			// Commit only after every step succeeds, so cancelling a bad edit or
			// invalid selection always returns to the last reviewed content.
			current = { folder, ...stats };
			index = nextIndex;
			collection = next;
			previous = links ?? new Map();
			repairs = approvals;
			drafts = nextDrafts;
			comparisons = nextComparisons;
			const flagged = [...stats.included, ...stats.references].filter((path) =>
				needsReview((index.prefix || baseFolder) + path)
			);
			return {
				preview,
				zip,
				label: next.label,
				folders: index.folders,
				folder,
				cliFolder: (origin ? index.prefix : '') + baseFolder + folder,
				skipped: next.skipped,
				omitted: next.omitted,
				paths,
				excluded,
				outside: index.paths.filter((path) => !path.startsWith(folder)).length,
				origin,
				edited: drafts.size > 0,
				flagged,
				neighbors,
				comparisons,
				repairs: stats.review.applied.map(({ from, to }) => ({ from, to })),
				manifest: hashes,
				refresh: {
					drafts,
					folder: baseFolder + folder,
					pages: stats.included.map((path) => path.slice(folder.length)),
					legacy: previous,
					imagePaths: stats.imagePaths,
					repairs
				},
				...stats
			};
		} catch (error) {
			const cliFolder = (origin ? (index?.prefix ?? '') : '') + folder;
			return { error: error.message, folder, cliFolder, folders: index?.folders, origin };
		}
	};
}
