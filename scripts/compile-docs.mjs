import { isUtf8 } from 'node:buffer';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import {
	isExternalUrl,
	prepareMarkdown,
	resolveFragment
} from '../src/lib/markdown/render-content.js';
import { mappedImages, projectImages } from '../src/lib/reader-project.js';
import { messagesFor } from '../src/lib/messages.js';
import { websiteAsset } from '../src/lib/review-website.js';
import { createContentManifest, isLandingFile, stripOrderPrefix } from './generate-content.mjs';
import { planRedirects } from './redirects.mjs';
import { snippetRoots } from './snippet-roots.mjs';
import { inheritedLink } from './shared-markdown.mjs';
import { labelKey } from '../src/lib/markdown/myst.js';
import { footnoteAdvice, footnoteLabels } from '../src/lib/markdown/footnotes.js';
import { mappedPage, matchPrefixes, prefixPath, urlPrefixes } from './url-prefixes.mjs';
import {
	absent,
	assetDirectory,
	documentExtension,
	documentExtensions,
	filenameKey,
	indexFilenames,
	isPublicPath,
	projectDocument,
	publicEntry,
	resolveDirectory,
	resolveImageRoot,
	imageSource
} from './content-paths.mjs';

export { isPublicPath, publicEntry, resolveImageRoot, imageSource };

export function sourceOf(page) {
	return decodeURIComponent(page.contentFile.slice('/content/'.length));
}

