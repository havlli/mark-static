import { constants, lstatSync, openSync, closeSync, readFileSync, fstatSync } from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { Parser } from 'htmlparser2';
import { marked } from 'marked';
import { sourceOf } from '../../../scripts/compile-docs.mjs';
import { relativeDir } from '../../../scripts/detect-import.mjs';
import { safePath } from '../import-source.js';
import { websiteBase } from '../review-website.js';

export const importFile = 'mark-static-import.json';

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
	'Empty or oversized file',
	'Omitted unsupported or out-of-scope image',
	'draft',
	'hidden',
	'private',
	'unpublished'
]);

function validCount(value) {
	return Number.isSafeInteger(value) && value >= 0;
}

// Downloaded projects have one fixed layout. A report never chooses a source
// directory, link destination, command, or file to read. Older reports have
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
			codeWarnings = [],
			dependencies = []
		} = data;
		const dependencyCount = data.dependencyCount ?? dependencies.length;
		if (
			!['website', 'github'].includes(kind) ||
			!websiteBase(source) ||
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
		return {
			kind,
			host: kind === 'website' ? new URL(source).hostname : undefined,
			files,
			pages: pages.length,
			images: images.length,
			skippedCount,
			skippedByReason,
			flagged,
			dependencyCount,
			partial: !!(partial || skippedCount || dependencyCount || code?.warnings),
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
			if (host && URL.parse(url)?.hostname === host) sourceLinks++;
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

export function importWarning(download) {
	if (!download?.partial) return;
	if (download.invalid)
		return 'Cannot verify import completeness. Expected a valid, regular mark-static-import.json up to 8 MiB beside docs/.';
	const { skippedCount, dependencyCount, sourceLinks, missingPages, code } = download;
	const count = (n, name) => n + ' ' + name + (n === 1 ? '' : 's');
	const parts = [
		skippedCount + ' skipped at download',
		dependencyCount && count(dependencyCount, 'original site link') + ' at download',
		download.kind === 'website' &&
			sourceLinks +
				(sourceLinks === 1 ? ' link or image' : ' links or images') +
				' still on the original site',
		missingPages && count(missingPages, 'downloaded page') + ' absent from this build',
		code?.warnings && count(code.warnings, 'code warning')
	].filter(Boolean);
	return (
		'Partial import · ' +
		parts.join(' · ') +
		'. Review mark-static-import.json.' +
		(download.skippedByReason['Page limit']
			? ' Retry the website import with a larger --max-pages in a new directory.'
			: '')
	);
}

export function summarizeImport(contentDir, compiled) {
	if (compiled.manifest.singleFile) return;
	return compareMigration(compiled, undefined, readImportReport(contentDir)).download;
}
