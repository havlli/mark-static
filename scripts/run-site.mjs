import fs from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { URL } from 'node:url';
import { parseArgs, stripVTControlCharacters } from 'node:util';
import { loadProject, applyTheme, copyApp, normalizeBase, describeInput } from './project.mjs';
import { reportMatch, repositoryFlags, shellPath } from './repository-recovery.mjs';
import { importWarning, summarizeImport } from '../src/lib/server/import-report.js';
import { reportFile } from '../src/lib/preview.js';
import { websiteBase } from '../src/lib/review-website.js';

const packageRoot = path.resolve(import.meta.dirname, '..');
const marker = '.mark-static-build';
const reviewStamp = 'mark-static-review\n';
const productionStamp = 'mark-static\n';
const importHint =
	'Run mark-static import --guide on this directory to review issues and suggested repairs.';
// Keep the deployment path in the snapshot so preview needs no source files.
export async function readBuild(output) {
	const file = path.join(output, marker);
	const stat = await fs.lstat(file).catch((error) => {
		if (error.code !== 'ENOENT') throw error;
	});
	if (!stat?.isFile()) return;
	const stamp = await fs.readFile(file, 'utf8');
	if (stamp === productionStamp) return { review: false };
	if (stamp.startsWith(productionStamp + '/'))
		return { review: false, base: normalizeBase(stamp.slice(productionStamp.length)) };
	if (stamp.startsWith(reviewStamp))
		return { review: true, base: normalizeBase(stamp.slice(reviewStamp.length)) };
}

async function checkOutput(output, content, review) {
	const stat = await fs.lstat(output).catch((error) => {
		if (error.code !== 'ENOENT') throw error;
	});
	if (!stat) return false;
	if (!stat.isDirectory())
		throw new Error(`Output directory must be a regular directory: ${output}`);
	const real = await fs.realpath(output);
	if (real === content || content.startsWith(real + path.sep)) {
		throw new Error('Output directory must not contain the source directory.');
	}
	if ((await fs.readdir(output)).length && (await readBuild(output))?.review !== review) {
		throw new Error(`Output directory is not empty: ${output}. Choose a new --out-dir.`);
	}
	return true;
}

// Stage on the destination filesystem so a failed copy cannot destroy the last build.
async function publishBuild(source, output, content, review, base) {
	const parent = path.dirname(output);
	await fs.mkdir(parent, { recursive: true });
	const temp = await fs.mkdtemp(path.join(parent, '.mark-static-'));
	const next = path.join(temp, 'next');
	const previous = path.join(temp, 'previous');
	let keepBackup = false;
	try {
		await fs.cp(source, next, { recursive: true });
		await fs.writeFile(
			path.join(next, marker),
			review ? reviewStamp + base : productionStamp + (base || '/')
		);
		const replace = await checkOutput(output, content, review);
		if (replace) await fs.rename(output, previous);
		try {
			await fs.rename(next, output);
		} catch (error) {
			if (replace) {
				keepBackup = true;
				await fs.rename(previous, output);
				keepBackup = false;
			}
			throw error;
		}
	} finally {
		if (!keepBackup) await fs.rm(temp, { recursive: true, force: true });
	}
}

// Kit prints this directly to the console, bypassing Vite's logger. A managed
// project may have no package.json, or its preview script may run another app.
async function buildManagedSite(builder) {
	const log = console.log;
	console.log = (...args) => {
		if (args.length === 1 && typeof args[0] === 'string') {
			const message = stripVTControlCharacters(args[0]).trim();
			if (
				message === 'Run npm run preview to preview your production build locally.' ||
				message === 'Wrote site to "build"'
			)
				return;
		}
		log(...args);
	};
	try {
		await builder.buildApp();
	} finally {
		console.log = log;
	}
}

function previewCommand(values) {
	const command = 'npx mark-static preview' + (values.review ? ' --review' : '');
	if (!values['out-dir']) return command;
	const dir = shellPath(values['out-dir']);
	if (dir) return command + ' --out-dir=' + dir;
}

// A recovery command must select the same pages and repairs. Never replay a
// production destination, publishing arguments, or the strict validation flag.
function reviewCommand(values, source, base) {
	const selected = shellPath(source.startsWith('-') ? './' + source : source);
	if (!selected) return;
	const args = ['npx mark-static build', selected, '--review --serve'];
	for (const key of [
		'name',
		'theme',
		'background',
		'config',
		'no-config',
		'legacy',
		'include-drafts',
		...Object.keys(repositoryFlags)
	]) {
		const value = values[key];
		if (value === true) args.push('--' + key);
		else if (value !== undefined) {
			const argument = shellPath(value);
			if (!argument) return;
			args.push('--' + key + '=' + argument);
		}
	}
	if (base || values.base !== undefined) {
		const argument = shellPath(base || '/');
		if (!argument) return;
		args.push('--base=' + argument);
	}
	return args.join(' ');
}

