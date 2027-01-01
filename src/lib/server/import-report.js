import { constants, lstatSync, openSync, closeSync, readFileSync, fstatSync } from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { Parser } from 'htmlparser2';
import { marked } from 'marked';
import { sourceOf } from '../../../scripts/compile-docs.mjs';
import { relativeDir } from '../../../scripts/detect-import.mjs';
import { githubAddress, safePath } from '../import-source.js';
import { isDraftSource } from '../visibility.js';
import { websiteBase, websitePath } from '../review-website.js';

export const importFile = 'mark-static-import.json';

// A measured trial supersedes a rule's raw occurrence count. A checkout
// without a trial can only be ranked by the unresolved paths it might cover.
export function firstRecovery(guidance, options, links = []) {
	const { checkout, repairTrial } = guidance ?? {};
	let first = checkout?.errors ? { checkout, impact: checkout.errors } : undefined;
	for (const item of [...options, ...links]) {
		if (item.severity === 'warning' || item.suggestion?.pageOnly) continue;
		const id = item.suggestion?.id ?? item.id;
		const trial =
			id === repairTrial?.id
				? repairTrial
				: item.setting === 'staticMdx'
					? { before: item.before, after: item.errors }
					: undefined;
		const occurrences = item.occurrences ?? item.links?.length ?? 0;
		const impact = trial ? trial.before - trial.after : occurrences;
		if (
			impact > 0 &&
			(!first || impact > first.impact || (impact === first.impact && trial && !first.trial))
		)
			first = { id, item, trial, impact, occurrences };
	}
	return first;
}

export function trialResult({ before, after }, checkout = false) {
	const errors = (n) => n + (n === 1 ? ' error' : ' errors');
	if (checkout)
		return (
			'Import comparison · ' +
			errors(before) +
			' in the copy alone → ' +
			errors(after) +
			' with the matching checkout.'
		);
	return 'Import trial · ' + errors(before) + ' → ' + errors(after);
}

// Both downloads and reviewer selections may come from an unfamiliar project.
// Bound the read, reject non-regular files and never follow a report symlink.
export function readReport(file) {
	const limit = 8 * 1024 * 1024;
	const stat = lstatSync(file, { throwIfNoEntry: false });
	if (!stat) return;
	if (!stat.isFile() || stat.size > limit) throw new Error('Invalid report file.');
	const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const opened = fstatSync(fd);
		if (!opened.isFile() || opened.size > limit) throw new Error('Invalid report file.');
		return JSON.parse(readFileSync(fd, 'utf8'));
	} finally {
		closeSync(fd);
	}
}

// Keep only known labels from the downloader. Service responses or file
// paths embedded in arbitrary error strings must stay in the local report.
const reasons = new Set([
	'Page limit',
	'Image limit',
	'Unsupported format',
	'Non-HTML link',
	'Ambiguous Markdown link',
	'Heading unavailable in the imported page. Link kept on the original site.',
	'Empty or oversized file',
	'Omitted unsupported or out-of-scope image',
	'Heading unavailable in the imported page',
	'Local destination unavailable',
	'Hidden, unsafe or linked path',
	'draft',
	'hidden',
	'private',
	'unpublished'
]);

function validCount(value) {
	return Number.isSafeInteger(value) && value >= 0;
}

// Only show the original public folder if the pinned page URLs agree. This
// is a display hint, never permission to read the path or use a checkout.
function githubFolder({ source, scope, commit, pages }) {
	if (typeof commit !== 'string' || !/^[a-f0-9]{40}$/i.test(commit)) return;
	let origin;
	try {
		origin = githubAddress(source);
	} catch {
		return;
	}
	if (origin.file && (origin.file !== scope || pages.length !== 1)) return;
	if (origin.folder && origin.folder !== scope) return;
	const folder = origin.file ? path.posix.dirname(origin.file) : scope;
	if (folder !== '.' && (!safePath(folder) || isDraftSource(folder + '/'))) return;
	const prefix = 'https://raw.githubusercontent.com/' + origin.project + '/' + commit + '/';
	for (const { file, url } of pages) {
		const name = path.posix.join(folder, file.slice(5));
		if (origin.file && name !== origin.file) return;
		if (url !== prefix + name.split('/').map(encodeURIComponent).join('/')) return;
	}
	return folder;
}