function decode(value) {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function isPublicFile(root, file) {
	return publicEntry(root, file)?.isFile();
}

const imageExtension = /\.(?:avif|gif|jpe?g|png|svg|webp)$/i;

function isAsset(root, file) {
	return !/\.(?:md|mdx|markdown|html?|js|mjs)$/i.test(file) && isPublicFile(root, file);
}

function isScript(root, file) {
	return /\.m?js$/i.test(file) && isPublicFile(root, file);
}

// Index only emitted API declarations, using their final IDs. A local
// declaration wins when several pages document the same object. Otherwise
// there must be exactly one destination in this version and language.
function apiDestinations(pages, prepared, basePath) {
	const editions = new Map();
	for (const page of pages) {
		const { edition, route } = page;
		const { apiTargets, apiReferences } = prepared.get(sourceOf(page));
		if (!apiReferences.length && !apiTargets.length) continue;
		if (!editions.has(edition))
			editions.set(edition, {
				packages: new Set(),
				direct: new Map(),
				aliases: new Map(),
				inherited: new Map()
			});
		const { packages, direct, aliases, inherited } = editions.get(edition);
		for (const { target } of apiReferences) packages.add(target.split('.', 1)[0]);
		function add(index, symbol, id) {
			if (!index.has(symbol)) index.set(symbol, new Map());
			const routes = index.get(symbol);
			routes.set(route, routes.has(route) ? null : '#' + encodeURI(id));
		}
		for (const { symbol, qualified, origin, via, id } of apiTargets) {
			add(direct, symbol, id);
			// A public re-export can be the only page documenting the original
			// name. A directly documented name always takes precedence.
			if (qualified && qualified !== symbol) add(aliases, qualified, id);
			for (const name of via ?? []) add(aliases, name, id);
			// An inherited copy must not compete with the base class's own page.
			if (origin && origin !== qualified) add(inherited, origin, id);
		}
	}
	return ({ edition, route }, symbol) => {
		const index = editions.get(edition);
		const routes =
			index?.direct.get(symbol) ?? index?.aliases.get(symbol) ?? index?.inherited.get(symbol);
		// null is a missing or ambiguous local reference. An unrelated name
		// may be ordinary Markdown or an external type and stays optional.
		if (!routes)
			return symbol.includes('.') && index?.packages.has(symbol.split('.', 1)[0])
				? null
				: undefined;
		if (routes.has(route)) return routes.get(route);
		if (routes.size !== 1) return null;
		const [[target, fragment]] = routes;
		return fragment ? basePath + target + fragment : null;
	};
}

function indexPages(pages, draftPaths, documentsByRoute) {
	const sources = new Map();
	const stems = new Map();
	const routes = new Map();
	const foldedPaths = new Map();
	const shortNames = new Map();
	const glossaries = new Map();
	let declaredHome;
	// Several spellings may refer to one page, but never guess between pages.
	function addPath(index, name, page) {
		const key = name.toLowerCase();
		if (!index.has(key)) index.set(key, page);
		else if (index.get(key) !== page) index.set(key, null);
	}
	for (const page of pages) {
		// A second declaration makes the original site root ambiguous, even
		// if only one of the articles happens to contain a given heading.
		if (!page.edition && !page.draft && page.frontmatter.slug === '/')
			declaredHome = declaredHome === undefined ? page : null;
		const glossary = documentsByRoute.get(page.route).glossary;
		if (glossary) {
			if (!glossaries.has(page.edition)) glossaries.set(page.edition, new Map());
			const terms = glossaries.get(page.edition);
			for (const { id, title, variants } of glossary) {
				const url = page.route + '#' + encodeURI(id);
				for (const term of [title, ...variants]) {
					if (typeof term !== 'string') continue;
					const key = term.trim().toLowerCase();
					terms.set(key, terms.has(key) && terms.get(key) !== url ? null : url);
				}
			}
		}
		const source = sourceOf(page);
		sources.set(source, page);
		const stem = source.replace(documentExtension, '');
		stems.set(stem, stems.has(stem) ? null : page);
		addPath(foldedPaths, stem, page);
		// A directory page can be linked by its filename or its parent folder.
		const home = page.slugPath === page.edition;
		if (home || source !== page.sourcePath) {
			const directory = home ? path.posix.dirname(source) : page.sourcePath;
			const folder = directory === '.' ? '' : directory;
			sources.set(folder, page);
			addPath(foldedPaths, folder, page);
		}
		if (!home) {
			// A folder landing is known by its folder, never by a generic
			// README or index. Preserve API punctuation such as $state and @render.
			const name = path.posix.basename(source === page.sourcePath ? stem : page.sourcePath);
			const prefix = page.edition + '/';
			const plain = stripOrderPrefix(name);
			addPath(shortNames, prefix + name, page);
			addPath(shortNames, prefix + plain, page);
			addPath(shortNames, prefix + path.posix.basename(page.route), page);
			if (!isLandingFile(source)) {
				const ext = path.posix.extname(source);
				addPath(shortNames, prefix + name + ext, page);
				addPath(shortNames, prefix + plain + ext, page);
			}
		}
		routes.set(page.route, page);
	}
	for (const draft of draftPaths) foldedPaths.set(draft.toLowerCase(), null);
	return { sources, stems, routes, foldedPaths, shortNames, glossaries, declaredHome };
}

function shortPage(context, page, pathname, file) {
	// A directory, leading slash or ./ explicitly scopes a link. Don't
	// discard that information by looking up only its final path segment.
	if (pathname.includes('/') || !isPublicPath(pathname)) return;
	const ext = path.posix.extname(pathname).toLowerCase();
	if (ext && ext !== '.html' && !documentExtension.test(ext)) return;
	const name = pathname.replace(/\.html$/i, '');
	if (isLandingFile(name) || isLandingFile(name + '.md')) return;
	const match = context.shortNames.get((page.edition + '/' + name).toLowerCase());
	if (!match) return;
	const stem = file.replace(/\.(?:mdx?|markdown|html)$/i, '');
	if (context.foldedPaths.get(stem.toLowerCase()) === null) return;
	// A real file, directory, symlink or unpublished source at the requested
	// location must never silently become a link into a different section.
	if (!absent(context.contentRoot, file)) return;
	if (
		!documentExtension.test(ext) &&
		documentExtensions.some((suffix) => !absent(context.contentRoot, stem + suffix))
	)
		return;
	return match;
}

function glossaryLink(terms, label) {
	if (!terms || !label) return;
	const word = label.toLowerCase();
	if (terms.has(word)) return terms.get(word);
	const singular = [
		word.replace(/s$/, ''),
		word.replace(/ies$/, 'y'),
		word.replace(/(ch|sh|s|x|z)es$/, '$1')
	];
	const matches = new Set(singular.filter((key) => terms.has(key)).map((key) => terms.get(key)));
	if (matches.size === 1) return matches.values().next().value;
}

// Exact sources and routes have already won. Only change the spelling of a
// complete, public filename, including its extension. A protected or ambiguous
// match must also prevent a later search by basename or landing alias.
function casePage(context, { raw, file, asset, absolute }) {
	if (!referenceTail(raw) || !isPublicPath(file)) return;
	let name = file;
	let actual = context.filename(file);
	if (actual === undefined && asset !== file) {
		if (!absent(context.contentRoot, file)) return null;
		name = asset;
		actual = context.filename(asset);
	}
	if (actual === undefined) return;
	const page = actual && context.sources.get(actual);
	if (!page || page.draft) return null;
	// In standalone sites /content/... can point back into static/content.
	if (
		absolute &&
		path.join(context.staticRoot, file) !== path.join(context.contentRoot, name) &&
		!absent(context.staticRoot, file)
	)
		return null;
	// A secondary README must not claim the chosen landing's aliases.
	if (isLandingFile(actual) && page.slugPath !== page.edition && page.sourcePath === actual)
		return null;
	return page;
}

function resourcePath(source, url, contentRoot, key, repairs) {
	const [, raw, suffix] = url.match(/^([^?#]*)(.*)$/s);
	const pathname = decode(raw);
	const absolute = pathname.startsWith('/');
	const file = path.posix
		.normalize(absolute ? pathname.slice(1) : path.posix.join(path.posix.dirname(source), pathname))
		.replace(/\/$/, '')
		.replace(/^\.$/, '');
	// GitHub links often start at the repository root, not the Markdown root.
	const prefix = file.split('/', 1)[0];
	const rooted =
		absolute &&
		file.includes('/') &&
		(prefix === 'content' || prefix === 'docs' || prefix === path.basename(contentRoot));
	let asset = rooted ? file.slice(prefix.length + 1) : file;
	if (key === 'src' && imageExtension.test(file)) {
		if (!isLandingFile(source)) asset = directoryRelative(source, pathname, file) ?? asset;
		else if (
			raw.startsWith('../') &&
			!repairs?.has(JSON.stringify([source, 'image', url])) &&
			(file.startsWith('../') || absent(contentRoot, file))
		) {
			// A copied landing may still point above its new folder. Retry
			// the entire image path beside it, without probing parent folders.
			const tail = referenceTail(raw);
			const local = tail && path.posix.join(path.posix.dirname(source), tail);
			if (local && isPublicFile(contentRoot, local)) asset = local;
		}
	}
	return { raw, suffix, pathname, absolute, file, asset };
}

// Some generators write topic.md as topic/index.html. A link from that
// page can have one more ../ than a source-relative link. Only retry paths
// that would otherwise leave the content tree. Never read above its root.
function directoryRelative(source, pathname, file) {
	if (!file.startsWith('../') || !pathname.startsWith('../') || isLandingFile(source)) return;
	const local = path.posix.join(source, pathname).replace(/\/$/, '');
	if (isPublicPath(local)) return local;
}

// Check the original spelling before inferring a destination. Only literal
// leading relative steps may precede the public path, never hidden segments
// removed by normalization or encoded separators.
function referenceTail(raw) {
	if (/%2f/i.test(raw)) return;
	const tail = decode(raw.replace(/^(?:\/|(?:\.\.?\/)+)/, ''));
	if (isPublicPath(tail) && !/[%?#\p{Cc}\p{Bidi_Control}]/u.test(tail)) return tail;
}

// Only literal directory steps can identify the root by normalization.
function rootReference(raw) {
	return raw === '/' || /^\.{1,2}(?:\/\.{1,2})*\/?$/.test(raw);
}

// Do not let a normalized path opt into an inferred mapping. For example,
// /private/../logo.png and /logo.png have the same normalized asset key.
function canInfer(context, resource, heading = false) {
	const { raw, file, asset } = resource;
	if (!context.autoRepair || !raw || raw === '/') return true;
	if (!referenceTail(raw.replace(/\/$/, ''))) return false;
	// A heading's target page has already been resolved, including through
	// directory-relative links such as ../advanced/transports#asgitransport.
	if (heading) return true;
	if (!isPublicPath(file)) return false;
	if (isDraftPath(context, asset.replace(documentExtension, ''))) return false;
	return absent(context.contentRoot, asset) || !!publicEntry(context.contentRoot, asset);
}

// A copied site can retain its old deployment prefix in image URLs. Require
// a unique path under the Markdown root, keeping at least one directory.
function prefixedImage(context, source, url, { raw, file, asset }) {
	const { contentRoot, staticRoot, imageRoot, linkRepairs } = context;
	if (
		!raw.startsWith('/') ||
		!imageExtension.test(asset) ||
		!referenceTail(raw) ||
		linkRepairs.has(JSON.stringify([source, 'image', url])) ||
		!absent(contentRoot, file) ||
		(file !== asset && !absent(contentRoot, asset)) ||
		!absent(staticRoot, file) ||
		(imageRoot && !absent(imageRoot, asset))
	)
		return;

	let match;
	const last = asset.lastIndexOf('/');
	for (let i = asset.indexOf('/'); i >= 0 && i < last; i = asset.indexOf('/', i + 1)) {
		const candidate = asset.slice(i + 1);
		if (absent(contentRoot, candidate)) continue;
		// Stop at conflicting files, symlinks or inaccessible path components.
		if (match || !isPublicFile(contentRoot, candidate)) return;
		match = candidate;
	}
	return match;
}

function rasterImage(file) {
	return imageExtension.test(file) && !/\.svg$/i.test(file);
}

// Discovery checks literal references against a trusted sibling directory.
// Saved imports and exports also pin the reviewed list of filenames.
export function resolveSiblingMedia(contentRoot, setting, discovering = false) {
	if (setting === undefined) return;
	const { dir, files } = setting ?? {};
	if (typeof dir !== 'string') throw new Error('siblingMedia requires a relative dir.');
	const root = resolveDirectory(contentRoot, dir, 'siblingMedia');
	if (discovering && files === undefined) return { root };
	if (!Array.isArray(files) || !files.every((file) => isPublicPath(file) && rasterImage(file)))
		throw new Error('siblingMedia.files must list the reviewed raster image filenames.');
	return { root, files: new Set(files) };
}

// Only a literal reference leaving the manual by one directory can use
// its sibling folder. Never use it for absolute URLs, downloads or SVGs.
function siblingImage(context, source, url, { raw, file }) {
	const folder = /^(?:\.\.\/)+(assets|media)\//.exec(raw)?.[1];
	if (!folder) return;
	const root = folder === 'assets' ? context.siblingAssets : context.siblingMedia?.root;
	if (
		!root ||
		!rasterImage(file) ||
		context.linkRepairs.has(JSON.stringify([source, 'image', url]))
	)
		return;
	const output = referenceTail(raw);
	if (!output || '../' + output !== file || !absent(context.contentRoot, output)) return;
	const relative = output.slice(folder.length + 1);
	if (folder === 'media' && context.siblingMedia.files?.has(relative) === false) return;
	const stat = publicEntry(root, relative, { stayInCheckout: true });
	if (!stat?.isFile()) return;
	const absolute = path.join(root, relative);
	context.watchImage?.(absolute);
	return { output, file: absolute, sibling: true };
}

function resolveAsset(context, source, url, key, resource) {
	const { contentRoot, staticRoot, imageRoot } = context;
	const { asset, file, absolute } = resource;
	// A single page can sit at a repository root. Only stage images named
	// literally by this page, never downloads or inferred sibling paths.
	if (context.singleFile) {
		const name = resource.pathname.replace(/^(?:\/|(?:\.\/)+)/, '');
		if (!imageExtension.test(name) || !isPublicPath(name)) return;
		const [first, ...rest] = name.split('/');
		let entry = publicEntry(contentRoot, first);
		if (rest.length)
			entry = entry?.isDirectory()
				? publicEntry(path.join(contentRoot, first), rest.join('/'), { stayInCheckout: true })
				: undefined;
		const target = path.join(contentRoot, name);
		if (entry?.isFile() || absent(contentRoot, name)) context.watchImage?.(target);
		if (entry?.isFile()) return { output: name, file: target };
		return;
	}
	// Stage all references to the same local image or download under its
	// actual name. Do not broaden the lookup to static or repository roots.
	if (websiteAsset(asset)) {
		const actual = context.filename(asset);
		if (actual === null) return;
		if (actual && actual !== asset) {
			if (!referenceTail(resource.raw) || !isPublicPath(file) || !isAsset(contentRoot, actual))
				return;
			return { output: actual, file: path.join(contentRoot, actual), corrected: true };
		}
	}
	if (isAsset(contentRoot, asset)) return { output: asset, file: path.join(contentRoot, asset) };
	if (!absolute) return key === 'src' && siblingImage(context, source, url, resource);
	if (isAsset(staticRoot, file)) return { static: true };
	if (key !== 'src') return;

	const image =
		imageRoot && canInfer(context, resource) && imageSource(contentRoot, imageRoot, asset);
	if (image) return { output: asset, file: image };
	const output = prefixedImage(context, source, url, resource);
	if (!output) return;
	context.onImageRepair?.({ source, from: url, to: output, asset });
	return { output, file: path.join(contentRoot, output) };
}

// Only a relative image inside a recovered document can refer to its
// companions. Do not retry traversal, normalized aliases or arbitrary trees.
function repositoryImage(context, source, url, { raw, asset, suffix }) {
	const root = context.prepared.get(source).includes?.repositoryRoot;
	if (
		!root ||
		!imageExtension.test(asset) ||
		!absent(context.contentRoot, asset) ||
		context.linkRepairs.has(JSON.stringify([source, 'image', url]))
	)
		return;
	const name = referenceTail(raw);
	if (
		!name ||
		decode(raw.replace(/^\.\//, '')) !== name ||
		(name.includes('/') && !/^(?:assets|images|img|media)\//.test(name))
	)
		return;
	const file = path.join(root, name);
	const stat = publicEntry(root, name);
	if (stat?.isFile() || absent(root, name)) context.watchImage?.(file);
	if (!stat?.isFile()) return;
	let data;
	if (/\.svg$/i.test(name)) {
		// An external SVG must never become a same-origin document. Embed
		// only in the image context, after normal HTML sanitization.
		if (stat.size > 1024 * 1024 || stat.size > context.svgRemaining) return;
		const bytes = readFileSync(file);
		if (!isUtf8(bytes) || bytes.includes(0)) return;
		const svg = bytes.toString();
		if (
			!/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(svg) ||
			/<(?:script|foreignObject)\b|\son\w+\s*=|<!DOCTYPE/i.test(svg)
		)
			return;
		context.svgRemaining -= bytes.length;
		const fragment = suffix.includes('#') ? suffix.slice(suffix.indexOf('#')) : '';
		data = 'data:image/svg+xml;base64,' + bytes.toString('base64') + fragment;
	}
	// A site image such as /demo.png can share the spelling of a relative
	// README image. Preserve both destinations regardless of article order.
	const site = imageSource(context.contentRoot, context.imageRoot, asset);
	const output = site && site !== file ? 'repository-images/' + asset : asset;
	if (output !== asset && !absent(context.contentRoot, output)) return;
	context.repositoryImages.set(name, file);
	return { file, output, data };
}

function missingLanding(context, raw, file, asset, absolute) {
	if (!isLandingFile(asset) || !referenceTail(raw)) return;
	const folder = asset.includes('/') ? path.posix.dirname(asset) : '';
	const page = context.sources.get(folder);
	// Use the manifest's chosen landing, never an arbitrary child, a file
	// mistaken for a directory or a generated homepage.
	if (!page || page.draft || context.draftPaths.has(folder)) return;
	if (page.slugPath !== page.edition && page.sourcePath === sourceOf(page)) return;
	// On a case-sensitive host a differently cased draft or secondary page
	// can look absent. Only the landing itself may match the requested stem.
	const stem = asset.replace(documentExtension, '').toLowerCase();
	const sibling = context.foldedPaths.get(stem);
	if (sibling !== undefined && sibling !== page) return;
	const sameName = sourceOf(page).toLowerCase() === asset.toLowerCase();
	if (
		!absent(context.contentRoot, asset) &&
		!(sameName && isPublicFile(context.contentRoot, asset))
	)
		return;
	if (asset !== file && !absent(context.contentRoot, file)) return;
	if (absolute && !absent(context.staticRoot, file)) return;
	return page;
}

function indexParent(name) {
	if (path.posix.basename(name).toLowerCase() !== 'index') return;
	return name.includes('/') ? path.posix.dirname(name) : '';
}

function isDraftPath({ draftPaths }, file) {
	const stem = file.replace(/\.html$/i, '');
	return draftPaths.has(stem) || draftPaths.has(indexParent(stem));
}

// A clean URL can name a single file or a directory landing. Keep index.html
// and index/ aliases out of the source map so redirects and real files win.
function cleanPage(context, file, asset, absolute) {
	const { sources, stems, routes, contentRoot, staticRoot } = context;
	const extension = path.posix.extname(file);
	const versioned = /(?:^|[-_/])v?\d+\.\d+(?:\.(?:\d+|x))?$/i.test(file);
	if (!isPublicPath(file) || (extension && !versioned && !/^\.html$/i.test(extension))) return;
	if (absolute && file === 'content') return;

	function lookup(name) {
		const stem = name.replace(/\.html$/i, '');
		if (absolute && routes.has('/' + stem)) return routes.get('/' + stem);
		// When both exist, guide.html names guide.md and guide/index.html
		// names the directory. A null stem means multiple published files.
		if (stems.has(stem)) return stems.get(stem);
		if (isDraftPath(context, name) || documentExtension.test(stem)) return null;
		if (sources.has(stem)) return sources.get(stem);
		const parent = indexParent(stem);
		if (parent !== undefined) {
			if (documentExtension.test(parent)) return null;
			if (absolute && routes.has('/' + parent)) return routes.get('/' + parent);
			if (sources.has(parent)) return sources.get(parent);
			if (stems.has(parent)) return stems.get(parent);
		}
		// A site may publish the same slug without our /content prefix.
		const clean = parent ?? stem;
		return routes.get('/content/' + clean) ?? context.foldedPaths.get(clean.toLowerCase());
	}

	let match = lookup(file);
	if (match === undefined && asset !== file) match = lookup(asset);
	if (
		match === undefined &&
		absolute &&
		(file === 'docs' || file === path.basename(contentRoot)) &&
		!publicEntry(contentRoot, file)
	)
		match = routes.get('/');
	if (!match) return match;
	if (
		isPublicFile(contentRoot, asset) ||
		(asset !== file && isPublicFile(contentRoot, file)) ||
		(absolute && isPublicFile(staticRoot, file))
	)
		return null;
	return match;
}

// A renamed copy can still use the original folder as a URL prefix, e.g.
// /guide/index.html for packages/guide. Never shadow a local directory.
function repositoryPage(context, { raw, file, asset, absolute }) {
	const { repositoryPath, contentRoot, sources, routes } = context;
	if (!absolute || !repositoryPath || repositoryPath === '.' || file !== asset) return;
	const prefix = path.posix.basename(repositoryPath);
	if (file !== prefix && !file.startsWith(prefix + '/')) return;
	if (referenceTail(raw.replace(/\/$/, '')) !== file || !absent(contentRoot, prefix)) return;
	if (isDraftPath(context, file.replace(documentExtension, ''))) return;
	if (file === prefix) return routes.get('/');
	const local = file.slice(prefix.length + 1);
	return sources.get(local) ?? cleanPage(context, local, local, true);
}

// API reference definitions often outlive the parameter list in a heading.
// Require both the reference label and the old fragment to identify the symbol.
function matchesApiHeading(title, label, hash) {
	const symbol = /^((?:\w+\.)*)(\w+)([<(]|$)/.exec(title);
	if (!symbol || symbol[2] !== label) return false;
	const namespace = symbol[1].replaceAll('.', '');
	const name = namespace + label;
	if (symbol[3]) {
		if (hash === name) return true;
		if (!hash.startsWith(name)) return false;
		// A shared prefix alone could refer to a different, longer name.
		const args = new Set(title.slice(symbol[0].length).split(/\W+/));
		return hash
			.slice(name.length)
			.split('-')
			.some((term) => term && args.has(term));
	}
	// A qualified type without parameters can have a stray character
	// inside its name. The namespace and the label must still be exact.
	if (!namespace || !hash.startsWith(namespace) || hash.length !== name.length + 1) return false;
	let i = namespace.length;
	while (hash[i] === name[i]) i++;
	return i > namespace.length && i < name.length && hash.slice(i + 1) === name.slice(i);
}

function resolveApiReference(anchors, headings, references, url) {
	const labels = Object.keys(references).filter((label) => references[label].href === url);
	if (labels.length !== 1 || !/^[a-z_]\w*$/.test(labels[0])) return;
	const hash = url.slice(1).toLowerCase();
	const matches = headings.filter(
		({ title, id }) => anchors.has(id) && matchesApiHeading(title.toLowerCase(), labels[0], hash)
	);
	if (matches.length === 1) return matches[0].id;
	if (!matches.length) return;

	// Consecutive overloads can share an explicitly named parent section.
	// Never choose an arbitrary signature or a generic enclosing section.
	const start = headings.indexOf(matches[0]);
	const parent = headings[start - 1];
	if (!parent || !anchors.has(parent.id)) return;
	const symbol = matches[0].title.split('(')[0];
	if (
		!matches.every(
			(heading, i) =>
				heading === headings[start + i] &&
				heading.depth === parent.depth + 1 &&
				heading.title.startsWith(symbol + '(')
		)
	)
		return;
	const parts = symbol.toLowerCase().split('.');
	const name = parts.pop();
	const section = parent.title.toLowerCase();
	if (name === section || (parts.length && name === parts.at(-1) + section)) return parent.id;
}

// Key aliases by the missing destination, regardless of which page linked
// there. A fragment-only replacement belongs to the original target page.
function resolveAlias(context, page, target, key, suffix) {
	const alias = context.fragmentAliases?.[key];
	if (alias === undefined) return;
	const match = typeof alias === 'string' && /^([^#]*)#(.+)$/.exec(alias);
	const replacement = match && (match[1] ? context.sources.get(match[1]) : target);
	if (replacement) {
		const id = resolveFragment(context.prepared.get(sourceOf(replacement)), match[2]);
		const query = suffix.split('#')[0];
		if (id)
			return (
				(replacement === page ? '' : context.basePath + replacement.route) +
				query +
				'#' +
				encodeURI(id)
			);
	}
	context.report(
		'error',
		'alias',
		'Invalid fragment alias for ' + key + ': ' + alias,
		sourceOf(page),
		key
	);
	return context.preview
		? { reason: 'Invalid fragment alias', severity: 'error', href: null }
		: null;
}

export function repositoryDirectory(contentRoot, setting) {
	if (setting === '.') return setting;
	if (setting !== undefined && !isPublicPath(setting))
		throw new Error('site.repositoryPath must be a repository-relative directory.');
	const directory = setting ?? path.basename(contentRoot);
	if (isPublicPath(directory)) return directory;
}

function repositoryBase(url) {
	if (typeof url !== 'string' || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/i.test(url)) return;
	return url.replace(/\/$/, '').replace(/\.git$/, '');
}

function repositoryLink(repository, file, suffix) {
	const kind = file.endsWith('/') ? 'tree' : 'blob';
	const encoded = file.replace(/\/$/, '').split('/').map(encodeURIComponent).join('/');
	return repository + '/' + kind + '/HEAD/' + encoded + suffix;
}

// Only offer a destination to the repair pass. It must still verify the
// target in the checkout before saving a source-specific link.
function checkoutLink(context, source, { absolute, file, raw, suffix }) {
	const { repository, repositoryPath, contentRoot, siblings } = context;
	if (!repository || !repositoryPath || /[\\\p{Cc}\p{Bidi_Control}]/u.test(suffix)) return;
	// Included project documents can reference another root file, e.g.
	// CONTRIBUTING.md linking to /CHANGELOG.md. Never expose a local draft.
	if (absolute) {
		if (raw !== '/' + file || !projectDocument(file) || !absent(contentRoot, file)) return;
		return { target: file, directory: false, href: repositoryLink(repository, file, suffix) };
	}
	const tail = referenceTail(raw.replace(/\/$/, ''));
	if (!tail) return;
	let directory = raw.endsWith('/');
	let target;
	if (file.startsWith('../')) {
		if (!directory && !/\.(?:html?|py|rs|go|sh)$/i.test(file)) return;
		if (!raw.startsWith('../')) return;
		target = path.posix.join(repositoryPath, file);
		if (
			!isPublicPath(target) ||
			target === repositoryPath ||
			target.startsWith(repositoryPath + '/')
		)
			return;
	} else {
		if (
			siblings?.directory !== repositoryPath ||
			!/^examples\/[\w-]+$/.test(tail) ||
			context.foldedPaths.get(file.toLowerCase()) === null ||
			!absent(contentRoot, file) ||
			documentExtensions.some((ext) => !absent(contentRoot, file + ext))
		)
			return;
		target = siblings.frameworkExample(source, file);
		if (!target) return;
		directory = true;
	}
	return {
		target,
		directory,
		href: repositoryLink(repository, directory ? target + '/' : target, suffix)
	};
}

// Only explicitly mapped repository paths may stand in for missing files
// and directories. Never probe outside the Markdown tree for examples.
function repositoryLinks(entries = {}) {
	if (!entries || typeof entries !== 'object' || Array.isArray(entries))
		throw new Error('repositoryLinks must map link paths to repository paths.');
	const links = new Map();
	for (const [key, file] of Object.entries(entries)) {
		if (!isPublicPath(key) || typeof file !== 'string' || !isPublicPath(file.replace(/\/$/, '')))
			throw new Error('Invalid repositoryLinks entry: ' + key);
		links.set(key, file);
	}
	return links;
}

// Exact replacements take priority over a mounted companion site. Only a
// trailing /* opts in to forwarding nested paths, queries and fragments.
function externalLinks(entries = {}) {
	if (!entries || typeof entries !== 'object' || Array.isArray(entries))
		throw new Error('externalLinks must map missing link destinations to HTTPS URLs.');
	const links = new Map();
	const mounts = [];
	for (const [key, url] of Object.entries(entries)) {
		const mount = key.endsWith('/*');
		const name = mount ? key.slice(0, -2) : key.split(/[?#]/, 1)[0];
		if (
			!isPublicPath(name) ||
			name.includes('*') ||
			typeof url !== 'string' ||
			!/^https:\/\//i.test(url) ||
			!URL.canParse(url) ||
			(mount && (/[?#]/.test(name + url) || !url.endsWith('/')))
		)
			throw new Error('Invalid externalLinks entry: ' + key);
		if (mount) mounts.push([name, url]);
		else links.set(key, url);
	}
	mounts.sort(([a], [b]) => b.length - a.length);
	return (file, suffix, pathname) => {
		const exact = links.get(file + suffix);
		if (exact || pathname === undefined || !mounts.length || !isPublicPath(file)) return exact;
		// Encode each segment separately. A path from Markdown can never
		// replace the configured origin or escape its directory.
		for (const [prefix, base] of mounts) {
			if (file === prefix) return base + suffix;
			if (!file.startsWith(prefix + '/')) continue;
			const tail = file
				.slice(prefix.length + 1)
				.split('/')
				.map(encodeURIComponent)
				.join('/');
			return base + tail + (pathname.endsWith('/') ? '/' : '') + suffix;
		}
	};
}

function fallbackImageAlts(entries = {}) {
	const map = new Map();
	if (!entries || typeof entries !== 'object' || Array.isArray(entries))
		throw new Error('fallbackImageAlts must map Markdown source paths to image alternatives.');
	for (const [source, images] of Object.entries(entries)) {
		if (!images || typeof images !== 'object' || Array.isArray(images))
			throw new Error(source + ': fallbackImageAlts must map image URLs to text.');
		const alts = new Map();
		for (const [url, text] of Object.entries(images)) {
			if (typeof text !== 'string' || !text.trim())
				throw new Error(source + ': fallbackImageAlts must contain non-empty strings.');
			alts.set(url, text.trim());
		}
		map.set(source, alts);
	}
	return map;
}

// A manual repair belongs to a specific article and spelling. A link and
// an image with the same URL can have entirely different destinations.
function linkRepairs(entries = []) {
	if (!Array.isArray(entries)) throw new Error('linkRepairs must be an array.');
	const repairs = new Map();
	for (const entry of entries) {
		const { source, kind, from, to } = entry ?? {};
		if (
			!isPublicPath(source) ||
			!['link', 'heading', 'image'].includes(kind) ||
			typeof from !== 'string' ||
			!from ||
			isExternalUrl(from) ||
			typeof to !== 'string' ||
			!to ||
			to.trim() !== to ||
			/[\\\p{Cc}\p{Bidi_Control}]/u.test(to)
		)
			throw new Error('Invalid linkRepairs entry.');
		const key = JSON.stringify([source, kind, from]);
		if (repairs.has(key)) throw new Error('Duplicate linkRepairs entry for ' + source);
		repairs.set(key, to);
	}
	return repairs;
}

// Stage the file and write its URL from the same public path. Ejected
// sources still need the original spelling used by the Markdown.
function publishAsset(context, output, file) {
	const dir = path.posix.dirname(output);
	const name =
		dir === '.' ? output : assetDirectory(dir, context.routeDirectories) + output.slice(dir.length);
	if (context.assets.has(name) && context.assets.get(name) !== file) return;
	context.assets.set(name, file);
	context.sourceAssets?.set(output, file);
	return context.basePath + '/content/' + name.split('/').map(encodeURIComponent).join('/');
}

// Resolve directly against published content. Never chain repairs, follow
// redirects, or forward the old query to a replacement on another site.
function repairDestination(context, kind, target, to, suffix) {
	if (isExternalUrl(to)) {
		const url = URL.parse(to);
		if (/^https:\/\/[^/\s]/i.test(to) && url && !url.username && !url.password) return url.href;
		return;
	}
	const { basePath, contentRoot } = context;
	if (kind === 'image') {
		if (!imageExtension.test(to)) return;
		const match = context.filename(to);
		const file = match ?? to;
		if (match === null || !isPublicFile(contentRoot, file)) return;
		return publishAsset(context, file, path.join(contentRoot, file));
	}
	const [name, fragment] = to.split(/#(.*)/s);
	const page = name.startsWith('/')
		? context.routes.get(name)
		: context.sources.get(name || (kind === 'heading' ? target : undefined));
	if (!page) return;
	const destination = basePath + page.route + suffix.split('#')[0];
	if (fragment === undefined) return destination;
	const id = resolveFragment(context.prepared.get(sourceOf(page)), decode(fragment));
	if (id) return destination + '#' + encodeURI(id);
}

function repairable(context, asset) {
	// Malformed links containing embedded URLs and outside references are
	// literal text. Never interpret them as local filesystem paths.
	if (asset.includes(':/')) return true;
	if (asset.startsWith('../')) return isPublicPath(asset.replace(/^(?:\.\.\/)+/, ''));
	return (
		absent(context.contentRoot, asset) || !!publicEntry(context.contentRoot, asset)?.isDirectory()
	);
}

// Local framework pages, examples and explicit repairs have priority.
// Only retry a literal relative URL inherited from the original Markdown.
function sharedDestination(context, shared, page, resource, url, hash, kind) {
	const { absolute, raw, pathname, suffix } = resource;
	if (
		absolute ||
		!referenceTail(raw.replace(/\/$/, '')) ||
		/[\\\p{Cc}\p{Bidi_Control}]/u.test(suffix) ||
		!inheritedLink(shared, url)
	)
		return;
	const { sources, repository, siblings, contentRoot } = context;
	const origin = shared.setting.file;
	if (origin) {
		const name = path.posix.join(path.posix.dirname(origin), pathname).replace(/\/$/, '');
		if (!isPublicPath(name)) return;
		if (kind === 'image') {
			if (
				!imageExtension.test(name) ||
				!publicEntry(contentRoot, name, { stayInCheckout: true })?.isFile()
			)
				return;
			const href = publishAsset(context, name, path.join(contentRoot, name));
			if (href) return { href: href + suffix };
			return;
		}
		// Combined manuals can publish both guides under custom routes.
		const local = sources.get(name) ?? cleanPage(context, name, name, false);
		if (local && !local.draft && local.edition === page.edition) {
			const id = hash && resolveFragment(context.prepared.get(sourceOf(local)), hash);
			if (!hash || id)
				return {
					href:
						context.basePath + local.route + suffix.split('#')[0] + (id ? '#' + encodeURI(id) : '')
				};
		}
	}
	if (
		(kind !== 'link' && kind !== 'heading') ||
		!repository ||
		!siblings ||
		siblings.directory !== context.repositoryPath
	)
		return;
	const target = siblings.inherited(shared.ref, resource, hash, kind === 'heading');
	if (target)
		return {
			checkout: {
				target: target.replace(/\/$/, ''),
				directory: target.endsWith('/'),
				href: repositoryLink(repository, target, suffix)
			}
		};
}

function mystHref(context, page, { route, id }) {
	const fragment = id ? '#' + encodeURI(id) : '';
	return id && route === page.route ? fragment : context.basePath + route + fragment;
}

function resolveResource(context, page, resource, nearby) {
	const { url, key } = resource;
	if (resource.myst) {
		const source = sourceOf(page);
		const destination = context.mystEditions.get(page.edition).resolve(source, resource.myst);
		if (destination) return mystHref(context, page, destination);
		const target = '{' + resource.myst.role + '} ' + url;
		context.record(source, 'myst-reference', target);
		context.report(
			'linkWarning',
			'myst-reference',
			source +
				': unresolved MyST reference: ' +
				target +
				'. Publish a unique label or document in this edition.',
			source,
			target
		);
		return null;
	}
	if (key === 'src' && context.readerImages) {
		const image = context.readerImages.get(sourceOf(page))?.get(url);
		if (image) {
			const file = path.join(context.contentRoot, image.path);
			context.watchImage?.(file);
			const href = publishAsset(context, image.path, file);
			if (!href) throw new Error('Conflicting reader image path: ' + image.path);
			return href;
		}
	}
	const resolved = isExternalUrl(url) ? url : resolveLocalResource(context, page, resource, nearby);
	// Prerendering parses even off-site URLs. Check the final destination
	// here because a local-looking label can resolve to a remote reference.
	if (typeof resolved !== 'string' || !isExternalUrl(resolved) || URL.canParse(resolved))
		return resolved;
	const source = sourceOf(page);
	const reason = key === 'src' ? 'Invalid image URL' : 'Invalid link URL';
	context.report('linkError', 'url', `${source}: ${reason}: ${resolved}`, source, resolved);
	return context.preview
		? { kind: 'url', reason, severity: 'error', href: null, destination: resolved }
		: null;
}

function resolveLocalResource(
	context,
	page,
	{ url, key, label, shortcode, implicit, repositoryImage: fromRepository },
	nearby
) {
	const { basePath, sources, routes, contentRoot, staticRoot } = context;
	const source = sourceOf(page);
	const resource = resourcePath(source, url, contentRoot, key, context.linkRepairs);
	const { raw, suffix, pathname, absolute, file, asset } = resource;
	const hash = decode(url.split('#').slice(1).join('#'));
	let missingPath, sibling, caseMatch;
	// A folder's README links to children from inside the folder. A paired
	// sibling file (guide.md next to guide/) still links from its parent.
	const landing = page.slugPath === page.edition || page.sourcePath === path.posix.dirname(source);
	const route = absolute
		? '/' + file
		: path.posix.resolve(landing ? page.route : path.posix.dirname(page.route), pathname);
	function reviewed(kind, target) {
		if (!context.linkRepairs.size) return;
		const type = kind === 'repository' ? 'link' : kind;
		const to = context.linkRepairs.get(JSON.stringify([source, type, url]));
		if (to === undefined) return;
		const href = repairDestination(context, type, target, to, suffix);
		if (href) return href;
		const message =
			'Invalid linkRepairs destination for ' + source + '. Choose a published target or HTTPS URL.';
		if (!context.preview) throw new Error(message);
		context.report('error', kind, message, source, target, hash);
		return { reason: 'Invalid repair destination', severity: 'error', href: null };
	}

	// Live and static previews mark broken destinations. A page fallback
	// remains usable, and configuration and output errors still block builds.
	function problem(level, kind, reason, target, fallback = null) {
		const severity = level === 'linkWarning' ? 'warning' : 'error';
		const heading = kind === 'heading';
		const shared = context.documentsByRoute.get(page.route).shared;
		const rootFragment = (heading || kind === 'link') && !!hash && !file && rootReference(raw);
		if (
			(context.onMissing || context.linkRepairs.size || rootFragment || shared) &&
			(heading || !isDraftPath(context, asset.replace(documentExtension, '')))
		) {
			const canRepair =
				heading ||
				kind === 'repository' ||
				rootFragment ||
				(caseMatch !== null && repairable(context, asset));
			const replacement = canRepair && reviewed(kind, target);
			if (replacement) return replacement;
			// A generated overview can replace the original homepage, including
			// an empty index. Check the original article only after the actual
			// destination, configured aliases and individual repairs have failed.
			const home = context.declaredHome;
			if (rootFragment && !page.edition && context.homepage.overview && home) {
				const id = resolveFragment(context.prepared.get(sourceOf(home)), hash);
				if (id) return basePath + home.route + suffix.split('#')[0] + '#' + encodeURI(id);
			}
			let checkout;
			if (kind === 'link' && canRepair) {
				if (sibling && context.repository)
					checkout = { target: sibling, href: repositoryLink(context.repository, sibling, suffix) };
				else if (sibling === undefined) checkout = checkoutLink(context, source, resource);
			}
			if (
				shared?.body &&
				(heading || kind === 'link' || kind === 'image') &&
				canRepair &&
				!checkout &&
				sibling === undefined
			) {
				const inherited = sharedDestination(context, shared, page, resource, url, hash, kind);
				if (inherited?.href) return inherited.href;
				checkout = inherited?.checkout;
			}
			if (sibling !== undefined || checkout || canInfer(context, resource, heading)) {
				const prefixMatches = missingPath && [];
				if (missingPath && canRepair) {
					const links = context.prefixLinks;
					if (!links.has(missingPath)) links.set(missingPath, []);
					links.get(missingPath).push({ source, hash, prefixMatches });
				}
				context.onMissing?.({
					source,
					url,
					file,
					hash,
					label,
					kind,
					severity,
					canRepair,
					...(checkout && { checkout }),
					...(sibling !== undefined && { sibling: true }),
					...(heading
						? { target, headings: context.prepared.get(target).headings }
						: { key, asset, absolute, prefixMatches, nearby })
				});
			}
		}
		const error = severity === 'error';
		// Count the links that really lose their destination, after repairs.
		// A warning with a working page fallback still leaves a usable link.
		if (!error && key === 'href')
			context.record(source, fallback === null ? 'removed-link' : 'page-fallback', url);
		context.report(level, kind, `${source}: ${reason}: ${url}`, source, target, hash);
		return context.preview ? { kind, reason, severity, href: error ? null : fallback } : fallback;
	}
	const missing = (kind, reason, target, fallback) =>
		problem('linkError', kind, reason, target, fallback);
	const warn = (kind, reason, target, href = null) =>
		problem('linkWarning', kind, reason, target, href);

	function pageLink(target, destination = raw ? basePath + target.route : '') {
		if (!hash) return destination + suffix;
		const prepared = context.prepared.get(sourceOf(target));
		let id = resolveFragment(prepared, hash);
		if (!id && canInfer(context, resource, true)) {
			const alias = resolveAlias(context, page, target, sourceOf(target) + '#' + hash, suffix);
			if (alias !== undefined) return alias;
		}
		if (!id && url.startsWith('#')) {
			const { references } = context.documentsByRoute.get(page.route);
			id = resolveApiReference(prepared.anchors, target.headings, references, url);
			if (!id) {
				const label = context.mystEditions.get(page.edition)?.labels.get(labelKey(hash));
				if (label) return mystHref(context, page, label);
			}
		}
		// A published page can have a legacy reference hosted separately.
		// Only an exact path and fragment can opt in. Never apply a mount.
		if (!id && raw) {
			const external = context.externalLinks(file, suffix);
			if (external) return external;
		}
		// Canonicalize authored escapes as well as repaired IDs. Kit crawls
		// the full URL with decodeURI, which leaves encoded colons untouched.
		if (id) return destination + suffix.split('#')[0] + '#' + encodeURI(id);
		if (!raw)
			return warn('heading', 'heading link target not found, removed link', sourceOf(target));
		if (shortcode)
			return warn(
				'heading',
				'Hugo reference section not found, linked to the page',
				sourceOf(target),
				destination + suffix.split('#')[0]
			);
		return missing(
			'heading',
			'heading link target not found',
			sourceOf(target),
			destination + suffix
		);
	}

	let target;
	if (key === 'href') {
		// Rooted MyST document names are relative to the edition whose
		// title we displayed. Leave ordinary site URLs and assets alone.
		if (implicit && absolute && page.edition) {
			const doc = context.mystEditions.get(page.edition).lookup(source, pathname);
			if (doc) return pageLink(routes.get(doc.route));
		}
		target = raw ? sources.get(file) : page;
		// A site-relative legacy URL may have the same spelling as a source
		// folder. Keep explicit relative paths to existing sources intact.
		const targets = raw && (absolute || !target) && context.redirects.get('/' + file);
		if (targets && canInfer(context, resource)) {
			const match = targets.get(hash) ?? targets.get('');
			if (match.id || targets.has(hash)) {
				return (
					basePath +
					match.page.route +
					suffix.split('#')[0] +
					(match.id ? '#' + encodeURI(match.id) : '')
				);
			}
			target = match.page;
		}
		if (absolute) target = routes.get(route) ?? target ?? sources.get(asset);
		target ??= routes.get(route);
		target ??= cleanPage(context, file, asset, absolute);
		// Hugo looks up names from the current section and then the site root.
		if (target === undefined && shortcode && !absolute && isPublicPath(pathname)) {
			target = sources.get(pathname) ?? cleanPage(context, pathname, pathname, true);
		}
		if (target === undefined && !absolute) {
			// A landing can also be linked as a file, with links relative
			// to its parent. Only try that after checking its own children.
			if (landing)
				target = routes.get(path.posix.resolve(path.posix.dirname(page.route), pathname));
			const local = directoryRelative(source, pathname, file);
			if (local) target ??= cleanPage(context, local, local, false);
		}
		if (target) return pageLink(target);
		if (target === undefined && documentExtension.test(asset)) {
			caseMatch = casePage(context, resource);
			if (caseMatch === null) return missing('link', 'link target not found', file, url);
		}
		if (
			documentExtension.test(asset) &&
			!asset.startsWith('../') &&
			(caseMatch || !isPublicFile(contentRoot, asset)) &&
			canInfer(context, resource)
		) {
			const alias = resolveAlias(context, page, null, asset + (hash ? '#' + hash : ''), suffix);
			if (alias !== undefined) return alias;
		}
		if (!file || (absolute && route === '/content')) {
			// A generated overview has no Markdown heading inventory. Never
			// send its missing fragments to the prerender crawler. A homepage
			// displaying the first article does have that article's anchors.
			const generatedRoute = file ? route : '/';
			const href = basePath + generatedRoute + suffix;
			if (!hash) return href;
			if (!file && context.homepage.useFirstPage)
				return pageLink(routes.get(context.homepage.firstPageRoute), basePath + '/');
			// Only the final renderer can verify custom homepage anchors.
			// In a preview leave unverified targets available for review.
			if (!file && !context.homepage.overview && !context.preview) return href;
			return missing(
				'link',
				'heading link target not found on generated page',
				generatedRoute,
				href
			);
		}
	}

	const resolved =
		resolveAsset(context, source, url, key, resource) ??
		(fromRepository &&
			key === 'src' &&
			!absolute &&
			repositoryImage(context, source, url, resource));
	if (resolved?.data) return resolved.data;
	if (resolved?.static) return basePath + url;
	if (resolved?.corrected) {
		const replacement = reviewed(key === 'src' ? 'image' : 'link', asset);
		if (replacement) return replacement;
	}
	if (resolved) {
		const href = publishAsset(context, resolved.output, resolved.file);
		if (!href)
			return problem(
				'error',
				'image',
				'different image files share an output path',
				resolved.output,
				url
			);
		if (resolved.sibling) context.siblingImages.set(resolved.output, resolved.file);
		return href + suffix;
	}

	if (key === 'href') {
		const external = context.externalLinks(file, suffix, pathname);
		if (
			external &&
			(caseMatch || !isPublicFile(contentRoot, asset)) &&
			!isDraftPath(context, asset) &&
			!(absolute && isPublicFile(staticRoot, file))
		)
			return external;
		const mapped = context.repositoryLinks.get(file);
		if (mapped && !documentExtension.test(file) && canInfer(context, resource)) {
			if (context.repository) return repositoryLink(context.repository, mapped, suffix);
			return problem(
				'error',
				'repository',
				'repositoryLinks requires a GitHub site.repositoryUrl',
				'site.repositoryUrl'
			);
		}
		// Prefer a real local destination over a bare reference label written as (label).
		const reference = context.documentsByRoute.get(page.route).references[url.toLowerCase()];
		if (/^[\w-]+$/.test(url) && /^https?:\/\//i.test(reference?.href)) return reference.href;
		if (url === 'g' && !isDraftPath(context, file)) {
			const destination = glossaryLink(context.glossaries.get(page.edition), label);
			if (destination) return basePath + destination;
		}

		// A null lookup is a conflict or a protected path. Only an absent
		// destination permits a wider search after explicit mappings.
		if (target === undefined) {
			if (caseMatch) return reviewed('link', file) ?? pageLink(caseMatch);
			// A bare MyST name can refer to an explicit label anywhere in the
			// edition. Keep real pages, assets and configured repairs first.
			const labels = context.mystEditions.get(page.edition)?.labels;
			if (
				labels?.size &&
				!absolute &&
				!suffix &&
				!shortcode &&
				!pathname.startsWith('.') &&
				!isDraftPath(context, file) &&
				!context.linkRepairs.has(JSON.stringify([source, 'link', url]))
			) {
				const name = labelKey(pathname);
				if (labels.has(name)) {
					const destination = labels.get(name);
					if (destination) return mystHref(context, page, destination);
					return missing('link', 'ambiguous MyST label', name);
				}
			}
			const match = shortPage(context, page, pathname, file);
			if (match) return pageLink(match);
			const repaired = context.linkRepairs.has(JSON.stringify([source, 'link', url]));
			let prefix;
			if (
				!repaired &&
				absolute &&
				(context.urlPrefixes.size || context.prefixLinks || context.siblings)
			) {
				prefix = prefixPath(context, raw, pathname, file, asset);
				if (prefix) {
					const mapped = context.urlPrefixes.size && mappedPage(context, prefix);
					if (mapped) return pageLink(mapped);
					if (context.prefixLinks) missingPath = prefix;
				}
			}
			const recovered =
				!repaired &&
				(missingLanding(context, raw, file, asset, absolute) ?? repositoryPage(context, resource));
			if (recovered) return pageLink(recovered);
			// A checkout may contain another manual at this exact path. Only
			// consult it after local routes, files and explicit repairs.
			if (
				!repaired &&
				context.siblings &&
				!/[\\\p{Cc}\p{Bidi_Control}]/u.test(suffix) &&
				(prefix ||
					(!absolute &&
						file.startsWith('../') &&
						raw.startsWith('../') &&
						referenceTail(raw.replace(/\/$/, ''))))
			) {
				sibling = context.siblings.lookup(resource, hash);
			}
		}

		// Link to JavaScript examples as source. Never serve them as scripts.
		const example = isScript(contentRoot, asset);
		// Resolve outside links against the repository path, never the local filesystem.
		const outside =
			!absolute && file.startsWith('../') && /\.(?:md|markdown|[cm]?[jt]sx?)$/i.test(file);
		if (example && !context.repositoryPath) {
			return warn(
				'repository',
				'JavaScript source, removed link (set site.repositoryPath)',
				'site.repositoryPath'
			);
		}
		// With a checkout, do not fall back to constructing an unchecked
		// source URL when a sibling document is absent or protected.
		if (
			outside &&
			((context.siblings &&
				/\.(?:md|markdown)$/i.test(file) &&
				path.posix.join(context.siblings.directory, file).includes('/')) ||
				context.linkRepairs.has(JSON.stringify([source, 'link', url])))
		)
			return missing('link', 'link target not found', file);
		if (example || outside) {
			const repoFile = context.repositoryPath
				? path.posix.join(context.repositoryPath, asset)
				: file.slice(3);
			if (isPublicPath(repoFile)) {
				if (context.repository) return repositoryLink(context.repository, repoFile, suffix);
				const reason = example ? 'JavaScript source' : 'outside the documentation folder';
				return warn(
					'repository',
					reason + ', removed link (set site.repositoryUrl)',
					'site.repositoryUrl'
				);
			}
		}
	}

	if (shortcode && absolute && !isDraftPath(context, asset))
		return warn('link', 'Hugo reference outside the imported site, removed link', file);
	if (key === 'src') return missing('image', 'Image target not found', asset, url);
	return missing('link', 'link target not found', file, url);
}

// A dev server owns one cache. Invalidate the parent listing for additions
// and removals, and drop descendants when a directory moves.
function invalidate(cache, file) {
	const key = filenameKey(file);
	for (const [source, doc] of cache.documents) {
		if (
			doc.shared &&
			[...doc.shared.files].some((input) => input === file || input.startsWith(file + path.sep))
		)
			cache.documents.delete(source);
		if (!doc.includes) continue;
		for (const { absolute: input, submodules } of doc.includes.files.values()) {
			// A watcher can report the actual directory spelling even when
			// the include used a different case or Unicode normalization.
			const dependency = filenameKey(input);
			if (
				dependency === key ||
				dependency.startsWith(key + path.sep) ||
				(submodules && key.startsWith(dependency + path.sep))
			) {
				cache.documents.delete(source);
				break;
			}
		}
	}
	cache.documents.delete(file);
	if (!cache.directories.has(file)) return;
	for (const entries of [cache.documents, cache.directories]) {
		for (const key of entries.keys()) {
			if (key === file || key.startsWith(file + path.sep)) entries.delete(key);
		}
	}
}

function createCache() {
	return { documents: new Map(), directories: new Map(), rendered: new Map() };
}

// Some watchers report just the new path, sometimes a file inside a renamed
// directory. Refresh the nearest known parent and discard the previous spelling
// before its cached descendants can compete with the new files.
function changedPaths(cache, changed) {
	const paths = new Set(changed);
	const parents = new Map();
	for (const file of changed) {
		if (cache.documents.has(file) || cache.directories.has(file)) continue;
		let child = file;
		let parent = path.dirname(child);
		while (child !== parent && !cache.directories.has(parent)) {
			child = parent;
			parent = path.dirname(child);
		}
		if (!cache.directories.has(parent)) continue;
		paths.add(child);
		if (!parents.has(parent)) parents.set(parent, new Set());
		parents.get(parent).add(filenameKey(path.basename(child)));
	}
	for (const [parent, names] of parents) {
		for (const entry of cache.directories.get(parent)) {
			if (names.has(filenameKey(entry.name))) paths.add(path.join(parent, entry.name));
		}
	}
	return paths;
}

// An export includes draft sources and their assets, even if a draft has a
// conflicting slug. Keep them out of the public routes and validation graph.
export async function collectContentFiles(
	rootDir,
	contentDir,
	config,
	pluginRoot,
	externalIncludes,
	{ autoRepair, onRepairs } = {}
) {
	const cache = createCache();
	const assets = new Map();
	const { repositoryImages, siblingImages, apiPackages, errors, repairs, sharedMarkdown } =
		await compileDocs(
			{
				rootDir,
				contentDir,
				config,
				pluginRoot,
				autoRepair,
				includeDrafts: false,
				sourceAssets: assets
			},
			cache
		);
	assertValid(errors);
	if (repairs || config?.sharedMarkdown) onRepairs?.({ ...repairs, sharedMarkdown });
	const files = new Map(assets);
	const context = {
		contentRoot: contentDir,
		filename: indexFilenames(contentDir, cache.directories),
		staticRoot: path.join(rootDir, 'static'),
		imageRoot: resolveImageRoot(contentDir, repairs?.imageRoot ?? config?.imageRoot),
		linkRepairs: linkRepairs(config?.linkRepairs)
	};
	// Published pages drive repairs. Preserve a local public directory used
	// only by draft images without letting drafts choose the site's root.
	if (autoRepair && !context.imageRoot) {
		const local = ['public', 'static'].filter((dir) => publicEntry(contentDir, dir)?.isDirectory());
		if (local.length === 1) context.imageRoot = path.join(contentDir, local[0]);
	}
	// Keep the two lookup roots distinct on export. Flattening both into the
	// Markdown tree would make /demo.png shadow the README's own demo.png.
	if (externalIncludes && repositoryImages.size) {
		const companions = new Set(repositoryImages.values());
		for (const [relative, absolute] of repositoryImages)
			externalIncludes.set('image:' + relative, { absolute, relative, repositoryImage: true });
		for (const [output, file] of assets) {
			if (
				context.imageRoot &&
				context.imageRoot !== contentDir &&
				file === path.join(context.imageRoot, output)
			) {
				files.delete(output);
				externalIncludes.set('site:' + output, {
					absolute: file,
					relative: output,
					siteImage: true
				});
			} else if (companions.has(file)) files.delete(output);
		}
	}
	if (externalIncludes) {
		for (const [output, absolute] of siblingImages) {
			files.delete(output);
			const folder = output.split('/', 1)[0];
			externalIncludes.set('sibling:' + output, {
				absolute,
				relative: output.slice(folder.length + 1),
				siblingImage: folder
			});
		}
	}
	for (const [file, doc] of cache.documents) {
		if (doc.visibility && doc.visibility !== 'draft') continue;
		const source = path.relative(contentDir, file).split(path.sep).join('/');
		files.set(source, file);
		// A shared article may be outside the active edition.
		const shared = doc.shared?.setting?.file;
		if (shared && doc.shared.body) files.set(shared, path.join(contentDir, shared));
		for (const [name, { absolute, prefix, apiPackage, repositoryFile, relative, included }] of doc
			.includes?.files ?? []) {
			if (!included) continue;
			if (prefix || apiPackage || repositoryFile)
				externalIncludes?.set(name, { absolute, prefix, apiPackage, repositoryFile, relative });
			else files.set(relative, absolute);
		}
		const { resources } = cache.rendered.get(source) ?? (await prepareMarkdown(doc.body));
		for (const { url, key, myst } of resources) {
			if (myst || isExternalUrl(url)) continue;
			const resource = resourcePath(source, url, contentDir, key, context.linkRepairs);
			const { asset } = resource;
			// Preserve the original example for link validation after export.
			// The production build still publishes only its repository URL.
			if (key === 'href' && isScript(contentDir, asset)) {
				files.set(asset, path.join(contentDir, asset));
			} else if (doc.frontmatter.draft) {
				const resolved = resolveAsset(context, source, url, key, resource);
				if (resolved?.file) files.set(resolved.output, resolved.file);
			}
		}
	}
	// A mapped optional dependency can rule out a fallback without its
	// implementation being read. Preserve that boundary without copying code.
	if (externalIncludes && apiPackages.size) {
		for (const { apiPackage } of externalIncludes.values()) apiPackages.delete(apiPackage);
		for (const apiPackage of apiPackages)
			externalIncludes.set('python:' + apiPackage, { apiPackage, relative: '.gitkeep' });
	}
	return files;
}

export function createDocsCompiler(options) {
	let cache;
	return async function compile(changed = []) {
		cache ??= createCache();
		const paths = changedPaths(cache, changed);
		for (const file of paths) invalidate(cache, file);
		for (const file of paths) cache.directories.delete(path.dirname(file));
		try {
			return await compileDocs(options, cache);
		} catch (error) {
			// A parse failure may leave other reads in flight. Isolate the next attempt.
			cache = null;
			throw error;
		}
	};
}

export async function compileDocs(options, cache = createCache()) {
	const stats = { parsed: 0, rendered: 0 };
	const routeDirectories = new Map();
	const documentsByRoute = new Map();
	const prepared = new Map();
	const mystEditions = new Map();
	const draftPaths = new Set();
	const titles = new Map();
	const repair = options.autoRepair && (await import('./automatic-repairs.mjs'));
	const navigationReport = { warnings: [] };
	const manifest = await createContentManifest({
		...options,
		navigationReport,
		inferTitle:
			repair &&
			((source, title) => {
				const fallback = repair.inferredTitle(title);
				titles.set(source, fallback);
				return fallback;
			}),
		routeDirectories,
		draftPaths,
		documentsByRoute,
		mystEditions,
		prepared,
		cache,
		stats
	});
	cache.rendered = prepared;
	const contentRoot = path.resolve(options.rootDir, manifest.contentDir);
	const project = options.importProject || options.autoRepair;
	if (project && !options.snippetsResolved) {
		const configured = options.config?.includeRoots ?? {};
		const { roots, conflicts, changed } = snippetRoots(
			contentRoot,
			project,
			prepared,
			configured,
			options.watchImage
		);
		options = { ...options, snippetConflicts: conflicts, snippetsResolved: true };
		if (Object.keys(roots).length) {
			options.snippetRoots = roots;
			options.config = { ...options.config, includeRoots: { ...configured, ...roots } };
		}
		if (changed.size) {
			for (const source of changed) cache.documents.delete(path.join(contentRoot, source));
			return compileDocs(options, cache);
		}
	}
	// Resolve only actual image references against the extracted project.
	// The configuration contains no remote address or query parameters.
	if (options.config?.readerImages !== undefined) {
		const images = projectImages(options.config.readerImages, (file) =>
			publicEntry(contentRoot, file, { stayInCheckout: true })?.isFile()
		);
		if (!images)
			throw new Error('Invalid readerImages. Check the images in the extracted project.');
		const readerImages = new Map();
		for (const [source, { resources }] of prepared) {
			const urls = resources.filter(({ key }) => key === 'src').map(({ url }) => url);
			readerImages.set(source, await mappedImages(images, source, urls));
		}
		options = { ...options, readerImages };
	}
	// Only render HTML and update the live cache after link repairs settle.
	const filename = indexFilenames(contentRoot, cache.directories);
	const resolve = (settings) =>
		resolvePages(settings, {
			navigationReport,
			manifest,
			filename,
			contentRoot,
			routeDirectories,
			documentsByRoute,
			mystEditions,
			prepared,
			draftPaths,
			stats
		});
	const { renderings, ...compiled } = repair
		? repair.resolveWithRepairs(options, contentRoot, resolve, titles)
		: resolve(options);
	const html = new Map();
	const controls = options.articleControls
		? new Map(manifest.editions.map((edition) => [edition.prefix, messagesFor(edition)]))
		: undefined;
	for (const [route, { result, urls, alts, apiUrls, edition }] of renderings) {
		if (
			!result.urls ||
			urls.some((url, i) => url !== result.urls[i]) ||
			apiUrls.some((url, i) => url !== result.apiUrls[i])
		) {
			// Cache HTML and link metadata, not a DOM for every page. Recreate
			// an unchanged source's DOM only when a destination has changed.
			const render =
				result.render ??
				(
					await prepareMarkdown(
						result.body,
						(alias) => result.aliases.has(alias),
						result.includes,
						result.guideSymbols,
						result.mystTitles
					)
				).render;
			result.html = render(urls, alts, apiUrls, controls?.get(edition));
			result.render = undefined;
			result.urls = urls;
			result.apiUrls = apiUrls;
			stats.rendered++;
		}

		html.set(route, result.html);
	}
	if (options.snippetRoots && compiled.repairs)
		compiled.repairs.includeRoots = options.snippetRoots;
	if (navigationReport.settings && compiled.repairs)
		compiled.repairs.navigation = navigationReport.settings;
	if (compiled.sharedMarkdown && compiled.repairs)
		compiled.repairs.sharedMarkdown = compiled.sharedMarkdown;
	options.onInventory?.(cache, manifest);
	return {
		...compiled,
		html,
		snippetRoots: options.snippetRoots,
		importedNavigation: navigationReport.settings
	};
}

function resolvePages(
	options,
	{
		navigationReport,
		manifest,
		filename,
		contentRoot,
		routeDirectories,
		documentsByRoute,
		mystEditions,
		prepared,
		draftPaths,
		stats
	}
) {
	const errors = [],
		reviewErrors = [],
		warnings = [];
	const contentIssues = new Map();
	function record(source, kind, target, occurrences = 1, details) {
		const key = JSON.stringify([source, kind, target, details]);
		const previous = contentIssues.get(key);
		if (previous) previous.occurrences += occurrences;
		else
			contentIssues.set(key, {
				source,
				kind,
				...(target && { target }),
				...details,
				occurrences
			});
	}
	const linkWarnings = new Set();
	// Report the resolved destination while it's still available. Keep the
	// same ordering and deduplication as the plain check/build diagnostics.
	function report(level, kind, message, source, target, hash) {
		// Only explicitly marked resource failures can be left for reviewers.
		// Every other error is fatal even if the live preview can display it.
		if (level === 'error') reviewErrors.push(message);
		if (level === 'linkError') level = 'error';
		if (level === 'error') errors.push(message);
		else if (level === 'warning') warnings.push(message);
		else {
			if (linkWarnings.has(message)) return;
			linkWarnings.add(message);
		}
		options.onDiagnostic?.({
			severity: level === 'error' ? 'error' : 'warning',
			kind,
			message,
			source,
			target,
			hash
		});
	}
	for (const { source, message } of navigationReport.warnings)
		report('warning', 'navigation', source + ': ' + message, source);
	const context = {
		...indexPages(manifest.pages, draftPaths, documentsByRoute),
		mystEditions,
		filename,
		homepage: manifest.editions[0],
		autoRepair: options.autoRepair,
		siblings: options.siblings,
		preview: options.preview,
		draftPaths,
		basePath: options.basePath || '',
		contentRoot,
		singleFile: manifest.singleFile,
		imageRoot: resolveImageRoot(contentRoot, options.config?.imageRoot),
		siblingAssets: resolveDirectory(contentRoot, options.config?.siblingAssets, 'siblingAssets'),
		siblingMedia: resolveSiblingMedia(
			contentRoot,
			options.config?.siblingMedia,
			!!(options.autoRepair || options.importProject)
		),
		siblingImages: new Map(),
		staticRoot: options.staticRoot ?? path.join(options.rootDir, 'static'),
		onMissing: options.onMissing,
		prefixLinks: options.onMissing && !options.autoRepair && new Map(),
		onImageRepair: options.onImageRepair,
		watchImage: options.watchImage,
		repository: repositoryBase(options.config?.site?.repositoryUrl),
		repositoryLinks: repositoryLinks(options.config?.repositoryLinks),
		externalLinks: externalLinks(options.config?.externalLinks),
		urlPrefixes: urlPrefixes(options.config?.urlPrefixes),
		linkRepairs: linkRepairs(options.config?.linkRepairs),
		readerImages: options.readerImages,
		repositoryPath: repositoryDirectory(contentRoot, options.config?.site?.repositoryPath),
		fragmentAliases: options.config?.fragmentAliases,
		prepared,
		documentsByRoute,
		assets: new Map(),
		routeDirectories,
		sourceAssets: options.sourceAssets,
		repositoryImages: new Map(),
		record,
		report
	};
	let entries = options.config?.redirects;
	if (options.autoRepair && entries) {
		// Inferred redirects cannot claim a page's clean URL or expose a draft.
		entries = Object.fromEntries(
			Object.entries(entries).filter(([route]) => {
				const file = route.slice(1);
				return (
					!context.sources.has(file) &&
					absent(contentRoot, file) &&
					cleanPage(context, file, file, true) === undefined
				);
			})
		);
	}
	const redirects = planRedirects(entries, context, (page, hash) =>
		resolveFragment(prepared.get(sourceOf(page)), hash)
	);
	context.redirects = new Map();
	for (const [route, { files, targets }] of redirects) {
		context.redirects.set(route, targets);
		for (const file of files) context.redirects.set('/' + file, targets);
	}
	const renderings = new Map();
	const apiDestination = apiDestinations(manifest.pages, prepared, context.basePath);
	const unresolved = new Map();
	const includePrefixes = new Set();
	const companionFiles = new Set();
	const sharedMarkdown = new Map();
	const apiPackages = new Set();
	const repositoryFiles = new Set();
	const missingRoots = new Map();
	const imageAlts = fallbackImageAlts(options.config?.fallbackImageAlts);
	const overviews = new Set(
		manifest.editions.flatMap(({ overview }) => (overview?.links.length ? [overview.route] : []))
	);
	for (const page of manifest.pages) {
		const source = sourceOf(page);
		const {
			markdownTitle,
			duplicateChapters,
			shared,
			htmlTitle,
			fallbackTitle,
			redirectFrom,
			generatedSections,
			body,
			permalink,
			furtherReading,
			collectionType,
			setupScripts
		} = documentsByRoute.get(page.route);
		const untitled = !page.frontmatter.title && !markdownTitle && !htmlTitle && !fallbackTitle;
		for (const file of duplicateChapters ?? [])
			report(
				'warning',
				'duplicate-chapter',
				source + ': duplicate chapter: ' + file + '. Using its first position.',
				source,
				file
			);
		const result = prepared.get(source);
		for (const { kind, label } of result.footnoteIssues) {
			// Keep arbitrary markup and URL parameters out of shared diagnostics.
			const target = /^[\p{L}\p{M}\p{N}_.:-]{1,128}$/u.test(label) ? label : undefined;
			const ref = target ? ' [^' + target + ']' : '';
			record(source, kind, target);
			report(
				'linkWarning',
				kind,
				source + ': ' + footnoteLabels[kind] + ref + '. ' + footnoteAdvice[kind],
				source,
				target
			);
		}
		for (const name of result.mystUnsupportedRoles) {
			record(source, 'myst-role', name);
			report(
				'linkWarning',
				'myst-role',
				source +
					': unsupported MyST role: {' +
					name +
					'}. Replace it with static text or a Markdown link.',
				source,
				name
			);
		}
		for (const tree of result.mystTrees) {
			if (!tree.hidden) continue;
			for (const entry of tree.entries) {
				if (!entry.external) resolveResource(context, page, { myst: entry, url: entry.target });
			}
		}
		for (const name of result.mystIssues) {
			record(source, 'myst-directive', name);
			report(
				'linkWarning',
				'myst-directive',
				source +
					': unsupported or incomplete MyST directive: {' +
					name +
					'}. Render it as static Markdown or check its options and closing fence.',
				source,
				name
			);
		}
		for (const { label } of result.mystTargets) {
			if (mystEditions.get(page.edition).labels.get(labelKey(label)) !== null) continue;
			record(source, 'myst-label', label);
			report(
				'linkWarning',
				'myst-label',
				source + ': ambiguous MyST label: ' + label + '. Give each target a unique name.',
				source,
				label
			);
		}
		if (shared) {
			for (const input of shared.files) options.watchImage?.(input);
			if (shared.body) sharedMarkdown.set(shared.ref, shared.setting);
			if (shared.issue) {
				record(source, 'shared-markdown', shared.ref);
				report(
					'linkWarning',
					'shared-markdown',
					source + ': shared Markdown ' + shared.ref + '. ' + shared.issue,
					source,
					shared.ref
				);
			}
		}
		// The article inspection is cached with the sanitized DOM's metadata.
		// Recheck generated overviews and link destinations on every compilation.
		const { visible, templateCalls, imports } = result.article;
		if (result.emptyLinks) {
			record(source, 'empty-link', undefined, result.emptyLinks);
			report(
				'linkWarning',
				'empty-link',
				source +
					': Markdown link has no text or usable destination. Add a caption and a valid URL.',
				source
			);
		}
		if (!visible && !overviews.has(page.route)) {
			record(source, 'empty-article');
			report(
				'linkWarning',
				'empty-article',
				source +
					': empty article after rendering. Add visible Markdown or generate the missing content.',
				source
			);
		}
		for (const [name, occurrences] of templateCalls)
			record(source, 'template-call', name, occurrences);
		if (templateCalls.size) {
			const names = [...templateCalls.keys()].slice(0, 3).map((name) => name + '()');
			report(
				'linkWarning',
				'template-call',
				source +
					': unexpanded template call: ' +
					names.join(', ') +
					'. Generate the Markdown or put examples in code.',
				source
			);
		}
		if (imports && /\.mdx$/i.test(source)) {
			record(source, 'mdx-import', undefined, imports);
			report(
				'linkWarning',
				'mdx-import',
				source +
					': MDX import visible in article text. Convert unsupported components to static Markdown.',
				source
			);
		}
		const unavailableApis = new Set();
		const unsupportedOptions = new Set();
		const apiLimits = new Set();
		function recordLimit(target, limit) {
			record(source, 'api-limit', target, 1, { limit });
			apiLimits.add(target + ' (' + limit + ')');
		}
		for (const [module, limit] of result.includes?.apiLimits ?? []) recordLimit(module, limit);
		for (const { target, via, missing, unsupported, limit } of result.apiReferences) {
			if (limit) {
				recordLimit(target, limit);
				continue;
			}
			for (const symbol of missing ?? (via ? [] : [target])) {
				record(source, 'api-reference', symbol);
				unavailableApis.add(symbol);
			}
			for (const option of unsupported ?? []) {
				record(source, 'api-option', target, 1, { option });
				unsupportedOptions.add(option + ' for ' + target);
			}
		}
		function apiWarning(kind, issues, label, action) {
			if (!issues.size) return;
			const examples = [...issues].slice(0, 3).join(', ');
			report(
				'linkWarning',
				kind,
				source +
					': ' +
					label +
					': ' +
					examples +
					(issues.size > 3 ? ' and ' + (issues.size - 3) + ' more' : '') +
					'. ' +
					action,
				source
			);
		}
		apiWarning(
			'api-limit',
			apiLimits,
			'Python API limit exceeded',
			'Select fewer members, split the reference across pages or supply generated Markdown.'
		);
		apiWarning(
			'api-reference',
			unavailableApis,
			'unavailable API reference',
			'Supply the Python source or generated Markdown.'
		);
		apiWarning(
			'api-option',
			unsupportedOptions,
			'unsupported API option',
			'List declarations explicitly or supply generated Markdown.'
		);
		for (const target of result.article.apiDirectives) record(source, 'api-directive', target);
		for (const target of result.fencedApis) record(source, 'api-fence', target);
		apiWarning(
			'api-directive',
			new Set(result.article.apiDirectives),
			'unexpanded API directive',
			'Use a standalone Markdown block or put examples in code.'
		);
		apiWarning(
			'api-fence',
			new Set(result.fencedApis),
			'API directive inside an unclosed code fence',
			'Check the closing fence before this directive.'
		);
		for (const target of result.article.unexpandedSnippets) {
			record(source, 'unexpanded-snippet', target);
			report(
				'linkWarning',
				'unexpanded-snippet',
				source + ': unexpanded snippet directive: ' + target,
				source,
				target
			);
		}
		for (const target of result.incompleteSnippets) {
			record(source, 'incomplete-snippet', target);
			report(
				'linkWarning',
				'incomplete-snippet',
				source + ': empty or altered code snippet after rendering: ' + target,
				source,
				target
			);
		}
		for (const [file, occurrences] of result.unavailable) {
			const prefix = file.split('/', 1)[0];
			const choices = options.snippetConflicts?.get(prefix);
			// Keep checkout paths in the CLI diagnostics, out of shared reports.
			record(source, choices ? 'ambiguous-snippet' : 'unavailable-include', file, occurrences);
			if (choices)
				report(
					'linkWarning',
					'ambiguous-snippet',
					source +
						': multiple snippet directories match ' +
						prefix +
						': ' +
						choices.map((dir) => JSON.stringify(dir)).join(', ') +
						'. Choose the intended directory in includeRoots.',
					source,
					prefix
				);
		}
		if (result.includes) {
			for (const [prefix, paths] of result.includes.missingRoots) {
				if (options.snippetConflicts?.has(prefix)) continue;
				if (!missingRoots.has(prefix)) missingRoots.set(prefix, new Set());
				for (const file of paths) missingRoots.get(prefix).add(file);
			}
			const usesPython = apiLimits.size || result.apiReferences.some((ref) => ref.via === 'python');
			for (const {
				prefix,
				absolute,
				repositoryFile,
				included,
				apiPackage,
				guardPackages
			} of result.includes.files.values()) {
				if (repositoryFile) repositoryFiles.add(repositoryFile);
				if (prefix) includePrefixes.add(prefix);
				if (prefix && included) companionFiles.add(absolute);
				if (usesPython && included) {
					if (apiPackage) apiPackages.add(apiPackage);
					for (const name of guardPackages ?? []) apiPackages.add(name);
				}
			}
			for (const issue of result.includes.errors) report('error', 'include', issue, source);
			for (const [issue, file] of result.includes.warnings)
				if (!options.snippetConflicts?.has(file.split('/', 1)[0]))
					report('linkWarning', 'include', issue, source);
		}
		options.onPage?.({
			source,
			untitled,
			title: page.title,
			body,
			permalink,
			furtherReading,
			collectionType,
			setupScripts,
			redirectFrom,
			generatedSections,
			apiReferences: result.apiReferences,
			anchors: result.anchors,
			headingGroups: result.headingGroups,
			sections: result.sections,
			resources: result.resources
		});
		if (untitled) {
			report(
				'warning',
				'title',
				`${source}: missing page title. Add a frontmatter title, an H1 heading or a fallbackTitles entry.`,
				source
			);
		}
		// Starting a section resets its descendants. Siblings still share a
		// namespace even when there are deeper subheadings between them.
		const apiHeadings = result.apiTargets.length && new Set(result.apiTargets.map(({ id }) => id));
		for (const group of result.headingGroups) {
			const siblings = [];
			for (const { depth, title, id } of group) {
				siblings.length = depth + 1;
				const seen = (siblings[depth] ??= new Set());
				// API members can differ only in case, even with an unqualified title.
				const name = title.trim();
				const key =
					(apiHeadings && apiHeadings.has(id)) ||
					/^[a-z_$][\w$]*(?:\.[a-z_$][\w$]*)+(?:\(\))?$/i.test(name)
						? name
						: name.toLowerCase();
				if (seen.has(key))
					report(
						'warning',
						'duplicate',
						`${source}: duplicate level ${depth} heading: ${title}`,
						source
					);
				seen.add(key);
			}
		}
		// SvelteKit decodes every rendered ID and named anchor while crawling,
		// including destinations that have no incoming links.
		for (const id of result.anchors) {
			if (!id.includes('%')) continue;
			try {
				decodeURI(id);
			} catch {
				report('error', 'id', `${source}: Invalid percent encoding in anchor: ${id}`, source, id);
			}
		}
		const alts = imageAlts.get(source);
		context.svgRemaining = 4 * 1024 * 1024;
		const blocks = options.onMissing && new Map();
		const urls = result.resources.map((resource, i) => {
			const { url, key, attribs } = resource;
			let nearby;
			if (blocks && key === 'href') {
				if (!blocks.has(resource.block)) blocks.set(resource.block, new Set());
				nearby = blocks.get(resource.block);
			}
			if (key === 'src' && !attribs.alt?.trim() && !alts?.has(url))
				report('warning', 'alt', `${source}: image is missing alt text: ${url}`, source);
			const resolved = resolveResource(context, page, resource, nearby);
			if (nearby && typeof resolved === 'string' && resolved.startsWith(context.basePath + '/'))
				nearby.add(resolved.slice(context.basePath.length));
			if (!resolved?.reason) return resolved;
			if (!unresolved.has(page.route)) unresolved.set(page.route, { source, issues: [] });
			const { reason, severity, href, destination } = resolved;
			// Jump to a marker without claiming any real anchor or validating
			// another broken link against a preview-only ID.
			let id = attribs.id;
			if (!id) {
				id = 'ms-unresolved-' + (i + 1);
				while (result.anchors.has(id) || result.aliases.has(id)) id += '-';
			}
			unresolved
				.get(page.route)
				.issues.push({ url: destination ?? url, kind: resolved.kind, reason, severity, id });
			// Preserve the cached rendering when the same resource is still missing.
			const previous = result.urls?.[i];
			return previous?.reason === reason &&
				previous.href === href &&
				previous.destination === destination
				? previous
				: { ...resolved, id };
		});
		const missingLinks = new Set();
		function resolveReference(symbol, explicit, occurrences = 1) {
			const url = apiDestination(page, symbol);
			if (explicit && url === null) {
				record(source, 'api-cross-reference', symbol, occurrences);
				missingLinks.add(symbol);
			}
			return url;
		}
		const apiUrls = result.apiLinks.map(({ symbol, explicit }) =>
			resolveReference(symbol, explicit)
		);
		for (const [symbol, occurrences] of result.unpublishedSymbols)
			resolveReference(symbol, true, occurrences);
		apiWarning(
			'api-cross-reference',
			missingLinks,
			'unresolved API cross-reference',
			'Publish a unique declaration in this edition or use an explicit Markdown link.'
		);
		renderings.set(page.route, { result, urls, alts, apiUrls, edition: page.edition });
	}
	for (const [dir, paths] of missingRoots) {
		const count = paths.size;
		report(
			'linkWarning',
			'include',
			'Missing include directory ' +
				dir +
				' (' +
				count +
				(count === 1 ? ' file' : ' files') +
				'). Restore the examples or set includeRoots. First reference: ' +
				paths.values().next().value,
			undefined,
			dir
		);
	}
	if (context.prefixLinks) {
		matchPrefixes(context, context.prefixLinks, (links, from, to, page) => {
			const target = sourceOf(page);
			for (const { hash, prefixMatches } of links) {
				const fragment = hash ? resolveFragment(prepared.get(target), hash) : undefined;
				if (!hash || fragment)
					prefixMatches.push({ from, to, target, route: page.route, fragment });
			}
		});
	}
	warnings.push(...linkWarnings);
	return {
		manifest,
		contentIssues: [...contentIssues.values()],
		sharedMarkdown: sharedMarkdown.size ? Object.fromEntries(sharedMarkdown) : undefined,
		unresolved,
		includePrefixes,
		repositoryFiles,
		companionFiles,
		apiPackages,
		renderings,
		redirects,
		assets: context.assets,
		repositoryImages: context.repositoryImages,
		siblingImages: context.siblingImages,
		errors,
		reviewErrors,
		warnings,
		linkWarnings: [...linkWarnings],
		stats
	};
}

export function repairReport(repairs) {
	if (!repairs) return '';
	const parts = [];
	for (const [key, label] of Object.entries({
		fallbackTitles: 'title',
		repositoryLinks: 'repository link',
		sharedMarkdown: 'shared article',
		linkRepairs: 'source link',
		redirects: 'redirect',
		fragmentAliases: 'heading mapping'
	})) {
		const count = Object.keys(repairs[key] ?? {}).length;
		if (count) parts.push(count + ' ' + label + (count === 1 ? '' : 's'));
	}
	if (repairs.navigation) parts.push('navigation from ' + repairs.navigation.source);
	if (repairs.imageRoot) parts.push('imageRoot ' + repairs.imageRoot);
	if (repairs.includeRoots)
		parts.push('includeRoots ' + Object.values(repairs.includeRoots).join(', '));
	return parts.length
		? 'Automatic repairs · ' +
				parts.join(' · ') +
				' · Run mark-static import --json on this folder to review.'
		: '';
}

export function assertValid(issues) {
	if (issues.length)
		throw new Error(`Found ${issues.length} documentation issue(s)\n- ${issues.join('\n- ')}`);
}
