import { hash } from 'node:crypto';
import path from 'node:path';
import { websiteAsset, websitePath, websiteTarget } from '../src/lib/review-website.js';
import { generatedMarkers } from '../src/lib/markdown/metadata.js';
import { footnoteAdvice } from '../src/lib/markdown/footnotes.js';
import { documentExtension } from './content-paths.mjs';
import { isPublicPath, sourceOf } from './compile-docs.mjs';
import { isLandingFile, stripOrderPrefix } from './generate-content.mjs';

export const actions = {
	...footnoteAdvice,
	'myst-label': 'Give each MyST label a unique name in this edition.',
	'myst-role': 'Replace the role with static text or a Markdown link to a published page.',
	'myst-directive':
		'Check the options and closing fence or replace the directive with static Markdown. No Sphinx commands are executed.',
	'myst-reference':
		'Publish the referenced document or label in this edition. Replace Sphinx-generated targets with links to published pages.',
	'shared-markdown':
		'Check the Markdown ref, replacement rules and paired section markers. Use --repository for a copied guide.',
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
	'ambiguous-snippet':
		'Run mark-static import to see the matching directories. Map the prefix to one trusted folder in includeRoots.',
	'unexpanded-snippet':
		'Move the snippet to a Markdown block or a source code fence. Put literal examples in a Markdown fence.',
	'incomplete-snippet':
		'Check that the selected lines contain code and that the surrounding HTML preserves the example.',
	include:
		'Check include paths and ranges. Restore examples or map trusted folders in includeRoots.',
	'empty-article':
		'Check for stripped components or missing generated content. Add visible Markdown.',
	'empty-link': 'Supply link text and a valid local destination or HTTPS URL.',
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
	navigation:
		'Check the menu for missing or duplicate chapters. Use SUMMARY.md to choose the chapter order explicitly.',
	'duplicate-chapter': 'Keep one link to the chapter in SUMMARY.md at its intended position.',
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

export function similarHeading(links) {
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

// A collision is different from a missing key. Never choose between two
// articles, headings or images on the strength of the traversal order.
function index(map, key, value) {
	if (key && map.get(key) !== value) map.set(key, map.has(key) ? null : value);
}

function fold(value) {
	return value
		.normalize()
		.toLowerCase()
		.replace(/[\s._-]+/g, '');
}

function basename(file) {
	const stem = file.replace(/\.html?$/i, '.md');
	const name = isLandingFile(stem) ? path.posix.dirname(stem) : stem.replace(documentExtension, '');
	return fold(stripOrderPrefix(path.posix.basename(name)));
}

function pageIndex(manifest) {
	const sources = new Map(),
		editions = new Map();
	for (const page of manifest.pages) {
		if (page.draft) continue;
		const source = sourceOf(page);
		sources.set(source, page);
		if (!editions.has(page.edition)) editions.set(page.edition, new Map());
		const names = editions.get(page.edition);
		index(names, basename(source), page);
		index(names, fold(path.posix.basename(page.route)), page);
		index(names, fold(page.title), page);
	}
	return { sources, editions };
}

// Limit image discovery to local files the renderer already published. A
// repository companion or an imageRoot mount need not be a valid repair path.
function imageIndex(content, assets) {
	const images = new Map();
	for (const [output, file] of assets) {
		const to = path.relative(content, file).split(path.sep).join('/');
		if (to.trim() !== to || !isPublicPath(to) || !/\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(to))
			continue;
		if (to.toLowerCase() !== output.toLowerCase() || /[\p{Cc}\p{Bidi_Control}]/u.test(to)) continue;
		const href = '/content/' + output.split('/').map(encodeURIComponent).join('/');
		index(images, path.posix.basename(to).toLowerCase(), {
			to,
			href,
			evidence: 'Only published image with this filename'
		});
	}
	return images;
}

// A generic label can use a descriptive reference to the same section as
// evidence. Never let a generic label decide between different destinations.
const genericLabel = /^(?:here|this|link|click here|read more|more|details|this section)$/i;

function headingChoice(links, page, related) {
	const { source, target } = links[0];
	const heading = similarHeading(links);
	if (heading)
		return {
			to: page.route + '#' + encodeURIComponent(heading.id),
			evidence: 'Fragment and link text resemble “' + heading.title + '” on the destination page'
		};
	if (links.every(({ label }) => genericLabel.test(label))) {
		const match = related?.length && similarHeading(related);
		if (match)
			return {
				to: page.route + '#' + encodeURIComponent(match.id),
				evidence:
					'Another link to this fragment identifies “' + match.title + '” on the destination page'
			};
	}
	// This deliberately discards a section, so show the loss explicitly.
	// Dropping a same-page fragment would only send the reader to the top.
	if (source !== target)
		return {
			to: page.route,
			pageOnly: true,
			evidence: 'Link to the page only. This removes the missing section from the destination.'
		};
}

// Compare the complete destination, including query and section. An existing
// link in a different paragraph doesn't establish a conflict.
export function repeatsDestination({ url, nearby }, route, fragment) {
	const query = url.split('#', 1)[0].match(/\?.*$/)?.[0] ?? '';
	return nearby?.has(route + query + (fragment ? '#' + encodeURI(fragment) : ''));
}

function pageChoice(links, names, pages) {
	const { source, file, hash } = links[0];
	const extension = path.posix.extname(file);
	if (extension && !/^\.(?:mdx?|markdown|html?)$/i.test(extension)) return;
	const name = basename(file);
	const labels = new Set(links.map(({ label }) => fold(label || '')));
	const [label] = labels;
	const title = labels.size === 1 && label.length >= 5 ? names.get(label) : undefined;
	const named = names.get(name);
	if (named === null || (named && title && title !== named)) return;
	const page = named ?? title;
	if (!page) return;
	const destination = sourceOf(page);
	if (destination === source && !hash)
		return {
			destination,
			action:
				'The matching page is this article. Check for a separate manual or supply the intended section.'
		};
	if (destination === source) return;
	if (links.some((item) => repeatsDestination(item, page.route, hash)))
		return {
			destination,
			action:
				'A nearby link already goes to ' +
				destination +
				'. Check whether this link belongs to a separate manual.'
		};
	if (!named && /\d/.test(name)) return;
	// Never silently drop a fragment to make a moved page fit.
	if (hash && !pages.get(destination).anchors.has(hash)) return;
	return {
		destination,
		to: page.route + (hash ? '#' + encodeURIComponent(hash) : ''),
		evidence: named
			? 'Unique page name or title in this edition'
			: 'Link text matches a unique page name or title in this edition'
	};
}

function suggest(links, context) {
	const { kind, source, target, url, asset } = links[0];
	const { sources, editions, images, pages } = context;
	const origin = sources.get(source);
	if (!origin || !isPublicPath(source) || kind === 'repository') return;
	const raw = url.split(/[?#]/, 1)[0];
	if (
		raw &&
		(!isPublicPath(raw.replace(/^(?:\/|(?:\.\.?\/)+)/, '').replace(/\/$/, '')) ||
			/%(?:2e|2f|5c)|[{}\p{Cc}\p{Bidi_Control}]/iu.test(raw))
	)
		return;
	if (kind === 'image') {
		if (url !== raw) return;
		return images.get(path.posix.basename(asset).toLowerCase());
	}
	if (kind === 'heading') {
		const page = sources.get(target);
		if (page?.edition === origin.edition)
			return headingChoice(
				links,
				page,
				context.related.get(JSON.stringify([target, links[0].hash]))
			);
	} else if (kind === 'link') {
		return pageChoice(links, editions.get(origin.edition), pages);
	}
}

// Derive the public path from the compiler's source-relative resolution, not
// the review site's deployment base. Never send a query or a template value.
function websiteChoice(items, id, base) {
	const { kind, url, file, source, severity } = items[0];
	if ((kind !== 'link' && kind !== 'image') || !isPublicPath(source)) return;
	const [raw, fragment] = url.split(/#(.*)/s);
	const tail = url.replace(/^(?:\/|(?:\.\.?\/)+)/, '');
	if (!websitePath(tail)) return;
	const ext = path.posix.extname(file);
	const asset = websiteAsset(file);
	if (kind === 'image' && asset !== 'image') return;
	if (asset && (fragment !== undefined || raw.endsWith('/'))) return;
	if (!asset && ext && !/^\.(?:mdx?|markdown|html?|txt|xml|rss|atom)$/i.test(ext)) return;
	let pathname = file + (raw.endsWith('/') ? '/' : '');
	if (documentExtension.test(file))
		pathname = file
			.replace(/(^|\/)index\.(?:mdx?|markdown)$/i, '$1')
			.replace(documentExtension, '');
	// A legacy reference outside the source tree has no trustworthy mount.
	// Offer an empty field for HTML pages, never a path containing traversal.
	const outside = file.startsWith('../') && /\.html?$/i.test(file);
	const proposed = outside ? '' : pathname + (fragment === undefined ? '' : '#' + fragment);
	if (!outside && !websitePath(proposed)) return;
	const scope = [id, severity, items.map((item) => item.label).sort(), proposed];
	const to = websiteTarget(base, proposed, asset);
	return {
		id: hash('sha256', JSON.stringify(scope)).slice(0, 20),
		path: proposed,
		...(asset && { asset }),
		...(to && { to })
	};
}

// Keep separate articles, fragments and queries independent. A reference
// definition used several times in one article needs only one decision.
export function individualLinks(content, compiled, anchors, website) {
	const resources = compiled.unresolvedLinks.filter(({ canRepair }) => canRepair);
	if (!resources.length) return [];
	const context = {
		...pageIndex(compiled.manifest),
		images: imageIndex(content, compiled.assets),
		pages: compiled.pages
	};
	context.related = Map.groupBy(
		compiled.fragments.filter(
			({ source, target, label, canRepair }) =>
				canRepair &&
				!genericLabel.test(label) &&
				context.sources.get(source)?.edition === context.sources.get(target)?.edition
		),
		({ target, hash }) => JSON.stringify([target, hash])
	);
	// The importer can reconstruct generated indexes and reading lists.
	// Dropping the fragment here would hide that recovery from the author.
	const generated = new Set();
	for (const target of new Set(compiled.fragments.map((item) => item.target))) {
		const page = compiled.pages.get(target);
		if (page.generatedSections || (!page.sections.length && generatedMarkers(page.body).length))
			generated.add(target);
	}
	const grouped = Map.groupBy(resources, ({ source, kind, url, target }) =>
		JSON.stringify([source, kind, url, target])
	);
	const links = [];
	const conflicts = new Set();
	for (const [key, items] of grouped) {
		const { source, url, kind, severity, label, target } = items[0];
		const id = hash('sha256', key).slice(0, 12);
		const link = {
			id,
			source,
			kind: kind === 'repository' ? 'link' : kind,
			url,
			label,
			target,
			severity,
			occurrences: items.length
		};
		const fragment = items[0].hash;
		if (kind === 'heading') {
			if (anchors.has(target + '#' + fragment.toLowerCase())) link.action = actions.anchor;
			else if (
				generated.has(target) ||
				(fragment === 'further-reading' && compiled.pages.get(target).furtherReading)
			)
				link.action =
					'Run mark-static import --json and inspect generatedRepairs. Supply rendered Markdown with --generated-docs if needed.';
		}
		if (items[0].sibling)
			link.action =
				'Check the destination in the sibling documentation. Confirm the repository URL, page and section before linking.';
		const choice = !link.action && suggest(items, context);
		if (choice?.action) {
			link.action = choice.action;
			if (url.startsWith('/')) conflicts.add(JSON.stringify([url, choice.destination]));
		} else if (choice) {
			// Bind replay to the reviewed destination and its scope. Neither the
			// deployment base nor the order of unrelated articles affects an ID.
			const scope = [
				id,
				severity,
				items.map((item) => item.label).sort(),
				choice.to,
				choice.destination,
				choice.pageOnly
			];
			link.suggestion = {
				id: hash('sha256', JSON.stringify(scope)).slice(0, 20),
				...choice
			};
		}
		if (website !== undefined) {
			const candidate = websiteChoice(items, id, website);
			if (candidate) link.website = candidate;
		}
		links.push(link);
	}
	// A site-relative URL names the same resource in other articles. A
	// different edition, query or fragment can still have a valid target.
	for (const link of links) {
		if (link.kind !== 'link' || !link.suggestion) continue;
		const { destination } = link.suggestion;
		if (!conflicts.has(JSON.stringify([link.url, destination]))) continue;
		delete link.suggestion;
		link.action =
			'Another article uses this URL in a way that conflicts with ' +
			destination +
			'. Check the intended manual.';
	}
	return links.sort(
		(a, b) => a.severity.localeCompare(b.severity) || b.occurrences - a.occurrences
	);
}
