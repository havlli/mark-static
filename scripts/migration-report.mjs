import { lstatSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { URL } from 'node:url';
import { Parser } from 'htmlparser2';
import {
	compareMigration,
	cutoverReview,
	readImportReport,
	importWarning
} from '../src/lib/server/import-report.js';
import { sourceOf } from './compile-docs.mjs';
import { filenameKey, isPublicPath } from './content-paths.mjs';
import { relativeDir } from './detect-import.mjs';
import { count, line } from './guide-links.mjs';
import { isRedirectPath, planRedirects, redirectHtml } from './redirects.mjs';

export { omittedPages } from '../src/lib/server/import-report.js';

const MiB = 1024 * 1024;

// Match the selected tree to its nearest site. docs_dir is a comparison
// only, never a request to read another directory. Leave YAML tags inert.
async function mkdocs({ rootDir, importProject: project }, conflicts) {
	if (!project?.frameworks.includes('MkDocs')) return;
	const { source } = project;
	const boundary =
		project.projectRoot ?? (source.startsWith(rootDir + path.sep) ? rootDir : path.dirname(source));
	for (let dir = source; dir !== path.dirname(dir); dir = path.dirname(dir)) {
		try {
			const files = ['mkdocs.yml', 'mkdocs.yaml'].filter((name) =>
				lstatSync(path.join(dir, name), { throwIfNoEntry: false })?.isFile()
			);
			if (files.length) {
				const file = path.join(dir, files[0]);
				if (files.length > 1 || lstatSync(file).size > MiB) throw new Error();
				const { isMap, parseDocument } = await import('yaml');
				const doc = parseDocument(readFileSync(file, 'utf8'), {
					resolveKnownTags: false,
					logLevel: 'silent'
				});
				const relative = relativeDir(dir, source);
				const docs = doc.has('docs_dir') ? doc.get('docs_dir') : relative === '.' ? '.' : 'docs';
				const directories = doc.has('use_directory_urls') ? doc.get('use_directory_urls') : true;
				if (
					doc.errors.length ||
					(doc.contents && !isMap(doc.contents)) ||
					doc.has('INHERIT') ||
					doc.get('docs_dir', true)?.tag ||
					doc.get('use_directory_urls', true)?.tag ||
					typeof docs !== 'string' ||
					!docs.trim() ||
					docs.split('/').includes('..') ||
					typeof directories !== 'boolean'
				)
					throw new Error();
				const root = path.posix.normalize(docs).replace(/\/$/, '');
				const prefix = path.posix.relative(root, relative);
				if ((root !== '.' && !isPublicPath(root)) || (prefix && !isPublicPath(prefix))) return;
				const site = doc.get('site_url');
				const base =
					typeof site === 'string' &&
					site.length <= 2048 &&
					/^https?:\/\//i.test(site) &&
					URL.parse(site);
				return { prefix: prefix ? prefix + '/' : '', directories, base };
			}
			if (dir === boundary || lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false })) break;
		} catch {
			conflicts.push({
				from: 'MkDocs',
				reason: 'Cannot determine URL settings from static metadata.'
			});
			return;
		}
	}
}

