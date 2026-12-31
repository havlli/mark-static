import path from 'node:path';
import { angularAssets, relativeDir } from './detect-import.mjs';
import {
	absent,
	documentExtension,
	imageSource,
	isPublicPath,
	publicEntry,
	resolveImageRoot
} from './content-paths.mjs';
import { siblingDocuments } from './sibling-docs.mjs';
import { repairHeadings } from './heading-repairs.mjs';
import { isRedirectPath } from './redirects.mjs';

export function collectReferences(onPage) {
	const evidence = {
		pages: new Map(),
		fragments: [],
		missing: [],
		images: [],
		imageRepairs: [],
		unresolvedLinks: []
	};
	const hooks = {
		onImageRepair: (repair) => evidence.imageRepairs.push(repair),
		onPage(page) {
			evidence.pages.set(page.source, page);
			onPage?.(page);
		},
		onMissing(resource) {
			evidence.unresolvedLinks.push(resource);
			if (resource.kind === 'repository') return;
			if (resource.target) evidence.fragments.push(resource);
			if (resource.key === 'href') evidence.missing.push(resource);
			if (resource.key === 'src') evidence.images.push(resource);
		}
	};
	return { evidence, hooks };
}

function imageRoots(content, images, source, projectRoot, watchFile) {
	if (!images.size) return [];
	const local = ['public', 'static'];
	const inside = [...local, '.vuepress/public', '.vitepress/public'];
	const candidates = new Set(inside);
	function add(base, dir) {
		const target = path.resolve(base, dir);
		const relative = projectRoot && relativeDir(projectRoot, target);
		if (relative !== '..' && !relative?.startsWith('../'))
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
		let found = false;
		for (const file of images) {
			if (!isPublicPath(file)) continue;
			const image = imageSource(content, root, file);
			if (image) found = true;
			if (watchFile && !root.startsWith(content + path.sep) && (image || absent(root, file)))
				watchFile(path.join(root, file));
			if (found && !watchFile) break;
		}
		return found;
	});
	// Keep local assets ahead of sibling sites, just like unconfigured builds.
	const preferred = matches.filter((dir) => local.includes(dir));
	if (preferred.length) return preferred;
	const bundled = matches.filter((dir) => inside.includes(dir));
	return bundled.length ? bundled : matches;
}

