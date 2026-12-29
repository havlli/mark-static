import fs from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadProject, applyTheme, copyApp, normalizeBase } from './project.mjs';
import { reportMatch, repositoryFlags } from './repository-recovery.mjs';

const packageRoot = path.resolve(import.meta.dirname, '..');
const marker = '.mark-static-build';
const importHint =
	'Run mark-static import --guide on this directory to review issues and suggested repairs.';
const previewHint =
	'Run mark-static dev on the same directory to preview the docs while fixing these issues.';

async function checkOutput(output, content) {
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
	const entries = await fs.readdir(output);
	const stamp = path.join(output, marker);
	if (
		entries.length &&
		(!entries.includes(marker) ||
			!(await fs.lstat(stamp)).isFile() ||
			(await fs.readFile(stamp, 'utf8')) !== 'mark-static\n')
	) {
		throw new Error(`Output directory is not empty: ${output}. Choose a new --out-dir.`);
	}
	return true;
}

// Stage on the destination filesystem so a failed copy cannot destroy the last build.
async function publishBuild(source, output, content) {
	const parent = path.dirname(output);
	await fs.mkdir(parent, { recursive: true });
	const temp = await fs.mkdtemp(path.join(parent, '.mark-static-'));
	const next = path.join(temp, 'next');
	const previous = path.join(temp, 'previous');
	let keepBackup = false;
	try {
		await fs.cp(source, next, { recursive: true });
		await fs.writeFile(path.join(next, marker), 'mark-static\n');
		const replace = await checkOutput(output, content);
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

export async function runSite(command, args) {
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
			...(build
				? {
						'out-dir': { type: 'string' },
						strict: { type: 'boolean' },
						base: { type: 'string' }
					}
				: {
						port: { type: 'string' },
						host: { type: 'string' }
					})
		}
	});
	if (positionals.length > 1) throw new Error('Expected one Markdown directory.');
	if (values.legacy) {
		const { inspectScaffold, printScaffold } = await import('./migrate.mjs');
		printScaffold(await inspectScaffold(process.cwd()));
	}
	const project = await loadProject(values, positionals[0]);
	const { content, root, config, autoRepair } = project;
	const serveBuild =
		command === 'preview' &&
		!values.legacy &&
		!positionals.length &&
		values.repository === undefined;
	if (project.detected && !serveBuild) {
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
		const { manifest, errors, warnings, repairs } = await compileDocs({
			autoRepair,
			rootDir: root,
			staticRoot: project.standalone ? undefined : path.join(packageRoot, 'static'),
			contentDir: content,
			config,
			includeDrafts: values['include-drafts']
		});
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
	const output = path.resolve(values['out-dir'] ?? 'build');
	if (build) await checkOutput(output, content);
	const port = Number(values.port ?? 5173);
	if (!Number.isInteger(port) || port < 0 || port > 65535)
		throw new Error('Expected a valid --port number.');
	const base = normalizeBase(values.base ?? process.env.BASE_PATH ?? config.site.basePath);

	if (serveBuild) {
		const { preview } = await import('vite');
		const server = await preview({
			configFile: false,
			base: base + '/',
			appType: 'mpa',
			build: { outDir: output },
			preview: { host: values.host, port: values.port ? port : 4173 }
		});
		server.printUrls();
		return;
	}
	const cwd = process.cwd();
	const workspace = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'mark-static-app-')));
	let server;
	try {
		await prepareApp(workspace, { ...config, autoRepair });
		const watchTheme = await applyTheme(workspace, project);
		process.env.MARK_STATIC_SOURCE = content;
		process.env.MARK_STATIC_PROJECT = root;
		process.env.MARK_STATIC_OUTPUT = output;
		process.env.BASE_PATH = base;
		if (values['include-drafts']) process.env.INCLUDE_DRAFTS = 'true';
		process.chdir(workspace);
		const vite = await import('vite');
		// Managed workspaces have a private, fixed ESM config. Node can load it
		// directly without first bundling the compiler and its dependencies.
		if (build) {
			const builder = await vite.createBuilder({ configLoader: 'native', logLevel: 'warn' });
			await builder.buildApp();
			await publishBuild(path.join(workspace, 'build'), output, content);
			console.log(`Built documentation in ${output}`);
		} else {
			server = await vite.createServer({
				configLoader: 'native',
				server: { port, host: values.host, strictPort: values.port !== undefined }
			});
			watchTheme(server);
			await server.listen();
			server.printUrls();
			await new Promise((resolve) => {
				process.once('SIGINT', resolve);
				process.once('SIGTERM', resolve);
			});
		}
	} catch (error) {
		if (build && /documentation issue/.test(error.message)) console.error(previewHint);
		if (project.detected && /documentation issue|No Markdown content pages/.test(error.message))
			console.error(importHint);
		throw error;
	} finally {
		await server?.close();
		process.chdir(cwd);
		await fs.rm(workspace, { recursive: true, force: true });
	}
}