// Keep the selected file or folder in follow-up commands. Skip shortcuts
// when they would silently discard any custom build or recovery settings.
function nextSource(values, source) {
	if (source && !shellPath(source)) return;
	if (
		Object.keys(values).some(
			(key) => !['port', 'host', 'no-config', 'base', 'strict', 'out-dir', 'review'].includes(key)
		)
	)
		return;
	const path = source?.startsWith('-') ? './' + source : source;
	return (values['no-config'] ? ' --no-config' : '') + (path ? ' ' + shellPath(path) : '');
}

// Give SvelteKit a private project root. Resolve dependencies relative to this
// installation so npm hoisting and pnpm's isolated layout both work.
async function prepareApp(workspace, config) {
	const { dependencies, imports } = JSON.parse(
		await fs.readFile(path.join(packageRoot, 'package.json'), 'utf8')
	);
	await copyApp(workspace);
	await fs.writeFile(
		path.join(workspace, 'package.json'),
		JSON.stringify({ private: true, type: 'module', dependencies, imports })
	);
	await fs.writeFile(
		path.join(workspace, 'markstatic.config.js'),
		`export default ${JSON.stringify(config)};\n`
	);
	for (const name of Object.keys(dependencies)) {
		const src = path.dirname(findPackageJSON(name, import.meta.url));
		const dest = path.join(workspace, 'node_modules', name);
		await fs.mkdir(path.dirname(dest), { recursive: true });
		await fs.symlink(await fs.realpath(src), dest, 'junction');
	}
}