// Read only urlset > url > loc. Ignore image locations, alternate links and
// comments. Never resolve a sitemap index, external entity or remote URL.
export function readSitemap(file) {
	if (file === undefined) return;
	const invalid = () => {
		throw new Error('Expected a local XML sitemap with up to 10,000 URLs in a urlset.');
	};
	if (!file.trim() || /^(?:[a-z][\w+.-]*:\/\/|[\\/]{2}|file:)/i.test(file)) invalid();
	const stat = lstatSync(file, { throwIfNoEntry: false });
	if (!stat?.isFile() || stat.size > 2 * MiB)
		throw new Error('--sitemap requires a regular local file up to 2 MiB without symlinks.');
	const locations = [];
	const stack = [];
	let text;
	const parser = new Parser(
		{
			onopentag(name) {
				if (!stack.length && (name !== 'urlset' || locations.length)) invalid();
				if (stack.length >= 32 || text !== undefined) invalid();
				if (stack.length === 2 && stack[1] === 'url' && name === 'loc') text = '';
				stack.push(name);
			},
			ontext(chunk) {
				if (text !== undefined) text += chunk;
			},
			onclosetag(name, implied) {
				if (implied && (name === 'loc' || name === 'url' || name === 'urlset')) invalid();
				if (text !== undefined) {
					if (locations.length >= 10_000 || text.length > 2048) invalid();
					locations.push(text.trim());
					text = undefined;
				}
				stack.pop();
			},
			onprocessinginstruction(name) {
				if (name !== '?xml') invalid();
			}
		},
		{ xmlMode: true }
	);
	parser.end(readFileSync(file, 'utf8'));
	if (!locations.length) invalid();
	return locations;
}

function safePath(value) {
	if (value === '/') return true;
	if (value.length > 2048) return false;
	const key = value.replace(/\/$/, '');
	return isRedirectPath(key) && isPublicPath(key.slice(1)) && !/\.html\//i.test(value);
}

