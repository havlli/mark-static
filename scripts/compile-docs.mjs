import { lstatSync } from 'node:fs';
import path from 'node:path';
import { isExternalUrl, renderMarkdownBody } from '../src/lib/markdown/render-content.js';
import { createContentManifest } from './generate-content.mjs';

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

// Only publish files referenced by visible pages. Never follow a symlink out of
// the source directory, or expose Markdown, hidden files or executable pages.
function isAsset(root, file) {
	if (!root || /\.(?:md|mdx|markdown|html?|js|mjs)$/i.test(file)) return false;
	let current = root;
	let stat;
	for (const segment of file.split('/')) {
		if (
			!segment ||
			segment.startsWith('.') ||
			segment === 'node_modules' ||
			/[\\:\0]/.test(segment)
		)
			return false;
		current = path.join(current, segment);
		stat = lstatSync(current, { throwIfNoEntry: false });
		if (!stat || stat.isSymbolicLink()) return false;
	}
	return stat.isFile();
}

function indexPages(pages) {
	const sources = new Map();
	const routes = new Map();
	for (const page of pages) {
		const source = sourceOf(page);
		sources.set(source, page);
		// A directory page can be linked by its filename or its parent folder.
		if (page.slugPath === page.edition) {
			const directory = path.posix.dirname(source);
			sources.set(directory === '.' ? '' : directory, page);
		} else if (source !== page.sourcePath) sources.set(page.sourcePath, page);
		routes.set(page.route, page);
	}
	return { sources, routes };
}

function resourcePath(source, url) {
	const [, raw, suffix] = url.match(/^([^?#]*)(.*)$/s);
	const pathname = decode(raw);
	const absolute = pathname.startsWith('/');
	const file = path.posix
		.normalize(absolute ? pathname.slice(1) : path.posix.join(path.posix.dirname(source), pathname))
		.replace(/\/$/, '')
		.replace(/^\.$/, '');
	const asset = absolute && file.startsWith('content/') ? file.slice('content/'.length) : file;
	return { raw, suffix, pathname, absolute, file, asset };
}

function resolveResource(context, page, url, key) {
	if (isExternalUrl(url)) return url;
	const { basePath, sources, routes, assets, contentRoot, staticRoot } = context;
	const source = sourceOf(page);
	const { raw, suffix, pathname, absolute, file, asset } = resourcePath(source, url);
	const hash = decode(url.split('#').slice(1).join('#'));
	const route = absolute
		? '/' + file
		: path.posix.resolve(path.posix.dirname(page.route), pathname);
	const issue = (message) => context.errors.push(`${source}: ${message}: ${url}`);

	if (key === 'href') {
		let target = raw ? sources.get(file) : page;
		if (absolute) {
			target = routes.get(route) ?? target;
			if (file.startsWith('content/')) target ??= sources.get(file.slice('content/'.length));
		}
		target ??= routes.get(route);
		if (target) {
			if (hash && !target.headings.some((heading) => heading.id === hash)) {
				issue('heading link target not found');
			}
			return raw ? basePath + target.route + suffix : url;
		}
		if (absolute && (route === '/' || route === '/content')) return basePath + route + suffix;
	}

	if (isAsset(contentRoot, asset)) {
		assets.set(asset, path.join(contentRoot, asset));
		return basePath + '/content/' + asset.split('/').map(encodeURIComponent).join('/') + suffix;
	}
	if (absolute && isAsset(staticRoot, file)) return basePath + url;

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
	const files = new Set(assets.keys());
	for (const [file, doc] of cache.documents) {
		const source = path.relative(contentDir, file).split(path.sep).join('/');
		files.add(source);
		if (!doc.frontmatter.draft) continue;
		await renderMarkdownBody(doc.body, (url) => {
			if (!isExternalUrl(url)) {
				const { asset } = resourcePath(source, url);
				if (isAsset(contentDir, asset)) files.add(asset);
			}
			return url;
		});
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

async function renderPage(context, page, body, previous, stats) {
	if (previous && previous.body === body) {
		// Check links against the new graph, including headings, drafts and assets.
		// A changed destination also requires rewriting the referring page.
		const start = context.errors.length;
		if (
			previous.resources.every(
				({ url, key, resolved }) => resolveResource(context, page, url, key) === resolved
			)
		)
			return previous;
		context.errors.length = start;
	}
	const resources = [];
	const warnings = [];
	const html = await renderMarkdownBody(body, (url, key, attrs) => {
		if (key === 'src' && !attrs.alt?.trim())
			warnings.push(`${sourceOf(page)}: image is missing alt text: ${url}`);
		const resolved = resolveResource(context, page, url, key);
		resources.push({ url, key, resolved });
		return resolved;
	});
	stats.rendered++;
	return { body, resources, html, warnings };
}

export async function compileDocs(options, cache) {
	const stats = { parsed: 0, rendered: 0 };
	const bodies = new Map();
	const manifest = await createContentManifest({ ...options, bodies, cache, stats });
	const context = {
		...indexPages(manifest.pages),
		basePath: options.basePath || '',
		contentRoot: path.resolve(options.rootDir, options.contentDir),
		staticRoot: path.join(options.rootDir, 'static'),
		assets: new Map(),
		errors: []
	};
	const html = new Map();
	const rendered = new Map();
	const warnings = [];
	for (const page of manifest.pages) {
		const source = sourceOf(page);
		if (!page.frontmatter.title && !page.headings.some((heading) => heading.depth === 1)) {
			warnings.push(`${source}: missing page title; add frontmatter title or an H1 heading`);
		}
		const seen = new Set();
		for (const { depth, title } of page.headings) {
			const key = depth + ':' + title.trim().toLowerCase();
			if (seen.has(key)) warnings.push(`${source}: duplicate level ${depth} heading: ${title}`);
			seen.add(key);
		}
		const result = await renderPage(
			context,
			page,
			bodies.get(page.route),
			cache?.rendered.get(source),
			stats
		);
		if (cache) rendered.set(source, result);
		warnings.push(...result.warnings);
		html.set(page.route, result.html);
	}
	if (cache) cache.rendered = rendered;
	return { manifest, html, assets: context.assets, errors: context.errors, warnings, stats };
}

export function assertValid(issues) {
	if (issues.length)
		throw new Error(`Found ${issues.length} documentation issue(s)\n- ${issues.join('\n- ')}`);
}