export async function runSite(command, args, { publishing = false } = {}) {
	const build = command === 'build';
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			name: { type: 'string' },
			theme: { type: 'string' },
			background: { type: 'string' },
			config: { type: 'string' },
			'no-config': { type: 'boolean' },
			legacy: { type: 'boolean' },
			...(command !== 'generate' && repositoryFlags),
			'include-drafts': { type: 'boolean' },
			...((build || command === 'preview') && {
				review: { type: 'boolean' },
				'out-dir': { type: 'string' }
			}),
			...(build
				? {
						strict: { type: 'boolean' },
						serve: { type: 'boolean' },
						'site-url': { type: 'string' },
						website: { type: 'string' },
						sitemap: { type: 'string' },
						base: { type: 'string' }
					}
				: {
						port: { type: 'string' },
						host: { type: 'string' }
					})
		}
	});
	if (positionals.length > 1) throw new Error('Expected one Markdown file or directory.');
	const review = values.review === true;
	if (review && values.strict) throw new Error('Choose --review or --strict.');
	if (values.serve && (!review || values['out-dir'] !== undefined))
		throw new Error('Use --serve with build --review and omit --out-dir for a temporary review.');
	if (review && values['site-url'] !== undefined)
		throw new Error('Use --site-url only for a production build.');
	const output = path.resolve(values['out-dir'] ?? (review ? 'build-review' : 'build'));
	const port = Number(values.port ?? 5173);
	if (!Number.isInteger(port) || port < 0 || port > 65535)
		throw new Error('Expected a valid --port number.');
	if (command === 'preview' && review) {
		const allowed = ['review', 'out-dir', 'host', 'port'];
		if (positionals.length || Object.keys(values).some((key) => !allowed.includes(key)))
			throw new Error(
				'preview --review serves a static build. Use only --out-dir, --host or --port.'
			);
		const previous = await readBuild(output);
		if (!previous?.review)
			throw new Error(`No review build in ${output}. Run mark-static build --review first.`);
		return serveOutput(output, previous.base, values, port);
	}
	const saved =
		command === 'preview' &&
		!values.legacy &&
		!positionals.length &&
		values.repository === undefined &&
		values['repository-path'] === undefined;
	if (saved) {
		const previous = await readBuild(output);
		if (previous?.review) throw new Error('Use preview --review for a review site.');
		const index = await fs.lstat(path.join(output, 'index.html')).catch((error) => {
			if (error.code !== 'ENOENT') throw error;
		});
		if (index?.isFile() && (previous || values['out-dir'] === undefined)) {
			const base = previous?.base ?? normalizeBase(process.env.BASE_PATH);
			console.log('Serving saved build from ' + output);
			return serveOutput(output, base, values, port);
		}
		if (values['out-dir'] !== undefined)
			throw new Error('No saved production build here. Use preview --review for a review site.');
		console.log('No saved build yet. Starting live preview.');
	} else if (!build && values['out-dir'] !== undefined)
		throw new Error('Use --out-dir only when serving a saved build.');
	if (values.legacy) {
		const { inspectScaffold, printScaffold } = await import('./migrate.mjs');
		printScaffold(await inspectScaffold(process.cwd()));
	}
	const project = await loadProject(values, positionals[0]);
	console.log(describeInput(project));
	const selected = nextSource(values, positionals[0]);
	const previewHint =
		selected === undefined
			? 'Run npx mark-static dev with the same source and settings to preview the issues.'
			: 'Preview the issues with npx mark-static dev' + selected;
	const { content, root, config, autoRepair } = project;
	let website, sitemap;
	if (values.sitemap !== undefined) {
		if (!review || !autoRepair || values['include-drafts'])
			throw new Error(
				'Use --sitemap with build --review and automatic detection on published content.'
			);
		const { readSitemap } = await import('./migration-report.mjs');
		sitemap = readSitemap(values.sitemap);
	}
	if (values.website !== undefined) {
		if (!review || !autoRepair || values['include-drafts'])
			throw new Error(
				'Use --website with build --review and automatic detection on published content.'
			);
		const { trustedWebsite } = await import('./review-recovery.mjs');
		website = trustedWebsite(values.website);
	}
	if (project.detected) {
		reportMatch(project);
		const hints = [...project.detected.frameworks, config.site.repositoryUrl];
		if (config.includeRoots)
			hints.push('includeRoots ' + Object.values(config.includeRoots).join(', '));
		if (config.pythonPackages)
			hints.push('pythonPackages ' + Object.keys(config.pythonPackages).join(', '));
		if (hints.some(Boolean)) console.log('Detected ' + hints.filter(Boolean).join(', ') + '.');
	}
	if (values.strict) config.strict = true;
	if (command === 'generate') {
		const { writeContentManifest } = await import('./generate-content.mjs');
		const { outputFile } = await writeContentManifest({
			autoRepair,
			rootDir: root,
			contentDir: content,
			config,
			includeDrafts: values['include-drafts']
		});
		console.log(`Generated ${outputFile}`);
		return;
	}
	if (command === 'check') {
		const { compileDocs, assertValid, repairReport } = await import('./compile-docs.mjs');
		const compiled = await compileDocs({
			autoRepair,
			rootDir: root,
			staticRoot: project.standalone ? undefined : path.join(packageRoot, 'static'),
			contentDir: content,
			config,
			includeDrafts: values['include-drafts']
		});
		const { manifest, errors, warnings, repairs } = compiled;
		const warning = importWarning(summarizeImport(content, compiled));
		if (warning) warnings.push(warning);
		const report = repairReport(repairs);
		if (report) console.log(report);
		if (errors.length || warnings.length) {
			console.error(previewHint);
			if (project.detected) console.error(importHint);
		}
		assertValid([...errors, ...warnings]);
		console.log(`Checked ${manifest.pages.length} documentation pages.`);
		return;
	}
	if (build && !values.serve) await checkOutput(output, content, review);
	const address = values['site-url'] ?? process.env.MARK_STATIC_SITE_URL ?? config.site.url;
	// Only a validated public URL belongs in generated files. Repository URLs
	// and migration sources are not evidence of where this site is hosted.
	delete config.site.url;
	let siteUrl;
	if (build && !review && address !== undefined) {
		const valid = websiteBase(address);
		if (!valid)
			throw new Error(
				'Expected a public HTTPS site URL without credentials, a port, a query or a fragment.'
			);
		siteUrl = new URL(valid);
	}
	// A bare origin also works with a project's configured subdirectory.
	const urlPath = siteUrl?.pathname === '/' ? undefined : siteUrl?.pathname;
	const base = normalizeBase(
		values.base ?? process.env.BASE_PATH ?? urlPath ?? config.site.basePath
	);

	const cwd = process.cwd();
	const workspace = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'mark-static-app-')));
	const cleanup = () => fs.rm(workspace, { recursive: true, force: true });
	let server;
	try {
		let recovery;
		// Import skips plugins and drafts. Only offer project-wide changes
		// when this snapshot uses the same automatic detection as import.
		if (review && autoRepair && !values['include-drafts']) {
			const { planReview } = await import('./import.mjs');
			try {
				recovery = await planReview(project, sitemap);
				recovery.website = website;
			} catch (error) {
				// Optional import analysis must not block a valid review site.
				console.warn('Could not plan project recovery:', error.message);
				recovery = { unavailable: true };
			}
		}
		const canonicalBase = siteUrl && new URL(base + '/', siteUrl).href.slice(0, -1);
		await prepareApp(workspace, { ...config, autoRepair, review, recovery, canonicalBase });
		const watchTheme = await applyTheme(workspace, project);
		process.env.MARK_STATIC_SOURCE = content;
		process.env.MARK_STATIC_PROJECT = root;
		process.env.MARK_STATIC_OUTPUT = values.serve ? workspace : output;
		process.env.BASE_PATH = base;
		if (publishing) process.env.INCLUDE_DRAFTS = 'false';
		else if (values['include-drafts']) process.env.INCLUDE_DRAFTS = 'true';
		process.chdir(workspace);
		const vite = await import('vite');
		// Managed workspaces have a private, fixed ESM config. Node can load it
		// directly without first bundling the compiler and its dependencies.
		if (build) {
			const builder = await vite.createBuilder({ configLoader: 'native', logLevel: 'warn' });
			await buildManagedSite(builder);
			const { api } = builder.config.plugins.find(
				(plugin) => plugin.name === 'mark-static-content'
			);
			if (api.redirects.size) {
				const { verifyBookmarks } = await import('./migration-report.mjs');
				const total = await verifyBookmarks(path.join(workspace, 'build'), api.redirects, base);
				console.log(
					'Verified ' +
						total +
						' historical URL' +
						(total === 1 ? '' : 's') +
						' in the generated site.'
				);
			}
			const built = path.join(workspace, 'build');
			if (values.serve) {
				// Serve directly from the owner-only workspace. A previous review
				// (or a user directory named build-review) stays untouched.
				process.chdir(cwd);
				server = await serveOutput(built, base, values, port, cleanup);
				console.log('Temporary local review. Press Ctrl+C to stop and remove it.');
				await new Promise((resolve) => process.once('SIGINT', resolve));
				return;
			}
			if (api.articles) {
				const { writePublicExports } = await import('../src/lib/server/public-exports.js');
				await writePublicExports(built, api.articles, config.site, base, siteUrl?.origin);
			}
			await publishBuild(built, output, content, review, base);
			if (publishing) return { root, content, download: api.download };
			if (review) {
				console.log(`Built review site in ${output}`);
				console.log('Review report: ' + path.join(output, reportFile));
				const command = previewCommand(values);
				if (command) console.log('Serve the review with ' + command);
				console.log('Check source filenames and unresolved targets before sharing this directory.');
			} else {
				console.log(`Built documentation in ${output}`);
				const command = previewCommand(values);
				if (command) console.log('Preview the saved site with ' + command);
				console.log(
					'Publish the contents of ' +
						output +
						' to your static host or see https://havlli.github.io/mark-static/content/info/about-project/publishing'
				);
			}
		} else {
			server = await vite.createServer({
				configLoader: 'native',
				server: { port, host: values.host, strictPort: values.port !== undefined }
			});
			watchTheme(server);
			await server.listen();
			server.printUrls();
			if (selected !== undefined && !project.standalone) {
				console.log('After Ctrl+C, build locally or save a ZIP for a static host.');
				console.log('  npx mark-static build' + selected);
				console.log('  npx mark-static publish' + selected + ' --zip site.zip');
			}
			await new Promise((resolve) => {
				process.once('SIGINT', resolve);
				process.once('SIGTERM', resolve);
			});
		}
	} catch (error) {
		if (build && !review && error.reviewable) {
			const source = positionals[0] || path.relative(cwd, content) || '.';
			const retry = reviewCommand(values, source, base);
			// Keep the action visible even after a long list of diagnostics.
			error.message +=
				'\n\n' +
				(retry
					? 'Run this command to review locally. Saved builds stay unchanged.\n  ' + retry
					: 'Repeat this build with --review --serve, omitting --strict and --out-dir.');
		} else if (build && /documentation issue/.test(error.message)) console.error(previewHint);
		if (review && project.detected && !project.repository && /include/i.test(error.message))
			console.error(
				'For a copied folder, retry build --review with --repository <local-checkout> to recover project documents and examples.'
			);
		if (
			!error.reviewable &&
			project.detected &&
			/documentation issue|No Markdown content pages/.test(error.message)
		)
			console.error(importHint);
		throw error;
	} finally {
		await server?.close();
		process.chdir(cwd);
		await cleanup();
	}
}

async function serveOutput(output, base, values, port, cleanup) {
	const { preview } = await import('vite');
	const server = await preview({
		configFile: false,
		// Vite exits directly on SIGTERM, so also clean up in its close hook.
		...(cleanup && {
			root: path.dirname(output),
			plugins: [{ name: 'mark-static-review', closePreviewServer: cleanup }]
		}),
		base: base + '/',
		appType: 'mpa',
		build: { outDir: output },
		preview: cleanup
			? { host: '127.0.0.1', port: 0, cors: false, headers: { 'Cache-Control': 'no-store' } }
			: { host: values.host, port: values.port ? port : 4173 }
	});
	server.printUrls();
	const local = server.resolvedUrls?.local[0];
	if (values.review && local) console.log('Open the review report at ' + local + reportFile);
	return server;
}
