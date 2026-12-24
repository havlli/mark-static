import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectPackage = JSON.parse(
	await fs.readFile(path.join(projectRoot, 'package.json'), 'utf8')
);

async function createFixture() {
	const tmpRoot = process.platform === 'darwin' ? '/private/tmp' : os.tmpdir();
	return fs.mkdtemp(path.join(tmpRoot, 'mark-static-package-smoke-'));
}

async function exists(filePath) {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

async function runPnpm(args, options = {}) {
	const pnpm = resolvePnpm();
	const commandArgs = [...pnpm.args, ...args];

	try {
		return await execFileAsync(pnpm.command, commandArgs, {
			cwd: options.cwd || projectRoot,
			env: {
				...process.env,
				...options.env,
				CI: '1',
				NO_COLOR: '1',
				PATH: [
					process.env.PNPM_HOME,
					process.env.npm_execpath ? path.dirname(process.env.npm_execpath) : '',
					path.join(os.homedir(), 'Library/pnpm'),
					path.join(os.homedir(), '.local/share/pnpm'),
					process.env.PATH
				]
					.filter(Boolean)
					.join(path.delimiter)
			},
			maxBuffer: 1024 * 1024 * 8
		});
	} catch (error) {
		error.message = `${pnpm.command} ${commandArgs.join(' ')}\n${error.message}`;
		throw error;
	}
}

function resolvePnpm() {
	const pnpmHome = process.env.PNPM_HOME;
	if (!pnpmHome) return { command: 'pnpm', args: [] };

	const shim = path.join(pnpmHome, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm');
	if (process.platform === 'win32' || !fsSync.existsSync(shim)) {
		return { command: shim, args: [] };
	}

	const source = fsSync.readFileSync(shim, 'utf8');
	const match = source.match(/\$basedir\/([^"]+pnpm\.cjs)/);
	if (!match) return { command: shim, args: [] };

	return { command: 'node', args: [path.join(pnpmHome, match[1])] };
}

async function runNode(args, options = {}) {
	try {
		return await execFileAsync('node', args, {
			cwd: options.cwd || projectRoot,
			env: {
				...process.env,
				CI: '1',
				NO_COLOR: '1'
			},
			maxBuffer: 1024 * 1024 * 8
		});
	} catch (error) {
		error.message = `node ${args.join(' ')}\n${error.message}`;
		throw error;
	}
}

test('packed package scaffolds a lockfile-valid buildable site', async (t) => {
	const fixture = await createFixture();
	t.after(() => fs.rm(fixture, { recursive: true, force: true }));
	const packDir = path.join(fixture, 'package');
	const unpackDir = path.join(fixture, 'unpacked');
	const targetDir = path.join(fixture, 'smoke-docs');
	const nodeModulesLinkType = process.platform === 'win32' ? 'junction' : 'dir';
	await fs.mkdir(packDir);
	await fs.mkdir(unpackDir);

	await runPnpm(['pack', '--pack-destination', packDir, '--json']);
	const tarballs = (await fs.readdir(packDir)).filter((file) => file.endsWith('.tgz'));
	assert.deepEqual(tarballs, [`${projectPackage.name}-${projectPackage.version}.tgz`]);
	const tarballPath = path.join(packDir, tarballs[0]);

	await execFileAsync('tar', ['-xzf', tarballPath, '-C', unpackDir], {
		maxBuffer: 1024 * 1024
	});
	const packageDir = path.join(unpackDir, 'package');
	await fs.symlink(
		path.join(projectRoot, 'node_modules'),
		path.join(packageDir, 'node_modules'),
		nodeModulesLinkType
	);
	const cli = path.join(packageDir, 'scripts/create-site.mjs');
	await t.test('renders an existing Markdown folder without a scaffold', async () => {
		await exerciseManagedSite(cli, fixture);
	});
	await t.test(
		'builds versioned translations with a trusted plugin under a deployment path',
		async () => {
			await exerciseEditions(cli, fixture);
		}
	);
	await t.test('exports an independent themed app with a working deployment command', async () => {
		await exerciseExport(cli, fixture);
	});

	await runNode([
		cli,
		targetDir,
		'--yes',
		'--name',
		'Smoke Docs',
		'--preset',
		'basic',
		'--theme',
		'mono',
		'--background',
		'none',
		'--deploy',
		'static',
		'--no-install',
		'--no-git'
	]);

	await runPnpm(['install', '--frozen-lockfile', '--lockfile-only'], { cwd: targetDir });
	await fs.symlink(
		path.join(projectRoot, 'node_modules'),
		path.join(targetDir, 'node_modules'),
		nodeModulesLinkType
	);
	await fs.writeFile(
		path.join(targetDir, 'static/content/draft.md'),
		'---\ndraft: true\n---\n# Hidden draft'
	);
	for (const basePath of ['', '/smoke-docs']) {
		await runPnpm(['build'], { cwd: targetDir, env: { BASE_PATH: basePath } });

		const home = await fs.readFile(path.join(targetDir, 'build/index.html'), 'utf8');
		assert.equal(await exists(path.join(targetDir, 'build/content/draft.md')), false);
		assert.equal(await exists(path.join(targetDir, 'build/content/01.Welcome.md')), false);
		const guide = await fs.readFile(
			path.join(targetDir, 'build/content/guides/authoring-content.html'),
			'utf8'
		);
		assert.ok(home.includes(`href="${basePath}/content/welcome"`));
		assert.ok(guide.includes(`href="${basePath}/css/github.min.css"`));
		assert.ok(guide.includes(`href="${basePath}/content/guides/authoring-content"`));
		assert.match(guide, /aria-current="page"/);
		assert.match(guide, /href="#authoring-content"/);
		assert.match(guide, /<h1 id="authoring-content">Authoring Content<\/h1>/);
	}

	const generatedPackage = JSON.parse(
		await fs.readFile(path.join(targetDir, 'package.json'), 'utf8')
	);

	assert.equal(generatedPackage.name, 'smoke-docs');
	assert.equal(generatedPackage.private, true);
	assert.equal(generatedPackage.packageManager, projectPackage.packageManager);
	assert.deepEqual(generatedPackage.imports, projectPackage.imports);
	assert.deepEqual(generatedPackage.engines, projectPackage.engines);
	assert.equal(generatedPackage.publishConfig, undefined);
	assert.equal(generatedPackage.scripts['package:check'], undefined);
	assert.equal(generatedPackage.scripts['pack:check'], undefined);
	assert.equal(generatedPackage.scripts['release:dry-run'], undefined);
	assert.equal(generatedPackage.scripts.prepack, undefined);
	assert.equal(generatedPackage.scripts['test:smoke'], undefined);
	assert.equal(await exists(path.join(targetDir, 'scripts/check-package.mjs')), false);
	assert.equal(await exists(path.join(targetDir, 'scripts/check-generated.mjs')), true);
	await fs.unlink(path.join(targetDir, 'node_modules'));
	await t.test('migrates a standalone project and restores its exact files and build', async () => {
		await exerciseMigration(cli, targetDir, tarballPath);
	});
});

async function exerciseEditions(cli, fixture) {
	const cwd = path.join(fixture, 'existing project');
	const config = path.join(cwd, 'markstatic.config.js');
	const original = await fs.readFile(config, 'utf8');
	await fs.writeFile(
		config,
		original.replace(
			'theme:',
			[
				"versions: ['stable', { id: 'v1', label: '1.x' }],",
				"locales: ['de', {id: 'en', label: 'English'}, {id: 'ar', messages: {language: 'اللغة'}}],",
				"plugins: [{use: './plugins/mark.mjs', options: {label: 'Edition', flag: 'SERVER_ONLY'}}],",
				'theme:'
			].join('\n')
		)
	);
	const files = {
		'plugins/label.mjs':
			'export const format = (label, locale, version) => [label, locale, version].join(" ");',
		'plugins/mark.mjs': [
			'import { format } from "./label.mjs";',
			'export default { transformMarkdown(md, {locale, version, options}) {',
			' return md.replace("EDITION", format(options.label, locale, version));',
			'} };'
		].join('\n'),
		'plugins/.env': 'PRIVATE',
		'docs/en/index.md': '# EDITION\n\n[Details](more.md)',
		'docs/en/more.md': '---\ntranslationKey: reference\n---\n# Details',
		'docs/ar/مرجع.md': '---\ntranslationKey: reference\n---\n# EDITION',
		'docs/v1/index.md': '# EDITION',
		'docs/v1/en/index.md': '# EDITION\n\n![Chart](chart.png)',
		'docs/v1/en/chart.png': 'old chart',
		'docs/v1/en/more.md': '---\ntranslationKey: reference\n---\n# Old details'
	};
	for (const [file, contents] of Object.entries(files)) {
		await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
		await fs.writeFile(path.join(cwd, file), contents);
	}
	const run = (...args) => runNode([cli, ...args], { cwd });
	assert.match((await run('check')).stdout, /Checked 9/);
	await run('generate');
	const generated = path.join(cwd, 'src/lib/generated/content.js');
	assert.match(await fs.readFile(generated, 'utf8'), /Edition en v1/);
	await run('generate', '--no-config');
	assert.doesNotMatch(await fs.readFile(generated, 'utf8'), /Edition en v1/);
	await run('build', '--out-dir', 'site');
	await verifyEditions(path.join(cwd, 'site'));
}

async function verifyEditions(output) {
	const read = (file) => fs.readFile(path.join(output, file), 'utf8');
	const page = await read('content/en/more.html');
	assert.match(page, /<html lang="en" dir="ltr">/);
	assert.match(page, /hreflang="de" href="\/custom\/content\/reference"/);
	assert.match(page, /href="\/custom\/content\/v1\/en\/more"/);
	assert.match(page, /Pages 2/);
	assert.doesNotMatch(page, /Getting started|Old details/);
	const arabic = await read('content/ar/مرجع.html');
	assert.match(arabic, /<html lang="ar" dir="rtl">/);
	assert.match(arabic, /aria-label="اللغة"/);
	assert.match(arabic, /href="\/custom\/content\/v1"/);
	assert.match(await read('content/reference.html'), /Auf dieser Seite/);
	const archived = await read('content/v1/en.html');
	assert.match(archived, /<h1 id="edition-en-v1">Edition en v1/);
	assert.match(archived, /src="\/custom\/content\/v1\/en\/chart.png"/);
	assert.equal(await read('content/v1/en/chart.png'), 'old chart');
	for (const file of await fs.readdir(output, { recursive: true })) {
		if (/\.(html|js|json)$/.test(file))
			assert.doesNotMatch(await read(file), /SERVER_ONLY|plugins\/mark\.mjs|HIDDEN_DRAFT_MARKER/);
	}
}

async function exerciseExport(cli, fixture) {
	const source = path.join(fixture, 'existing project');
	const cwd = path.join(fixture, 'standalone site');
	await runNode([cli, 'eject', cwd], { cwd: source });
	await fs.rename(source, path.join(fixture, 'relocated original'));
	const read = (file) => fs.readFile(path.join(cwd, file), 'utf8');
	const pkg = JSON.parse(await read('package.json'));
	assert.equal(pkg.private, true);
	assert.equal(pkg.scripts.build, 'vite build');
	assert.equal(pkg.dependencies['mark-static'] ?? pkg.devDependencies['mark-static'], undefined);
	assert.doesNotMatch(await read('markstatic.config.js'), /existing project/);
	for (const name of ['create-site', 'deploy', 'standalone', 'migrate', 'run-site', 'project']) {
		assert.equal(await exists(path.join(cwd, 'scripts', name + '.mjs')), false);
	}
	await runNode([cli, 'setup', 'vercel'], { cwd });
	const deployment = JSON.parse(await read('vercel.json'));
	assert.equal(deployment.buildCommand, 'pnpm build');
	assert.equal(deployment.outputDirectory, 'build');
	await runPnpm(['install', '--frozen-lockfile', '--ignore-scripts'], { cwd });
	await runPnpm(['check:generated'], { cwd });
	await runPnpm(['docs:check'], { cwd });
	await runPnpm(['build'], { cwd });
	await verifyEditions(path.join(cwd, 'build'));
	assert.equal(await exists(path.join(cwd, 'plugins/.env')), false);
	const home = await read('build/index.html');
	assert.match(home, /href="\/custom\/">Portal for Our Manual/);
	assert.match(home, /data-theme="pine"/);
	assert.match(home, /data-ms-theme="mono"/);
	assert.match(home, /data-ms-background="grid"/);
	assert.match(home, /href="\/custom\/content\/guides\/getting-started#setup"/);
	assert.match(
		await read('build/content/guides/getting-started.html'),
		/src="\/custom\/content\/guides\/diagram.png"/
	);
	assert.equal(await read('build/content/guides/diagram.png'), 'diagram');
	assert.match(await read('src/lib/theme/custom.css'), /--brand-test/);
	assert.match(await read('static/content/draft.md'), /HIDDEN_DRAFT_MARKER/);
	assert.equal(await read('static/content/private.png'), 'PRIVATE_IMAGE_MARKER');
	assert.doesNotMatch(await read('src/lib/generated/content.js'), /HIDDEN_DRAFT_MARKER/);
	assert.equal(await exists(path.join(cwd, 'build/content/private.png')), false);
	assert.equal(await exists(path.join(cwd, 'build/content/draft.html')), false);
}

async function exerciseMigration(cli, cwd, tarball) {
	const read = (file) => fs.readFile(path.join(cwd, file), 'utf8');
	const write = (file, value) => fs.writeFile(path.join(cwd, file), value);
	const migrate = (...args) => runNode([cli, 'migrate', ...args], { cwd });
	const original = JSON.parse(await read('package.json'));
	original.version = '7.3.2';
	original.scripts.build = 'vite build --logLevel warn';
	original.scripts.auditDocs = 'echo custom';
	await write('package.json', JSON.stringify(original));
	await write('src/custom-theme.css', 'body { --legacy-test: #123456; }');
	await write('static/logo.txt', 'custom logo');
	await write('src/routes/Header.svelte', '<header>Standalone header</header>');
	const files = [
		'package.json',
		'pnpm-lock.yaml',
		'src/routes/Header.svelte',
		'markstatic.config.js',
		'static/content/01.Welcome.md',
		'build/index.html'
	];
	const before = await Promise.all(files.map(read));
	const plan = await migrate();
	assert.match(plan.stdout, /Header.svelte/);
	assert.match(plan.stdout, /scripts.build/);
	assert.doesNotMatch(plan.stdout, /custom-theme.css/);
	assert.equal(await exists(path.join(cwd, '.mark-static-migration')), false);
	const apply = ['--apply', '--package', tarball];
	await assert.rejects(migrate(...apply), /accept-customizations/);
	assert.deepEqual(await Promise.all(files.map(read)), before);
	await migrate(...apply, '--accept-customizations');
	const managed = await read('package.json');
	const pkg = JSON.parse(managed);
	assert.equal(pkg.version, original.version);
	assert.equal(pkg.scripts.build, 'mark-static build');
	assert.equal(pkg.scripts['standalone:build'], original.scripts.build);
	assert.equal(pkg.scripts.auditDocs, original.scripts.auditDocs);
	assert.equal(pkg.dependencies.vite, undefined);
	assert.match(pkg.devDependencies['mark-static'], /^file:/);
	assert.equal(await read('build/logo.txt'), 'custom logo');
	assert.match(await read('build/index.html'), /data-ms-theme="mono"/);
	assert.equal(await exists(path.join(cwd, 'build/content/draft.md')), false);
	assert.match(await read('src/routes/Header.svelte'), /Standalone header/);
	await runPnpm(['docs:check'], { cwd });
	const setup = await runNode([cli, 'setup', 'github-pages', '--dry-run'], { cwd });
	assert.match(setup.stdout, /pnpm exec mark-static build/);
	assert.match(setup.stdout, /pnpm install --frozen-lockfile/);
	await runPnpm(['install', '--frozen-lockfile', '--lockfile-only'], { cwd });
	await assert.rejects(migrate(), /Already managed/);
	await write('package.json', managed + ' ');
	await assert.rejects(migrate('--rollback'), /package.json changed/);
	await write('package.json', managed);
	await migrate('--rollback');
	assert.deepEqual(await Promise.all(files.map(read)), before);
	assert.equal(await exists(path.join(cwd, '.mark-static-migration')), false);
	await runPnpm(['docs:check'], { cwd });
}

async function exerciseManagedSite(cli, fixture) {
	const cwd = path.join(fixture, 'existing project');
	const docs = path.join(cwd, 'docs');
	await fs.mkdir(path.join(docs, 'guides'), { recursive: true });
	const files = {
		'index.md': '# Manual\n\n[Getting started](./guides/getting-started.md#setup)',
		'guides/getting-started.md':
			'# Getting started\n\n## Setup\n\n[Options](../reference.md#options)\n\n![Diagram](./diagram.png)',
		'reference.md': '# Reference\n\n## Options\n\n[Home](./index.md)',
		'guides/diagram.png': 'diagram',
		'draft.md': '---\ndraft: true\n---\n# HIDDEN_DRAFT_MARKER\n\n![Hidden](private.png)',
		'private.png': 'PRIVATE_IMAGE_MARKER'
	};
	for (const [file, text] of Object.entries(files)) await fs.writeFile(path.join(docs, file), text);
	const output = path.join(cwd, 'site');
	const build = () =>
		runNode([cli, 'build', 'docs', '--base', '/manual', '--out-dir', 'site'], { cwd });
	await build();
	const read = (file) => fs.readFile(path.join(output, file), 'utf8');
	const home = await read('index.html');
	assert.match(home, /<h1 id="manual">Manual<\/h1>/);
	assert.match(home, /href="\/manual\/content\/guides\/getting-started#setup"/);
	const guide = await read('content/guides/getting-started.html');
	assert.match(guide, /href="\/manual\/content\/reference#options"/);
	assert.match(guide, /src="\/manual\/content\/guides\/diagram.png"/);
	assert.equal(await read('content/guides/diagram.png'), 'diagram');
	assert.match(await read('content/reference.html'), /href="\/manual\/">Home/);
	for (const file of await fs.readdir(output, { recursive: true })) {
		assert.doesNotMatch(file, /(\.md$|private\.png|draft\.html)/);
		if (/\.(html|js|json)$/.test(file))
			assert.doesNotMatch(await read(file), /HIDDEN_DRAFT_MARKER|PRIVATE_IMAGE_MARKER/);
	}
	const reference = path.join(docs, 'reference.md');
	await fs.writeFile(reference, '# Reference\n\n## Renamed');
	await assert.rejects(build(), /heading link target not found/);
	assert.equal(await read('index.html'), home);
	await fs.writeFile(reference, files['reference.md']);
	assert.deepEqual((await fs.readdir(cwd)).sort(), ['docs', 'site']);
	await fs.writeFile(
		path.join(cwd, 'markstatic.config.js'),
		`export default {
		site: {name: 'Our Manual', basePath: '/custom', language: 'de'},
		theme: {preset: 'mono', background: 'grid', skeleton: 'pine'}
	};`
	);
	for (const name of ['header', 'sidebar', 'search'])
		await runNode([cli, 'override', name], { cwd });
	const header = path.join(cwd, 'theme/components/Header.svelte');
	await fs.writeFile(
		header,
		`<script>let { site, href, children } = $props();</script>
		<a href={href('/')}>Portal for {site.name}</a>{@render children()}`
	);
	await fs.writeFile(
		path.join(cwd, 'theme/components/Sidebar.svelte'),
		`<script>let { navigation, children } = $props();</script>
		<div>Pages {navigation.length}</div>{@render children()}`
	);
	await fs.writeFile(path.join(cwd, 'theme/custom.css'), 'body { --brand-test: #123456; }');
	await exerciseDevServer(cli, cwd, reference, header);
	for (const [file, text] of Object.entries(files))
		assert.equal(await fs.readFile(path.join(docs, file), 'utf8'), text);
	const single = path.join(cwd, 'single');
	await fs.mkdir(single);
	await fs.writeFile(path.join(single, 'README.md'), '# Just one page');
	await runNode(
		[cli, 'build', 'single', '--out-dir', 'site', '--theme', 'forest', '--name', 'Branded'],
		{ cwd }
	);
	const singlePage = await read('index.html');
	assert.match(singlePage, /Just one page/);
	assert.match(singlePage, /lang="de"/);
	assert.match(singlePage, /data-theme="pine"/);
	assert.match(singlePage, /data-ms-theme="forest"/);
	assert.match(singlePage, /data-ms-background="grid"/);
	assert.match(singlePage, /href="\/custom\/">Portal for Branded/);
	assert.match(singlePage, /Pages 1/);
	const css = (await fs.readdir(output, { recursive: true })).filter((file) =>
		file.endsWith('.css')
	);
	assert.match((await Promise.all(css.map(read))).join(''), /--brand-test:/);
	assert.equal(await exists(path.join(output, 'content/reference.html')), false);
}

async function exerciseDevServer(cli, cwd, reference, header) {
	const child = spawn(process.execPath, [cli, 'dev', '--port', '0', '--host', '127.0.0.1'], {
		cwd,
		env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
	});
	let logs = '';
	child.stdout.on('data', (chunk) => (logs += chunk));
	child.stderr.on('data', (chunk) => (logs += chunk));
	const exit = once(child, 'exit');
	const original = await fs.readFile(reference, 'utf8');
	const component = await fs.readFile(header, 'utf8');
	const diagram = path.join(cwd, 'docs/guides/diagram.png');
	try {
		const deadline = Date.now() + 60000;
		while (!logs.includes('http://127.0.0.1:') && child.exitCode === null && Date.now() < deadline)
			await delay(100);
		const base = logs.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
		assert.ok(base, logs);
		const request = (route) =>
			globalThis.fetch(base + route, { signal: globalThis.AbortSignal.timeout(20000) });
		const home = await (await request('/')).text();
		assert.match(home, /<h1 id="manual">Manual/);
		assert.match(home, /Portal for Our Manual/);
		assert.match(home, /data-ms-theme="mono"/);
		assert.equal((await request('/content/draft.md')).status, 404);
		assert.equal((await request('/content/reference.md')).status, 404);
		assert.equal(await (await request('/content/guides/diagram.png')).text(), 'diagram');
		await fs.appendFile(reference, '\n\nReloaded document');
		async function waitFor(route, expected) {
			for (let attempt = 0; attempt < 50; attempt++) {
				await delay(200);
				if ((await (await request(route)).text()).includes(expected)) return;
			}
			assert.fail(`Missing ${expected} at ${route}\n${logs}`);
		}
		await waitFor('/content/reference', 'Reloaded document');
		await fs.writeFile(diagram, 'new image');
		await waitFor('/content/guides/diagram.png', 'new image');
		await fs.writeFile(header, component.replace('Portal for', 'Edited header for'));
		await waitFor('/', 'Edited header for Our Manual');
	} finally {
		child.kill('SIGTERM');
		await exit;
		await fs.writeFile(reference, original);
		await fs.writeFile(header, component);
		await fs.writeFile(diagram, 'diagram');
	}
}
