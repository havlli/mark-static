import path from 'node:path';
import { angularAssets, relativeDir } from './detect-import.mjs';
import { imageSource, isPublicPath, publicEntry, resolveImageRoot } from './content-paths.mjs';
import { isRedirectPath } from './redirects.mjs';

function imageRoots(content, local, images, source, projectRoot) {
	if (!images.size) return [];
	const inside = [...local, '.vuepress/public', '.vitepress/public'];
	const candidates = new Set(inside);
	function add(base, dir) {
		const target = path.resolve(base, dir);
		if (!projectRoot || !relativeDir(projectRoot, target).startsWith('../'))
			candidates.add(relativeDir(content, target));
	}
	if (source !== content) {
		for (const dir of ['.', 'public', 'static', '.vuepress/public', '.vitepress/public'])
			add(source, dir);
	}
	for (const dir of ['../website/static', '../static', '../public']) add(source, dir);
	if (projectRoot) {
		for (const dir of ['website/static', 'static', 'public']) add(projectRoot, dir);
		if ([...images].every((file) => file.startsWith('assets/')) && angularAssets(projectRoot))
			add(projectRoot, 'src');
	} else if (source.endsWith(path.join('src', 'content', 'docs'))) add(source, '../../../public');
	const matches = [...candidates].filter((name) => {
		let root;
		try {
			root = resolveImageRoot(content, name);
		} catch {
			return false;
		}
		return [...images].some((file) => imageSource(content, root, file));
	});
	// Keep local assets ahead of sibling sites, just like unconfigured builds.
	const preferred = matches.filter((dir) => local.includes(dir));
	if (preferred.length) return preferred;
	const bundled = matches.filter((dir) => inside.includes(dir));
	return bundled.length ? bundled : matches;
}

// Only suggest paths confirmed in this checkout. Never turn arbitrary missing
// pages into external URLs, and never publish scripts or directory contents.
function repositoryLink(root, repositoryPath, { file, absolute, url }) {
	if (!isPublicPath(file) || /\.mdx?$/i.test(file)) return;
	const target = absolute ? file : path.posix.join(repositoryPath, file);
	const entry = publicEntry(root, target);
	if (entry?.isDirectory() && (absolute || url.split(/[?#]/, 1)[0].endsWith('/')))
		return target + '/';
	if (entry?.isFile() && /\.(?:html?|[cm]?[jt]sx?)$/i.test(file)) return target;
}

function addRedirects(redirects, source, redirectFrom, notes) {
	if (redirectFrom === undefined) return;
	for (const value of Array.isArray(redirectFrom) ? redirectFrom : [redirectFrom]) {
		const route = typeof value === 'string' && ('/' + value.replace(/^\//, '')).replace(/\/$/, '');
		if (!route || !isRedirectPath(route)) {
			notes.add(source + ' has an unsupported redirect_from path. Review redirects manually.');
		} else if (redirects.has(route) && redirects.get(route) !== source) {
			redirects.set(route, null);
			notes.add('Multiple pages claim ' + route + '. Choose one redirect destination.');
		} else redirects.set(route, source);
	}
}

// Only use published pages and unresolved references from the renderer.
// The import guide handles any choices that need an author's confirmation.
export function localRepairs(content, detected, compiled, notes) {
	const { config, repositoryRoot, projectRoot, local } = detected;
	const settings = {};
	const titles = new Map(),
		links = new Map(),
		redirects = new Map();

	for (const { source, untitled, title, redirectFrom } of compiled.pages.values()) {
		if (untitled && title.trim()) titles.set(source, title[0].toUpperCase() + title.slice(1));
		addRedirects(redirects, source, redirectFrom, notes);
	}
	// Absolute and relative references can share one config key. Require
	// exactly one confirmed destination across all spellings.
	if (repositoryRoot && config.site.repositoryPath) {
		for (const [file, references] of Map.groupBy(compiled.missing, (item) => item.file)) {
			const targets = new Set(
				references.map((item) => repositoryLink(repositoryRoot, config.site.repositoryPath, item))
			);
			targets.delete(undefined);
			if (targets.size > 1)
				notes.add(
					'Conflicting repository destinations for ' + file + '. Review these links manually.'
				);
			else if (targets.size === 1) links.set(file, targets.values().next().value);
		}
	}
	const images = new Set(
		compiled.images.filter(({ absolute }) => absolute).map(({ asset }) => asset)
	);
	// A full path in a detected image root takes priority over a shorter
	// match. Recheck with the selected root before reporting any recoveries.
	for (const { asset } of compiled.imageRepairs) images.add(asset);
	const roots = imageRoots(content, local, images, detected.source, projectRoot);
	if (roots.length === 1) settings.imageRoot = roots[0];
	if (titles.size) settings.fallbackTitles = Object.fromEntries(titles);
	if (links.size) settings.repositoryLinks = Object.fromEntries(links);
	// Some generators give a page outside the indexed folder a public
	// permalink such as /rules/index.html. Limit these to actual missing paths.
	const missingPaths = new Set(compiled.missing.map(({ file }) => '/' + file));
	for (const [source, { permalink }] of compiled.pages) {
		if (typeof permalink !== 'string' || !permalink.startsWith('/')) continue;
		const route = permalink.replace(/\/(?:index\.html)?$/, '');
		if (missingPaths.has(route) && isRedirectPath(route))
			addRedirects(redirects, source, route, notes);
	}
	const legacy = [...redirects].filter(([, source]) => source);
	if (legacy.length) settings.redirects = Object.fromEntries(legacy);
	return { settings, roots, redirects };
}
