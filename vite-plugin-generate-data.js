import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import path from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import {
	assertValid,
	createDocsCompiler,
	repairReport,
	resolveImageRoot,
	sourceOf
} from './scripts/compile-docs.mjs';
import { collectReferences } from './scripts/automatic-repairs.mjs';
import { individualLinks, sourceAnchors } from './scripts/link-suggestions.mjs';
import { manifestModule } from './scripts/generate-content.mjs';
import { publicDir } from './scripts/content-paths.mjs';
import { resolvePythonPackages } from './scripts/python-api.mjs';
import { resolveIncludeRoots, resolveRepositoryIncludes } from './scripts/includes.mjs';
import { redirectHtml } from './scripts/redirects.mjs';
import { reportFile } from './src/lib/preview.js';
import { reviewHtml, selectionFile } from './src/lib/server/review.js';

const contentId = 'virtual:mark-static/content';
const pagesId = 'virtual:mark-static/pages';

function inside(root, file) {
	const relative = path.relative(root, file);
	return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

// Serve the already minified icon sheet directly. Keep relative font URLs
// intact and avoid processing thousands of icon selectors in Tailwind.
async function stageIcons(target) {
	const root = path.dirname(findPackageJSON('@fortawesome/fontawesome-free', import.meta.url));
	const icons = path.join(target, 'mark-static-icons');
	await fs.mkdir(icons);
	await fs.mkdir(path.join(icons, 'css'));
	await fs.copyFile(path.join(root, 'css/all.min.css'), path.join(icons, 'css/all.min.css'));
	await fs.cp(path.join(root, 'webfonts'), path.join(icons, 'webfonts'), { recursive: true });
}

async function stageAssets(rootDir, contentRoot, assets, previous, changed) {
	const target = path.join(rootDir, publicDir);
	const reset = !previous || changed.some((file) => !inside(contentRoot, file));
	if (reset) {
		await fs.rm(target, { recursive: true, force: true });
		await fs.cp(path.join(rootDir, 'static'), target, {
			recursive: true,
			filter: async (file) =>
				!inside(contentRoot, file) &&
				!/\.(md|markdown|mdx)$/i.test(file) &&
				!(await fs.lstat(file)).isSymbolicLink()
		});
		await stageIcons(target);
	} else {
		for (const file of previous.keys()) {
			if (!assets.has(file)) await fs.rm(path.join(target, 'content', file), { force: true });
		}
	}
	for (const [file, source] of assets) {
		if (!reset && previous.get(file) === source && !changed.some((name) => inside(name, source)))
			continue;
		const output = path.join(target, 'content', file);
		await fs.mkdir(path.dirname(output), { recursive: true });
		await fs.copyFile(source, output);
	}
	return reset;
}

// Only send the active edition's text when search is opened. Content hashes
// keep cached indexes in sync with the deployed routes and heading IDs.
async function stageSearch(rootDir, manifest, previous) {
	const byEdition = new Map(manifest.editions.map(({ prefix }) => [prefix, []]));
	for (const { edition, route, sections } of manifest.searchIndex)
		byEdition.get(edition).push([route, sections]);
	const files = new Set();
	for (const edition of manifest.editions) {
		const data = JSON.stringify(byEdition.get(edition.prefix));
		const hash = createHash('sha256').update(data).digest('hex').slice(0, 16);
		edition.searchFile = 'mark-static-search-' + hash + '.json';
		const file = path.join(rootDir, publicDir, edition.searchFile);
		files.add(file);
		if (!previous.has(file)) await fs.writeFile(file, data);
	}
	for (const file of previous) if (!files.has(file)) await fs.rm(file, { force: true });
	return files;
}

function previewReport(errors, warnings, reviewBuild) {
	const issues = [...errors, ...warnings];
	if (!issues.length) return '';
	const count = (items, kind) => items.length + ' ' + kind + (items.length === 1 ? '' : 's');
	const lines = [
		`${reviewBuild ? 'Review build' : 'Live preview'} · ${count(errors, 'error')} · ${count(warnings, 'warning')}`,
		...issues.slice(0, 5).map((text) => text.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' '))
	];
	if (issues.length > 5) lines.push(`… and ${issues.length - 5} more.`);
	lines.push(
		'Run mark-static check on this folder for all issues or mark-static import --guide to review repairs.'
	);
	return lines.join('\n');
}

