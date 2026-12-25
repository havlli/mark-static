import { lstatSync } from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { slug } from 'github-slugger';
import { isExternalUrl, prepareMarkdown } from '../src/lib/markdown/render-content.js';
import { createContentManifest } from './generate-content.mjs';
import { planRedirects } from './redirects.mjs';

function sourceOf(page) {
	return decodeURIComponent(page.contentFile.slice('/content/'.length));
}

function decode(value) {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

export function isPublicPath(file) {
	return (
		typeof file === 'string' &&
		file
			.split('/')
			.every(
				(part) => part && !part.startsWith('.') && part !== 'node_modules' && !/[\\:\0]/.test(part)
			)
	);
}

// Check every component before reading a link target, including intermediate directories.
export function publicEntry(root, file) {
	if (!root || !isPublicPath(file)) return;
	let current = root;
	let stat;
	for (const segment of file.split('/')) {
		if (stat && !stat.isDirectory()) return;
		current = path.join(current, segment);
		stat = lstatSync(current, { throwIfNoEntry: false });
		if (!stat || stat.isSymbolicLink()) return;
	}
	return stat;
}

function isPublicFile(root, file) {
	return publicEntry(root, file)?.isFile();
}

function isAsset(root, file) {
	return !/\.(?:md|mdx|markdown|html?|js|mjs)$/i.test(file) && isPublicFile(root, file);
}

// An explicit image root is relative to the Markdown directory. Only an
// author-supplied setting can select a directory outside that tree.
export function resolveImageRoot(contentRoot, setting) {
	if (setting === undefined) return;
	if (typeof setting !== 'string' || !setting.trim() || path.isAbsolute(setting))
		throw new Error('imageRoot must be a relative directory path.');
	const root = path.resolve(contentRoot, setting);
	let current = contentRoot;
	for (const segment of path.relative(contentRoot, root).split(path.sep)) {
		current = path.join(current, segment);
		if (!lstatSync(current, { throwIfNoEntry: false })?.isDirectory())
			throw new Error('imageRoot must point to a directory without symlinks: ' + setting);
	}
	return root;
}

export function imageSource(contentRoot, root, file) {
	// SVGs are already valid content assets. Keep roots outside the Markdown
	// tree raster-only, even for an explicitly configured image directory.
	const localSvg = /\.svg$/i.test(file) && root?.startsWith(contentRoot + path.sep);
	if ((localSvg || /\.(?:avif|gif|jpe?g|png|webp)$/i.test(file)) && isPublicFile(root, file))
		return path.join(root, file);
}

function isScript(root, file) {
	return /\.m?js$/i.test(file) && isPublicFile(root, file);
}

function indexPages(pages) {
	const sources = new Map();
	const stems = new Map();
	const routes = new Map();
	for (const page of pages) {
		const source = sourceOf(page);
		sources.set(source, page);
		const stem = source.replace(/\.mdx?$/i, '');
		stems.set(stem, stems.has(stem) ? null : page);
		// A directory page can be linked by its filename or its parent folder.
		if (page.slugPath === page.edition) {
			const directory = path.posix.dirname(source);
			sources.set(directory === '.' ? '' : directory, page);
		} else if (source !== page.sourcePath) sources.set(page.sourcePath, page);
		routes.set(page.route, page);
	}
	return { sources, stems, routes };
}

function resourcePath(source, url, contentRoot) {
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
	const asset = rooted ? file.slice(prefix.length + 1) : file;
	return { raw, suffix, pathname, absolute, file, asset };
}

function resolveFragment({ anchors, headings, aliases }, hash) {
	if (anchors.has(hash)) return hash;
	// Tables of contents may slugify the original heading text differently.
	// Never guess between two possible destinations.
	const folded = hash.toLowerCase();
	const matches = [...anchors].filter((id) => id.toLowerCase() === folded);
	if (matches.length === 1) return matches[0];
	if (matches.length > 1) return;
	if (aliases.has(folded)) return aliases.get(folded);
	const normalized = slug(hash).replace(/-+/g, '-');
	if (!normalized) return;
	const candidates = headings.filter(
		({ id }) => anchors.has(id) && id.replace(/-+/g, '-') === normalized
	);
	if (candidates.length === 1) return candidates[0].id;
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
				encodeURIComponent(id)
			);
	}
	context.errors.push('Invalid fragment alias for ' + key + ': ' + alias);
	return null;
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