// Downloaded projects have one fixed layout. A report never chooses a source
// directory, link destination or file to read. Older reports have
// no dependency or code totals, so also inspect the final article markup.
export function readImportReport(contentDir) {
	if (path.basename(contentDir) !== 'docs') return;
	const invalid = { partial: true, invalid: true };
	try {
		const data = readReport(path.join(path.dirname(contentDir), importFile));
		if (data === undefined) return;
		const {
			kind,
			source,
			pages,
			images,
			skippedCount,
			skipped,
			code,
			partial,
			maxPages,
			discoveredPageUrls,
			edits,
			codeWarnings = [],
			dependencies = []
		} = data;
		const dependencyCount = data.dependencyCount ?? dependencies.length;
		if (
			!['website', 'github', 'html'].includes(kind) ||
			(kind === 'html'
				? !safePath(source) || source.includes('/')
				: !websiteBase(
						kind === 'github' && typeof source === 'string' ? source.replaceAll('%20', '_') : source
					)) ||
			(edits !== undefined &&
				(kind !== 'website' ||
					!Array.isArray(edits?.conflicts) ||
					!Array.isArray(edits.preserved) ||
					edits.conflicts.length + edits.preserved.length > 100)) ||
			!Array.isArray(pages) ||
			!pages.length ||
			!Array.isArray(images) ||
			!Array.isArray(skipped) ||
			!validCount(skippedCount) ||
			skippedCount < skipped.length ||
			!Array.isArray(dependencies) ||
			!validCount(dependencyCount) ||
			dependencyCount < dependencies.length ||
			!Array.isArray(codeWarnings) ||
			codeWarnings.length > (code?.warnings ?? 0) ||
			(partial !== undefined && typeof partial !== 'boolean') ||
			(code !== undefined && ![code.blocks, code.reconstructed, code.warnings].every(validCount))
		)
			return invalid;
		const files = new Set();
		for (const { file } of pages) {
			if (typeof file !== 'string' || !file.startsWith('docs/') || !safePath(file.slice(5)))
				return invalid;
			files.add(file.slice(5));
		}
		if (files.size !== pages.length) return invalid;
		const skippedByReason = {};
		let other = skippedCount;
		for (const item of skipped) {
			if (!reasons.has(item?.reason)) continue;
			skippedByReason[item.reason] = (skippedByReason[item.reason] ?? 0) + 1;
			other--;
		}
		if (other) skippedByReason['Other or unlisted'] = other;
		const flagged = new Map();
		for (const { file, block } of codeWarnings) {
			if (
				typeof file !== 'string' ||
				!file.startsWith('docs/') ||
				!files.has(file.slice(5)) ||
				!validCount(block) ||
				block === 0 ||
				block > code.blocks
			)
				return invalid;
			const source = file.slice(5);
			if (!flagged.has(source)) flagged.set(source, []);
			flagged.get(source).push(block);
		}
		const repositoryPath = kind === 'github' && githubFolder(data);
		return {
			kind,
			...(repositoryPath && { repositoryPath }),
			...(kind !== 'github' &&
				validCount(maxPages) &&
				maxPages > 0 &&
				maxPages <= 100 && {
					maxPages,
					...(validCount(discoveredPageUrls) &&
						discoveredPageUrls >= pages.length &&
						discoveredPageUrls <= (kind === 'html' ? 10000 : 101) && { discoveredPageUrls })
				}),
			host: kind === 'website' ? new URL(source).hostname : undefined,
			files,
			pages: pages.length,
			images: images.length,
			skippedCount,
			skippedByReason,
			flagged,
			dependencyCount,
			...(edits && {
				editConflicts: edits.conflicts.length,
				preservedEdits: edits.preserved.length
			}),
			partial: !!(
				partial ||
				skippedCount ||
				dependencyCount ||
				code?.warnings ||
				edits?.conflicts.length
			),
			...(code && {
				code: { blocks: code.blocks, reconstructed: code.reconstructed, warnings: code.warnings }
			})
		};
	} catch {
		return invalid;
	}
}

// Reuse the compiler's directory listings. Only the local inventory receives
// omitted filenames. The shareable review groups them by reason.
export function omittedPages(content, cache, pages) {
	const omitted = [];
	for (const [dir, entries] of cache.directories) {
		for (const entry of entries) {
			if (
				entry.isDirectory() ||
				entry.name.startsWith('.') ||
				!/\.(?:mdx?|markdown|mdown|mkd|rst)$/i.test(entry.name)
			)
				continue;
			const file = path.join(dir, entry.name);
			const source = relativeDir(content, file);
			if (pages.has(source)) continue;
			let reason = 'unsupported extension';
			const visibility = cache.documents.get(file)?.visibility;
			if (entry.isSymbolicLink()) reason = 'symlink';
			else if (!entry.isFile()) continue;
			else if (visibility) reason = visibility;
			else if (/\.mdx$/i.test(source)) reason = 'MDX disabled';
			omitted.push({ source, reason });
		}
	}
	return omitted.sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
}