// Broken destinations already have individual markers. Keep other content
// issues on the owning page without generating anchors in the article.
function addContentReview(unresolved, pages, contentIssues) {
	const notes = contentIssues.filter(
		({ kind }) => kind !== 'removed-link' && kind !== 'page-fallback'
	);
	if (!notes.length) return;
	const bySource = Map.groupBy(notes, (item) => item.source);
	for (const page of pages) {
		const source = sourceOf(page);
		const review = bySource.get(source);
		if (!review) continue;
		const entry = unresolved.get(page.route) ?? { source, issues: [] };
		unresolved.set(page.route, { ...entry, review });
	}
}

export default function dataGenerator(options) {
	const { rootDir, contentDir, config } = options;
	const { site, theme, homepage, content } = config;
	// Only the managed CLI sets this flag in its private workspace. A project
	// setting with the same name must never relax a standalone production build.
	const reviewBuild = options.build && !!options.pluginRoot && config.review === true;
	const publicConfig = JSON.stringify({ site, theme, homepage, content });
	const contentRoot = path.resolve(rootDir, contentDir);
	// A checkout may contain the build, dependencies and unrelated work.
	// Watch individual companion files, including missing images, only.
	const images = new Set();
	const references = reviewBuild && collectReferences();
	const warningKinds = reviewBuild && new Map();
	const compile = createDocsCompiler({
		...options,
		...references?.hooks,
		articleControls: true,
		onDiagnostic: reviewBuild
			? ({ severity, message, kind }) => {
					if (severity === 'warning') warningKinds.set(message, kind);
				}
			: options.onDiagnostic,
		preview: options.preview || reviewBuild,
		autoRepair: config.autoRepair,
		watchImage: options.preview ? (file) => images.add(file) : undefined
	});
	let watcher;
	let previous;
	let searchFiles = new Set();
	let modules;
	let buildWarnings = [];
	let lastReport = '';
	let lastRepairs = '';
	let legacyPages = new Map();
	async function refresh(changed = []) {
		images.clear();
		const {
			manifest,
			html,
			assets,
			redirects,
			errors,
			reviewErrors,
			warnings,
			linkWarnings,
			unresolved,
			repairs,
			contentIssues
		} = await compile(changed);
		if (images.size) watcher?.add([...images]);
		const summary = repairReport(repairs);
		if (summary !== lastRepairs) {
			if (summary) console.log(summary);
			else console.log('Live preview · No automatic repairs needed.');
			lastRepairs = summary;
		}
		if (reviewBuild) assertValid(reviewErrors);
		else if (options.build) {
			assertValid(config.strict ? [...errors, ...warnings] : errors);
			buildWarnings = linkWarnings;
		}
		if (options.preview || reviewBuild) {
			addContentReview(unresolved, manifest.pages, contentIssues);
			const report = previewReport(errors, reviewBuild ? warnings : linkWarnings, reviewBuild);
			if (report !== lastReport) {
				if (report) console.warn(report);
				else console.log('Live preview · All link and content issues resolved.');
				lastReport = report;
			}
		}

		const reset = await stageAssets(rootDir, contentRoot, assets, previous, changed);
		if (reviewBuild) {
			// Link and content warnings have richer per-page entries. Keep the
			// remaining checks (titles, duplicate headings, alt text) separate.
			const covered = new Set(linkWarnings);
			const otherWarnings = warnings
				.filter((message) => !covered.has(message))
				.map((message) => ({ message, kind: warningKinds.get(message) }));
			const { evidence } = references;
			const links = individualLinks(
				contentRoot,
				{ ...evidence, manifest, assets },
				sourceAnchors(evidence)
			);
			if (
				config.recovery?.options?.length ||
				config.recovery?.websites?.length ||
				links.some((link) => link.suggestion)
			) {
				await fs.copyFile(
					path.join(rootDir, 'src/lib/review-website.js'),
					path.join(rootDir, publicDir, 'review-website.js'),
					fs.constants.COPYFILE_EXCL
				);
				await fs.copyFile(
					path.join(rootDir, 'src/lib/review-selection.js'),
					path.join(rootDir, publicDir, selectionFile),
					fs.constants.COPYFILE_EXCL
				);
			}
			await fs.writeFile(
				path.join(rootDir, publicDir, reportFile),
				reviewHtml(
					unresolved,
					options.basePath,
					site?.name || 'Documentation',
					otherWarnings,
					links,
					config.recovery
				),
				{ flag: 'wx' }
			);
		}
		const next = new Map();
		for (const [route, redirect] of redirects) {
			const body = redirectHtml(redirect, options.basePath);
			next.set(route, body);
			for (const file of redirect.files) {
				if (options.build) {
					const output = path.join(rootDir, publicDir, file);
					await fs.mkdir(path.dirname(output), { recursive: true });
					await fs.writeFile(output, body, { flag: 'wx' });
				} else next.set('/' + file, body);
			}
		}
		legacyPages = next;
		if (reset) searchFiles.clear();
		searchFiles = await stageSearch(rootDir, manifest, searchFiles);
		manifest.searchIndex = [];
		for (const page of manifest.pages) delete page.searchText;
		previous = assets;
		// Avoid including the absolute source location in a managed site's bundle.
		if (path.isAbsolute(contentDir)) manifest.contentDir = '.';
		modules = new Map([
			['virtual:mark-static/config', 'export default ' + publicConfig + ';'],
			[contentId, manifestModule(manifest)],
			[
				pagesId,
				`export default new Map(${JSON.stringify([...html])});
export const unresolved = new Map(${JSON.stringify([...unresolved])});`
			]
		]);
	}

	return {
		name: 'mark-static-content',
		// Stage assets before Kit inventories the public directory for its manifest.
		enforce: 'pre',
		config: {
			order: 'pre',
			async handler() {
				await refresh();
				return { define: { 'import.meta.env.MARK_STATIC_REVIEW': JSON.stringify(reviewBuild) } };
			}
		},
		buildStart() {
			// SvelteKit loads the config for several builds. Report each warning once.
			if (options.build && this.environment.name === 'client')
				for (const warning of buildWarnings) console.warn('Warning: ' + warning);
		},
		resolveId(id) {
			if (modules.has(id)) return '\0' + id;
		},
		load(id) {
			if (id.startsWith('\0')) return modules.get(id.slice(1));
		},
		configureServer(server) {
			server.middlewares.use((request, response, next) => {
				if (!legacyPages.size) return next();
				let route;
				try {
					route = decodeURIComponent(request.url.split('?')[0]).replace(/\/$/, '');
				} catch {
					return next();
				}
				if (!legacyPages.has(route)) return next();
				response.setHeader('Content-Type', 'text/html; charset=utf-8');
				response.end(legacyPages.get(route));
			});
			let timeout;
			const pending = new Set();
			let queue = Promise.resolve();
			async function update(changed) {
				try {
					await refresh(changed);
					for (const { moduleGraph } of Object.values(server.environments)) {
						for (const id of modules.keys()) {
							const mod = moduleGraph.getModuleById('\0' + id);
							if (mod) moduleGraph.invalidateModule(mod);
						}
					}
					server.ws.send({ type: 'full-reload' });
				} catch (error) {
					previous = null;
					server.config.logger.error(error.message);
					server.ws.send({ type: 'error', err: { message: error.message, stack: error.stack } });
				}
			}

			const staticRoot = path.join(rootDir, 'static');
			const roots = [contentRoot, staticRoot];
			roots.push(...resolveIncludeRoots(contentRoot, config.includeRoots).values());
			const documents = resolveRepositoryIncludes(contentRoot, config.repositoryIncludes);
			if (documents)
				for (const file of documents.files) roots.push(path.join(documents.root, file));
			roots.push(...resolvePythonPackages(contentRoot, config.pythonPackages).values());
			const imageRoot = resolveImageRoot(contentRoot, config.imageRoot);
			if (imageRoot) roots.push(imageRoot);
			watcher = server.watcher;
			watcher.add([...roots, ...images]);
			server.watcher.on('all', (event, file) => {
				if (!images.has(file) && !roots.some((root) => inside(root, file))) return;
				if (inside(path.join(rootDir, '.svelte-kit'), file)) return;
				if (options.excludeDir && inside(options.excludeDir, file)) return;
				pending.add(file);
				clearTimeout(timeout);
				timeout = setTimeout(() => {
					const changed = [...pending];
					pending.clear();
					queue = queue.then(() => update(changed));
				}, 75);
			});
			server.httpServer?.once('close', () => clearTimeout(timeout));
		}
	};
}