function resolveResource(context, page, url, key, label) {
	if (isExternalUrl(url)) return url;
	const { basePath, sources, routes, assets, contentRoot, staticRoot } = context;
	const source = sourceOf(page);
	const { raw, suffix, pathname, absolute, file, asset } = resourcePath(source, url, contentRoot);
	const hash = decode(url.split('#').slice(1).join('#'));
	const route = absolute
		? '/' + file
		: path.posix.resolve(path.posix.dirname(page.route), pathname);
	const issue = (message) => context.errors.push(`${source}: ${message}: ${url}`);
	const warn = (message) => context.linkWarnings.add(`${source}: ${message}: ${url}`);

	if (key === 'href') {
		let target = raw ? sources.get(file) : page;
		// A site-relative legacy URL may have the same spelling as a source
		// folder. Keep explicit relative paths to existing sources intact.
		const targets = raw && (absolute || !target) && context.redirects.get('/' + file);
		if (targets) {
			const match = targets.get(hash) ?? targets.get('');
			if (match.id || targets.has(hash)) {
				return (
					basePath +
					match.page.route +
					suffix.split('#')[0] +
					(match.id ? '#' + encodeURIComponent(match.id) : '')
				);
			}
			target = match.page;
		}
		if (absolute) target = routes.get(route) ?? target ?? sources.get(asset);
		target ??= routes.get(route);
		// Imported sites also use the output filename or omit the extension.
		// Keep real routes, folder landings and files ahead of this fallback.
		const extension = path.posix.extname(file);
		if (!target && file && !pathname.endsWith('/') && (!extension || /^\.html$/i.test(extension))) {
			const stem = (name) => name.slice(0, name.length - extension.length);
			const match = context.stems.get(stem(file)) ?? context.stems.get(stem(asset));
			if (
				match &&
				!isPublicFile(contentRoot, asset) &&
				!(absolute && isPublicFile(staticRoot, file))
			)
				target = match;
		}
		if (target) {
			const destination = raw ? basePath + target.route : '';
			if (!hash) return destination + suffix;
			const prepared = context.prepared.get(sourceOf(target));
			let id = resolveFragment(prepared, hash);
			if (!id) {
				const alias = resolveAlias(context, page, target, sourceOf(target) + '#' + hash, suffix);
				if (alias !== undefined) return alias;
			}
			if (!id && url.startsWith('#')) {
				const { references } = context.documentsByRoute.get(page.route);
				id = resolveApiReference(prepared.anchors, target.headings, references, url);
			}
			// A published page can have a legacy reference hosted separately.
			// Only an exact path and fragment can opt in. Never apply a mount.
			if (!id && raw) {
				const external = context.externalLinks(file, suffix);
				if (external) return external;
			}
			if (id && id !== hash) return destination + suffix.split('#')[0] + '#' + encodeURI(id);
			if (!id)
				context.onMissing?.({
					target: sourceOf(target),
					hash,
					source,
					url,
					file,
					label,
					headings: prepared.headings
				});
			if (!id && !raw) {
				warn('heading link target not found, removed link');
				return null;
			}
			if (!id) issue('heading link target not found');
			return destination + suffix;
		}
		if (/\.mdx?$/i.test(asset) && !asset.startsWith('../') && !isPublicFile(contentRoot, asset)) {
			const alias = resolveAlias(context, page, null, asset + (hash ? '#' + hash : ''), suffix);
			if (alias !== undefined) return alias;
		}
		if (!file) return basePath + '/' + suffix;
		if (absolute && route === '/content') return basePath + route + suffix;
	}

	let sourceFile;
	if (isAsset(contentRoot, asset)) sourceFile = path.join(contentRoot, asset);
	else if (absolute && isAsset(staticRoot, file)) return basePath + url;
	else if (absolute && key === 'src')
		sourceFile = imageSource(contentRoot, context.imageRoot, asset);
	if (sourceFile) {
		assets.set(asset, sourceFile);
		return basePath + '/content/' + asset.split('/').map(encodeURIComponent).join('/') + suffix;
	}

	if (key === 'href') {
		const external = context.externalLinks(file, suffix, pathname);
		if (
			external &&
			!isPublicFile(contentRoot, asset) &&
			!context.draftPaths.has(asset.replace(/\.html$/i, '')) &&
			!(absolute && isPublicFile(staticRoot, file))
		)
			return external;
		const mapped = context.repositoryLinks.get(file);
		if (mapped && !/\.mdx?$/i.test(file)) {
			if (context.repository) return repositoryLink(context.repository, mapped, suffix);
			issue('repositoryLinks requires a GitHub site.repositoryUrl');
			return null;
		}
		// Prefer a real local destination over a bare reference label written as (label).
		const reference = context.documentsByRoute.get(page.route).references[url.toLowerCase()];
		if (/^[\w-]+$/.test(url) && /^https?:\/\//i.test(reference?.href)) return reference.href;

		// Link to JavaScript examples as source. Never serve them as scripts.
		const example = isScript(contentRoot, asset);
		// Resolve outside links against the repository path, never the local filesystem.
		const outside =
			!absolute && file.startsWith('../') && /\.(?:md|markdown|[cm]?[jt]sx?)$/i.test(file);
		if (example && !context.repositoryPath) {
			warn('JavaScript source, removed link (set site.repositoryPath)');
			return null;
		}
		if (example || outside) {
			const repoFile = context.repositoryPath
				? path.posix.join(context.repositoryPath, asset)
				: file.slice(3);
			if (isPublicPath(repoFile)) {
				if (context.repository) return repositoryLink(context.repository, repoFile, suffix);
				const reason = example ? 'JavaScript source' : 'outside the documentation folder';
				warn(reason + ', removed link (set site.repositoryUrl)');
				return null;
			}
		}
	}

	if (!context.draftPaths.has(asset.replace(/\.html$/i, '')))
		context.onMissing?.({ key, file, asset, absolute, url, source, hash, label });
	issue(key === 'src' ? 'Image target not found' : 'link target not found');
	return url;
}

// A dev server owns one cache. Invalidate the parent listing for additions
// and removals, and drop descendants when a directory moves.
function invalidate(cache, file) {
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

// An export includes draft sources and their assets, even if a draft has a
// conflicting slug. Keep them out of the public routes and validation graph.
export async function collectContentFiles(rootDir, contentDir, config, pluginRoot) {
	const cache = createCache();
	const { assets, errors } = await compileDocs(
		{ rootDir, contentDir, config, pluginRoot, includeDrafts: false },
		cache
	);
	assertValid(errors);
	const files = new Map(assets);
	const imageRoot = resolveImageRoot(contentDir, config?.imageRoot);
	for (const [file, doc] of cache.documents) {
		const source = path.relative(contentDir, file).split(path.sep).join('/');
		files.set(source, file);
		const { resources } = cache.rendered.get(source) ?? (await prepareMarkdown(doc.body));
		for (const { url, key } of resources) {
			if (isExternalUrl(url)) continue;
			const { asset, absolute } = resourcePath(source, url, contentDir);
			// Preserve the original example for link validation after export.
			// The production build still publishes only its repository URL.
			if (key === 'href' && isScript(contentDir, asset)) {
				files.set(asset, path.join(contentDir, asset));
			} else if (doc.frontmatter.draft) {
				if (isAsset(contentDir, asset)) files.set(asset, path.join(contentDir, asset));
				else if (absolute && key === 'src') {
					const image = imageSource(contentDir, imageRoot, asset);
					if (image) files.set(asset, image);
				}
			}
		}
	}
	return files;
}

export function createDocsCompiler(options) {
	let cache;
	return async function compile(changed = []) {
		cache ??= createCache();
		for (const file of changed) invalidate(cache, file);
		for (const file of changed) cache.directories.delete(path.dirname(file));
		try {
			return await compileDocs(options, cache);
		} catch (error) {
			// A parse failure may leave other reads in flight. Isolate the next attempt.
			cache = null;
			throw error;
		}
	};
}

export async function compileDocs(options, cache) {
	const stats = { parsed: 0, rendered: 0 };
	const documentsByRoute = new Map();
	const prepared = new Map();
	const draftPaths = new Set();
	const manifest = await createContentManifest({
		...options,
		draftPaths,
		documentsByRoute,
		prepared,
		cache,
		stats
	});
	if (cache) cache.rendered = prepared;
	const contentRoot = path.resolve(options.rootDir, options.contentDir);
	const context = {
		...indexPages(manifest.pages),
		draftPaths,
		basePath: options.basePath || '',
		contentRoot,
		imageRoot: resolveImageRoot(contentRoot, options.config?.imageRoot),
		staticRoot: options.staticRoot ?? path.join(options.rootDir, 'static'),
		onMissing: options.onMissing,
		repository: repositoryBase(options.config?.site?.repositoryUrl),
		repositoryLinks: repositoryLinks(options.config?.repositoryLinks),
		externalLinks: externalLinks(options.config?.externalLinks),
		repositoryPath: repositoryDirectory(contentRoot, options.config?.site?.repositoryPath),
		fragmentAliases: options.config?.fragmentAliases,
		prepared,
		documentsByRoute,
		assets: new Map(),
		linkWarnings: new Set(),
		errors: []
	};
	const redirects = planRedirects(options.config?.redirects, context, (page, hash) =>
		resolveFragment(prepared.get(sourceOf(page)), hash)
	);
	context.redirects = new Map();
	for (const [route, { files, targets }] of redirects) {
		context.redirects.set(route, targets);
		for (const file of files) context.redirects.set('/' + file, targets);
	}
	const html = new Map();
	const warnings = [];
	const imageAlts = fallbackImageAlts(options.config?.fallbackImageAlts);
	for (const page of manifest.pages) {
		const source = sourceOf(page);
		const { markdownTitle, htmlTitle, fallbackTitle, redirectFrom, generatedSections } =
			documentsByRoute.get(page.route);
		const untitled = !page.frontmatter.title && !markdownTitle && !htmlTitle && !fallbackTitle;
		const result = prepared.get(source);
		options.onPage?.({
			source,
			untitled,
			title: page.title,
			redirectFrom,
			generatedSections,
			anchors: result.anchors,
			headingGroups: result.headingGroups,
			sections: result.sections,
			resources: result.resources
		});
		if (untitled) {
			warnings.push(
				`${source}: missing page title. Add a frontmatter title, an H1 heading or a fallbackTitles entry.`
			);
		}
		// Starting a section resets its descendants. Siblings still share a
		// namespace even when there are deeper subheadings between them.
		for (const group of result.headingGroups) {
			const siblings = [];
			for (const { depth, title } of group) {
				siblings.length = depth + 1;
				const seen = (siblings[depth] ??= new Set());
				// Qualified API names can differ only in case, e.g. request.url and request.URL.
				const name = title.trim();
				const key = /^[a-z_$][\w$]*(?:\.[a-z_$][\w$]*)+(?:\(\))?$/i.test(name)
					? name
					: name.toLowerCase();
				if (seen.has(key)) warnings.push(`${source}: duplicate level ${depth} heading: ${title}`);
				seen.add(key);
			}
		}
		const alts = imageAlts.get(source);
		const urls = result.resources.map(({ url, key, attribs, label }) => {
			if (key === 'src' && !attribs.alt?.trim() && !alts?.has(url))
				warnings.push(`${source}: image is missing alt text: ${url}`);
			return resolveResource(context, page, url, key, label);
		});
		if (!result.urls || urls.some((url, i) => url !== result.urls[i])) {
			// Cache HTML and link metadata, not a DOM for every page. Recreate
			// an unchanged source's DOM only when a destination has changed.
			const render =
				result.render ??
				(await prepareMarkdown(result.body, (alias) => result.aliases.has(alias))).render;
			result.html = render(urls, alts);
			result.render = undefined;
			result.urls = urls;
			stats.rendered++;
		}
		html.set(page.route, result.html);
	}
	const linkWarnings = [...context.linkWarnings];
	warnings.push(...linkWarnings);
	return {
		manifest,
		html,
		redirects,
		assets: context.assets,
		errors: context.errors,
		warnings,
		linkWarnings,
		stats
	};
}

export function assertValid(issues) {
	if (issues.length)
		throw new Error(`Found ${issues.length} documentation issue(s)\n- ${issues.join('\n- ')}`);
}