// Compare standard Markdown blocks with the final highlighted text. Preserve
// indentation and line breaks apart from the renderer's single terminal LF.
// Custom directives can expand into different blocks, so a mismatch merits
// inspection, never an automatic rewrite.
function compareCode(body, rendered) {
	const blocks = new Map();
	for (const text of rendered) {
		const key = text.replace(/\n$/, '');
		blocks.set(key, (blocks.get(key) ?? 0) + 1);
	}
	let source = 0,
		matched = 0;
	marked.walkTokens(marked.lexer(body), (token) => {
		if (token.type !== 'code') return;
		source++;
		const remaining = blocks.get(token.text);
		if (remaining) {
			matched++;
			blocks.set(token.text, remaining - 1);
		}
	});
	return { source, rendered: rendered.length, matched };
}

function articleStats(html, host, page) {
	let images = 0,
		remoteImages = 0,
		externalLinks = 0,
		sourceLinks = 0;
	const blocks = [];
	const references = new Map();
	let block;
	new Parser({
		onopentag(name, attrs) {
			if (page && name === 'pre') block = '';
			if (name !== 'a' && name !== 'img') return;
			const url = name === 'img' ? attrs.src : attrs.href;
			if (name === 'img' && url) images++;
			if (!/^https?:\/\//i.test(url)) return;
			if (name === 'img') remoteImages++;
			else externalLinks++;
			const target = host && URL.parse(url);
			if (!target || target.hostname !== host) return;
			sourceLinks++;
			// Only describe links that survived rendering. Never reproduce report
			// URLs, credentials, query strings or untrusted fragment text.
			if (!page || target.username || target.password) return;
			const path = target.pathname + target.hash;
			if (
				target.pathname === '/'
					? target.hash && !/^#[\w.:-]+$/.test(target.hash)
					: !websitePath(path.slice(1))
			)
				return;
			const kind = name === 'img' ? 'image' : 'link';
			const key = kind + path;
			if (references.has(key)) references.get(key).count++;
			else if (references.size < 20) references.set(key, { kind, path, count: 1 });
		},
		ontext(text) {
			if (block !== undefined) block += text;
		},
		onclosetag(name) {
			if (block !== undefined && name === 'pre') {
				blocks.push(block);
				block = undefined;
			}
		}
	}).end(html);
	return {
		images,
		remoteImages,
		externalLinks,
		sourceLinks,
		...(references.size && { sourceReferences: [...references.values()] }),
		...(page && {
			imageReferences: page.resources.filter((item) => item.key === 'src').length,
			code: compareCode(page.body, blocks)
		})
	};
}

// A check or production build needs this extra pass only for an imported
// website. Import and review also keep a per-page comparison without bodies.
export function compareMigration({ manifest, html }, pages, report) {
	if (!pages && !report) return {};
	const comparison = [];
	const { files, host, flagged, ...counts } = report ?? {};
	let sourceLinks = 0,
		retained = 0;
	for (const page of manifest.pages) {
		const source = sourceOf(page);
		const downloaded = files?.has(source);
		if (downloaded) retained++;
		if (!pages && !host) continue;
		const stats = articleStats(html.get(page.route), host, pages?.get(source));
		sourceLinks += stats.sourceLinks;
		if (pages)
			comparison.push({
				source,
				route: page.route,
				downloaded,
				codeWarnings: flagged?.get(source),
				...stats
			});
	}
	if (!report) return { comparison };
	if (report.invalid) return { comparison, download: report };
	const missingPages = files.size - retained;
	return {
		comparison,
		download: {
			...counts,
			sourceLinks,
			missingPages,
			partial: !!(report.partial || sourceLinks || missingPages)
		}
	};
}

// Describe the final routes, including section overrides on saved redirects.
// The CLI can show filenames locally. The shareable report only receives
// counts of conflicting URLs and omitted documents.
export function cutoverReview(
	{ comparison, download, redirects, omitted, errors, warnings },
	historical
) {
	const bookmarks = [];
	for (const { from, to, status, fragments } of historical?.mappings ?? []) {
		const active = redirects.get(from.replace(/\/$/, ''));
		if (!active) bookmarks.push({ from, to, status });
		for (const id of fragments ?? []) {
			if (active?.targets.has(id)) continue;
			bookmarks.push({
				from: from + '#' + id,
				to: to + '#' + encodeURIComponent(id),
				status: active ? 'proposed' : status
			});
		}
	}
	for (const [from, { targets }] of redirects) {
		for (const [fragment, { page, id }] of targets)
			bookmarks.push({
				from: from + (fragment ? '#' + fragment : ''),
				to: page.route + (id ? '#' + encodeURIComponent(id) : ''),
				status: 'active'
			});
	}
	const proposed = bookmarks.filter((item) => item.status === 'proposed').length;
	const unresolved = (historical?.conflicts ?? 0) + (historical?.unmapped ?? 0);
	const urls = {
		covered: bookmarks.length - proposed,
		proposed,
		unresolved,
		anchors: bookmarks.filter((item) => item.from.includes('#')).length
	};
	const code = { source: 0, rendered: 0, matched: 0 };
	const images = { references: 0, local: 0, external: 0 };
	for (const page of comparison) {
		code.source += page.code.source;
		code.rendered += page.code.rendered;
		code.matched += page.code.matched;
		images.references += page.imageReferences;
		images.local += page.images - page.remoteImages;
		images.external += page.remoteImages;
	}
	const steps = [];
	if (download?.invalid)
		steps.push('Restore the original import report before assessing completeness.');
	if (download?.editConflicts)
		steps.push(
			'Compare edit conflicts in the import report with the previous project before publishing.'
		);
	if (download?.skippedCount || download?.missingPages || omitted.length)
		steps.push(
			'Check skipped and omitted items against the intended public pages. Restore missing content before switching sites.'
		);
	if (download?.sourceLinks)
		steps.push(
			'Replace references to the original site with local links or keep those destinations available.'
		);
	if (download?.code?.warnings || code.source !== code.matched || code.rendered !== code.matched)
		steps.push(
			'Compare flagged code samples with the originals, including indentation and line breaks.'
		);
	if (images.external || images.references !== images.local + images.external)
		steps.push('Check missing and external images on the rendered pages.');
	if (errors || warnings)
		steps.push('Resolve the remaining errors and warnings before a strict build.');
	if (!bookmarks.length && !unresolved)
		steps.push('Compare old URLs with a local XML sitemap using --sitemap <file>.');
	if (unresolved)
		steps.push(
			'Resolve URL conflicts and unmatched paths or headings in the local --json inventory.'
		);
	if (proposed)
		steps.push(
			'Review proposed destinations with --accept-redirects --dry-run. Keep the same import options and replace --dry-run with --write to save a new config.'
		);
	steps.push(
		'Run npx mark-static build --strict with the saved config to check generated redirects and their destinations.',
		'Keep the original site available. On the staging host, open old URLs with a query and a #heading. Confirm the new page, query and section before switching traffic.'
	);
	return {
		urls,
		bookmarks,
		code,
		images,
		omitted: omitted.length,
		skipped: download?.skippedCount,
		sourceLinks: download?.sourceLinks,
		steps
	};
}

export function importWarning(download) {
	if (!download?.partial) return;
	if (download.invalid)
		return 'Cannot verify import completeness. Expected a valid, regular mark-static-import.json up to 8 MiB beside docs/.';
	const {
		skippedCount,
		dependencyCount,
		editConflicts,
		sourceLinks,
		missingPages,
		code,
		maxPages,
		discoveredPageUrls
	} = download;
	const count = (n, name) => n + ' ' + name + (n === 1 ? '' : 's');
	const parts = [
		skippedCount + (download.kind === 'html' ? ' skipped at import' : ' skipped at download'),
		editConflicts && count(editConflicts, 'edit conflict'),
		dependencyCount && count(dependencyCount, 'original site link') + ' at download',
		download.kind === 'website' &&
			sourceLinks +
				(sourceLinks === 1 ? ' link or image' : ' links or images') +
				' still on the original site',
		missingPages &&
			count(missingPages, download.kind === 'html' ? 'imported page' : 'downloaded page') +
				' absent from this build',
		code?.warnings && count(code.warnings, 'code warning')
	].filter(Boolean);
	let retry = '';
	if (download.skippedByReason['Page limit'] || discoveredPageUrls > maxPages) {
		if (download.kind === 'html')
			retry =
				maxPages === 100
					? ' The 100-page limit was reached. Import smaller export folders separately.'
					: ' Retry the HTML import with a larger --max-pages in a new directory.';
		else if (maxPages === 100)
			retry =
				' The 100-page limit was reached. Import smaller sections or use the original Markdown folder.';
		else {
			const limit =
				discoveredPageUrls > maxPages
					? '--max-pages ' + Math.min(discoveredPageUrls, 100)
					: 'a larger --max-pages';
			retry = ' Retry the website import with ' + limit + ' in a new directory.';
		}
	}
	return 'Partial import · ' + parts.join(' · ') + '. Review mark-static-import.json.' + retry;
}

export function summarizeImport(contentDir, compiled) {
	if (compiled.manifest.singleFile) return;
	return compareMigration(compiled, undefined, readImportReport(contentDir)).download;
}