// Check the original spelling before URL parsing can remove dot segments.
// Never include credentials, query strings or rejected raw text in a report.
function sitemapPath(value, base) {
	if (/[?\\\p{Cc}\p{Bidi_Control}]|%(?:2f|5c)/iu.test(value)) return;
	const parts = /^(https?:\/\/[^/#]+)?(\/[^#]*)?(?:#([^#]+))?$/i.exec(value);
	if (!parts || (!parts[1] && !parts[2])) return;
	const origin = parts[1] && URL.parse(parts[1]);
	if (parts[1] && (!origin || origin.username || origin.password)) return;
	try {
		let from = decodeURIComponent(parts[2] || '/');
		if (!safePath(from)) return;
		if (base && origin) {
			if (origin.origin !== base.origin) return;
			const mount = decodeURIComponent(base.pathname).replace(/\/$/, '');
			if (from === mount || from.startsWith(mount + '/')) from = from.slice(mount.length) || '/';
			else return;
		}
		const fragment = parts[3] && decodeURIComponent(parts[3]);
		if (fragment && /[?%#\p{Cc}\p{Bidi_Control}]/u.test(fragment)) return;
		return { from, fragment, origin: origin?.origin };
	} catch {
		return;
	}
}

function oldPath(source, directories) {
	const stem = source.replace(/\.(?:mdx?|markdown|mdown|mkd|rst)$/i, '');
	if (/(?:^|\/)(?:index|readme)$/i.test(stem)) {
		const folder = '/' + stem.slice(0, stem.lastIndexOf('/') + 1);
		return directories ? folder : folder + 'index.html';
	}
	return '/' + stem + (directories ? '/' : '.html');
}

const clean = (from) => from.replace(/\/$/, '') || '/';
const directoryPath = (key) => key.replace(/(?:\/index)?\.html$/, '') || '/';

function add(index, key, source) {
	if (index.has(key) && index.get(key) !== source) source = null;
	index.set(key, source);
}

// Compare output filenames as well as requested paths. /guide, /guide.html
// and /guide/index.html can all be covered by one redirect. Never let the
// order of the sitemap choose a winner for conflicting destinations.
function checkedMappings(claims, compiled, staticRoot, conflicts) {
	const sources = new Map(compiled.manifest.pages.map((page) => [sourceOf(page), page]));
	const owners = new Map();
	const live = new Map();
	for (const [source, { route }] of sources) {
		live.set(route, source);
		live.set(route === '/' ? '/index.html' : route + '.html', source);
	}
	for (const from of live.keys()) if (from.endsWith('.html')) owners.set(filenameKey(from), null);
	for (const { files } of compiled.redirects.values())
		for (const file of files) owners.set(filenameKey('/' + file), null);
	const mappings = [];
	const context = { sources, routes: new Map(), staticRoot };
	for (const [key, claim] of claims) {
		const { from, source, evidence, fragments } = claim;
		const reject = (reason) => conflicts.push({ from, reason, sources: [...claim.sources] });
		if (!source) {
			reject('Multiple or unpublished destinations.');
			continue;
		}
		const mapping = {
			from,
			source,
			to: sources.get(source).route,
			evidence: [...evidence],
			...(fragments.size && { fragments: [...fragments] })
		};
		if (live.has(key)) {
			if (live.get(key) !== source) reject('Conflicts with a published page.');
			else mappings.push({ ...mapping, status: 'published' });
			continue;
		}
		if (compiled.redirects.has(key)) {
			if (sourceOf(compiled.redirects.get(key).targets.get('').page) !== source)
				reject('Conflicts with an active redirect.');
			else mappings.push({ ...mapping, status: 'active' });
			continue;
		}
		let files;
		try {
			files = planRedirects({ [key]: source }, context).get(key).files;
		} catch {
			reject('Invalid or reserved redirect path.');
			continue;
		}
		const proposed = { ...mapping, status: 'proposed' };
		for (const file of files) {
			const name = filenameKey('/' + file);
			if (owners.has(name)) {
				const previous = owners.get(name);
				proposed.status = 'conflict';
				if (previous) previous.status = 'conflict';
			} else owners.set(name, proposed);
		}
		mappings.push(proposed);
	}
	return mappings.filter(({ from, status, source }) => {
		if (status !== 'conflict') return true;
		conflicts.push({
			from,
			reason: 'Redirect would overwrite another published path.',
			sources: [source]
		});
		return false;
	});
}

export async function planMigration(options, compiled, legacy, sitemap = []) {
	const conflicts = [];
	const unmapped = [];
	const site = await mkdocs(options, conflicts);
	const claims = new Map();
	const lookup = new Map();
	function claim(from, source, evidence, fragment) {
		if (!safePath(from) || source?.includes('#')) {
			unmapped.push({ source, reason: 'Unsupported historical URL.' });
			return;
		}
		const key = clean(from);
		if (!claims.has(key))
			claims.set(key, {
				from,
				source,
				sources: new Set(),
				evidence: new Set(),
				fragments: new Set()
			});
		const current = claims.get(key);
		if (source) current.sources.add(source);
		if (current.source !== source) current.source = null;
		current.evidence.add(evidence);
		if (fragment) current.fragments.add(fragment);
	}
	const includedPages = compiled.manifest.pages.map((page) => ({
		source: sourceOf(page),
		route: page.route
	}));
	for (const { source, route } of includedPages) {
		const name = (site?.prefix ?? '') + source;
		const from = oldPath(name, true);
		add(lookup, clean(from), source);
		add(lookup, clean(route), source);
		if (site && /\.(?:md|markdown)$/i.test(source))
			claim(oldPath(name, site.directories), source, 'MkDocs');
		const { permalink } = compiled.pages.get(source);
		if (!compiled.manifest.singleFile && typeof permalink === 'string' && permalink.startsWith('/'))
			claim(permalink, source, 'permalink');
	}
	for (const { source } of compiled.omittedPages) {
		const key = clean(oldPath((site?.prefix ?? '') + source, true));
		lookup.set(key, null);
		if (site && !site.directories) lookup.set(oldPath(site.prefix + source, false), null);
	}
	for (const [from, source] of legacy) {
		claim(from, compiled.redirects.has(from) ? source : null, 'frontmatter');
	}
	let origin;
	for (const [index, value] of sitemap.entries()) {
		const entry = sitemapPath(value, site?.base);
		if (!entry || (origin && entry.origin && origin !== entry.origin)) {
			unmapped.push({ entry: index + 1, reason: 'Unsafe or out-of-scope sitemap URL.' });
			continue;
		}
		origin ??= entry.origin;
		const { from, fragment } = entry;
		const key = clean(from);
		const stem = directoryPath(key);
		const match = claims.get(key) ?? claims.get(stem);
		const source = match ? match.source : lookup.get(stem);
		if (source === undefined) {
			unmapped.push({ from, reason: 'No matching published page.' });
			continue;
		}
		const missing = fragment && source && !compiled.pages.get(source).anchors.has(fragment);
		if (missing) unmapped.push({ from: from + '#' + fragment, reason: 'Missing heading.' });
		claim(match?.from ?? from, source, 'sitemap', missing ? undefined : fragment);
	}
	// A permalink must not silently take a different article's clean path.
	// Index explicit HTML aliases after collecting the entire sitemap so
	// both input orders produce the same output files.
	for (const [key, record] of claims) {
		if (lookup.has(key) && lookup.get(key) !== record.source && !compiled.redirects.has(key)) {
			if (lookup.get(key)) record.sources.add(lookup.get(key));
			record.source = null;
		}
		const stem = directoryPath(key);
		const owner = claims.get(stem);
		if (
			key !== stem &&
			owner?.source &&
			owner.source === record.source &&
			!compiled.redirects.has(key)
		) {
			for (const evidence of record.evidence) owner.evidence.add(evidence);
			for (const fragment of record.fragments) owner.fragments.add(fragment);
			claims.delete(key);
		}
	}
	const mappings = checkedMappings(claims, compiled, options.staticRoot, conflicts);
	// Preserve approved sitemap sections as explicit redirect entries so that
	// future checks catch a removed heading even when its page still exists.
	const proposals = [];
	for (const { from, source, status, fragments } of mappings) {
		if (status === 'published') continue;
		const route = clean(from);
		if (status === 'proposed') proposals.push([route, source]);
		// An existing page redirect may pass through a fragment without
		// actually checking that the bookmarked heading survives the build.
		for (const id of fragments ?? [])
			if (!compiled.redirects.get(route)?.targets.has(id))
				proposals.push([route + '#' + id, source + '#' + id]);
	}
	return {
		proposals,
		report(final) {
			const { diagnostics, redirects, omittedPages } = final;
			const report = options.config.singleFile ? undefined : readImportReport(options.contentDir);
			const active = [...redirects].map(([from, { targets }]) => {
				const { page } = targets.get('');
				return { from, source: sourceOf(page), to: page.route };
			});
			const inventory = compareMigration(final, final.pages, report);
			const destinations = mappings.map((item) =>
				redirects.has(clean(item.from)) ? { ...item, status: 'active' } : item
			);
			const cutover = options.config.singleFile
				? undefined
				: cutoverReview(
						{
							...inventory,
							redirects,
							omitted: omittedPages,
							errors: final.errors.length,
							warnings: final.warnings.length
						},
						{ mappings: destinations, conflicts: conflicts.length, unmapped: unmapped.length }
					);
			return {
				...(options.config.singleFile && { singleFile: true }),
				...inventory,
				cutover,
				includedPages,
				omittedPages,
				unresolved: diagnostics.map(({ severity, kind, source, target, hash }) => ({
					severity,
					kind,
					source,
					target,
					hash
				})),
				mappings: destinations,
				redirects: active,
				conflicts,
				unmapped
			};
		}
	};
}

export function printMigration({
	download,
	comparison,
	cutover,
	singleFile,
	includedPages,
	omittedPages,
	unresolved,
	mappings,
	redirects,
	conflicts,
	unmapped
}) {
	const warning = importWarning(download);
	if (warning) console.log(warning);
	const reasons = [...Map.groupBy(omittedPages, (page) => page.reason)].map(
		([reason, pages]) => pages.length + ' ' + reason
	);
	console.log(
		`Migration · ${includedPages.length} included, ${omittedPages.length} omitted` +
			(reasons.length ? ' (' + reasons.join(', ') + ')' : '') +
			' · ' +
			count(unresolved.length, 'unresolved issue') +
			'.'
	);
	if (!mappings.length)
		for (const { source, route } of includedPages.slice(0, 3))
			console.log(line(`  Included ${source} → ${route}`));
	for (const { source, reason } of omittedPages
		.filter(
			(item) => !['draft', 'hidden', 'private', 'unpublished', 'snippet'].includes(item.reason)
		)
		.slice(0, 3))
		console.log(line(`  Omitted ${source} (${reason})`));
	if (singleFile) return;
	if (!download && !mappings.length && !redirects.length && !conflicts.length && !unmapped.length) {
		console.log('No historical URLs detected. Check a local XML file with --sitemap <file>.');
		console.log('Use --json for the full migration inventory.');
		return;
	}
	console.log(
		`Historical URLs · ${count(cutover.urls.proposed, 'proposed redirect')}, ${count(redirects.length, 'active redirect')}, ${count(conflicts.length, 'conflict')}, ${unmapped.length} unmapped.`
	);
	const sources = new Map(includedPages.map(({ route, source }) => [route, source]));
	for (const { from, to, status } of cutover.bookmarks.slice(0, 5)) {
		const source = sources.get(to.split('#')[0]);
		console.log(line(`  ${from} → ${to} (${status}${source ? ' · ' + source : ''})`));
	}
	for (const { from, source, entry, reason, sources } of [...conflicts, ...unmapped].slice(0, 5)) {
		const names = sources?.length ? ' ' + sources.slice(0, 3).join(', ') : '';
		console.log(line(`  ${from ?? source ?? 'Sitemap entry ' + entry} · ${reason}${names}`));
	}
	const { urls, code, images } = cutover;
	console.log(
		`Cutover · ${count(urls.covered, 'old URL')} covered · ${count(urls.anchors, 'section link')} reviewed · ${code.matched} of ${count(code.source, 'Markdown code block')} matched · ${images.local} local and ${images.external} external images.`
	);
	if (download?.skippedCount)
		console.log(
			'  Skipped at download · ' +
				Object.entries(download.skippedByReason)
					.map(([reason, n]) => n + ' ' + reason)
					.join(' · ')
		);
	for (const page of comparison.filter((page) => page.sourceLinks).slice(0, 3)) {
		const examples = page.sourceReferences?.slice(0, 3).map((item) => item.path);
		console.log(
			line(
				`  ${page.source} · ${page.sourceLinks} on the original site` +
					(examples?.length ? ' → ' + examples.join(', ') : '')
			)
		);
	}
	for (const step of cutover.steps) console.log('  ' + step);
	console.log(
		'Use --json for the full migration inventory and --sitemap <file> to check a local XML sitemap.'
	);
}

// The adapter can fail to emit an expected page even after the compiler has
// validated a route. Check the actual files before replacing the last build.
// Never execute a script from the output or follow an external destination.
export async function verifyBookmarks(output, redirects, base) {
	const destinations = new Map();
	let total = 0;
	for (const [from, redirect] of redirects) {
		const expected = redirectHtml(redirect, base);
		for (const file of redirect.files) {
			const stub = await fs.readFile(path.join(output, file), 'utf8').catch(() => undefined);
			if (stub !== expected) throw new Error('Missing or changed redirect in build: ' + from);
		}
		for (const { page, id } of redirect.targets.values()) {
			if (!destinations.has(page.route)) destinations.set(page.route, new Set());
			if (id) destinations.get(page.route).add(id);
			total++;
		}
	}
	for (const [route, anchors] of destinations) {
		const file = path.join(output, route === '/' ? 'index.html' : route.slice(1) + '.html');
		const html = await fs.readFile(file, 'utf8').catch(() => undefined);
		if (!html) throw new Error('Missing redirect destination in build: ' + route);
		if (!anchors.size) continue;
		new Parser({
			onopentag(name, attrs) {
				anchors.delete(attrs.id);
				if (name === 'a') anchors.delete(attrs.name);
			}
		}).end(html);
		if (anchors.size) throw new Error('Missing bookmarked section in build: ' + route);
	}
	return total;
}