// Only suggest paths confirmed in this checkout. Never turn arbitrary missing
// pages into external URLs, and never publish scripts or directory contents.
function repositoryLink(root, repositoryPath, { file, absolute, url }, watchFile) {
	if (!isPublicPath(file) || documentExtension.test(file)) return;
	const target = absolute ? file : path.posix.join(repositoryPath, file);
	const entry = publicEntry(root, target);
	const directory = url.split(/[?#]/, 1)[0].endsWith('/');
	const example = /\.(?:html?|[cm]?[jt]sx?)$/i.test(file);
	if (watchFile && example && (entry?.isFile() || absent(root, target)))
		watchFile(path.join(root, target));
	// A site can mount a static demo under its documentation folder. Look
	// for its index before treating /demo/ and ./demo/ as different examples.
	if (absolute && directory) {
		const local = path.posix.join(repositoryPath, file);
		if (local !== target && publicEntry(root, local + '/index.html')?.isFile()) {
			if (absent(root, target)) return local + '/';
			return;
		}
	}
	if (entry?.isDirectory() && (absolute || directory)) return target + '/';
	if (entry?.isFile() && example) return target;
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
export function localRepairs(content, detected, compiled, notes, watchFile) {
	const { config, repositoryRoot, projectRoot } = detected;
	const settings = {};
	const titles = new Map(),
		links = new Map(),
		redirects = new Map();

	for (const { source, untitled, title, redirectFrom } of compiled.pages.values()) {
		if (untitled && title.trim()) titles.set(source, inferredTitle(title));
		addRedirects(redirects, source, redirectFrom, notes);
	}
	// Absolute and relative references can share one config key. Require
	// exactly one confirmed destination across all spellings.
	if (repositoryRoot && config.site?.repositoryPath) {
		const exact = new Map();
		const referencesToCheck = [
			...compiled.missing,
			...compiled.fragments.filter((item) => item.checkout)
		];
		for (const [file, references] of Map.groupBy(referencesToCheck, (item) => item.file)) {
			// Checkout links can depend on the originating guide. Keep each
			// repair scoped to its exact article and URL.
			if (references.some((item) => item.checkout || item.sibling)) {
				for (const { source, url, checkout, kind } of references) {
					if (!checkout) continue;
					const { target, directory, href } = checkout;
					const entry = publicEntry(repositoryRoot, target);
					if (watchFile && !directory && (entry?.isFile() || absent(repositoryRoot, target)))
						watchFile(path.join(repositoryRoot, target));
					if (directory ? !entry?.isDirectory() : !entry?.isFile()) continue;
					exact.set(JSON.stringify([source, kind, url]), { source, kind, from: url, to: href });
				}
				continue;
			}
			const targets = new Set(
				references.map((item) =>
					repositoryLink(repositoryRoot, config.site.repositoryPath, item, watchFile)
				)
			);
			if (targets.size > 1)
				notes.add(
					'Conflicting repository destinations for ' + file + '. Review these links manually.'
				);
			else if (!targets.has(undefined)) links.set(file, targets.values().next().value);
		}
		if (exact.size) settings.linkRepairs = [...exact.values()];
	}
	const images = new Set(
		compiled.images
			.filter(
				({ absolute, asset }) => absolute && /\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(asset)
			)
			.map(({ asset }) => asset)
	);
	// A full path in a detected image root takes priority over a shorter
	// match. Recheck with the selected root before reporting any recoveries.
	for (const { asset } of compiled.imageRepairs) images.add(asset);
	const roots = imageRoots(
		content,
		images,
		detected.source,
		projectRoot ?? detected.imageBoundary,
		watchFile
	);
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
	const legacy = [...redirects].filter(([, source]) => source && !source.includes('#'));
	if (legacy.length) settings.redirects = Object.fromEntries(legacy);
	return { settings, roots, redirects };
}

export function inferredTitle(title) {
	return title[0].toUpperCase() + title.slice(1);
}

// Re-evaluate the evidence on every refresh. Never persist inferred paths in
// the project's config or let a stale alias shadow a newly created heading.
export function resolveWithRepairs(options, content, resolve, titles) {
	const { config = {}, autoRepair, watchImage } = options;
	const settings = {};
	const detected = { source: content, ...autoRepair, config };
	const siblings = siblingDocuments(detected, watchImage);
	function check() {
		const { hooks, evidence } = collectReferences();
		const diagnostics = [];
		const assets = options.sourceAssets && new Map();
		const effective = { ...config, ...settings };
		if (config.linkRepairs && settings.linkRepairs)
			effective.linkRepairs = [...config.linkRepairs, ...settings.linkRepairs];
		const result = resolve({
			...options,
			siblings,
			...hooks,
			config: effective,
			sourceAssets: assets,
			onDiagnostic: options.onDiagnostic && ((issue) => diagnostics.push(issue))
		});
		return { evidence, result, diagnostics, assets };
	}
	let pass = check();
	const local = localRepairs(content, detected, pass.evidence, new Set(), watchImage);
	Object.assign(settings, local.settings);
	if (Object.keys(settings).length) {
		try {
			pass = check();
		} catch (error) {
			if (!settings.redirects || !error.message.startsWith('Redirect conflicts')) throw error;
			delete settings.redirects;
			pass = check();
		}
	}
	const headings = repairHeadings(content, pass.evidence);
	if (headings.length) {
		settings.fragmentAliases = Object.fromEntries(headings.map(({ from, to }) => [from, to]));
		pass = check();
	}
	if (settings.redirects) {
		for (const route of Object.keys(settings.redirects)) {
			if (!pass.result.redirects.has(route)) delete settings.redirects[route];
		}
		if (!Object.keys(settings.redirects).length) delete settings.redirects;
	}
	if (titles.size) settings.fallbackTitles = Object.fromEntries(titles);
	// Only the final destinations and remaining diagnostics belong to callers.
	for (const issue of pass.diagnostics) options.onDiagnostic(issue);
	if (pass.assets) for (const [file, source] of pass.assets) options.sourceAssets.set(file, source);
	if (options.onMissing) pass.evidence.unresolvedLinks.forEach(options.onMissing);
	if (options.onImageRepair) pass.evidence.imageRepairs.forEach(options.onImageRepair);
	if (options.onPage) pass.evidence.pages.forEach(options.onPage);
	return { ...pass.result, repairs: settings };
}
