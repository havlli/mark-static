import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const createSiteScript = path.join(projectRoot, 'scripts/create-site.mjs');

async function createFixture() {
	return fs.mkdtemp(path.join(os.tmpdir(), 'mark-static-cli-'));
}

async function exists(filePath) {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

async function runCli(args, options = {}) {
	return execFileAsync(process.execPath, [createSiteScript, ...args], {
		cwd: options.cwd || projectRoot,
		env: {
			...process.env,
			NO_COLOR: '1',
			...options.env
		},
		maxBuffer: 1024 * 1024
	});
}

async function runPnpm(args, options = {}) {
	const pnpm = resolvePnpm();

	return execFileAsync(pnpm.command, [...pnpm.args, ...args], {
		cwd: options.cwd || projectRoot,
		env: {
			...process.env,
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
		maxBuffer: 1024 * 1024 * 4
	});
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

function parsePackJson(stdout) {
	const marker = '{\n  "name":';
	const start = stdout.lastIndexOf(marker);
	assert.notEqual(start, -1, `Could not find pack JSON in output:\n${stdout}`);
	return JSON.parse(stdout.slice(start));
}

test('discovers a project before loading the renderer and highlights only on demand', async (t) => {
	const loaded = new Set();
	const hooks = registerHooks({
		resolve(specifier, context, next) {
			loaded.add(specifier);
			return next(specifier, context);
		}
	});
	t.after(() => hooks.deregister());
	await import('../scripts/create-site.mjs');
	const { loadProject } = await import('../scripts/project.mjs');
	const docs = await createFixture();
	t.after(() => fs.rm(docs, { recursive: true, force: true }));
	await fs.writeFile(path.join(docs, 'index.md'), '# Manual');
	await loadProject({ 'no-config': true }, docs);
	assert.equal(loaded.has('marked'), false);

	const { renderMarkdownContent } = await import('../src/lib/markdown/render-content.js');
	const page = { assetsBase: '/content' };
	const plain = await renderMarkdownContent('# Manual\n\n~~~\n<code>&\n~~~', page);
	assert.match(plain, /&lt;code&gt;&amp;/);
	assert.equal(loaded.has('highlight.js'), false);
	const js = await renderMarkdownContent('~~~js\nconst x = 1;\n~~~', page);
	assert.match(js, /hljs-keyword">const/);
});

test('prints help without scaffolding a project', async () => {
	const { stdout } = await runCli(['--help']);

	assert.match(stdout, /Usage:/);
	assert.match(stdout, /mark-static init/);
	assert.match(stdout, /mark-static setup/);
	assert.match(stdout, /setup github-pages .*--repo acme\/handbook --dry-run/);
	assert.match(stdout, /--preset docusaurus\|mkdocs\|starlight\|gitbook/);
	assert.match(stdout, /mark-static eject/);
	assert.match(stdout, /mark-static import/);
	assert.match(stdout, /mark-static preview \[directory\|file\.md\]/);
	assert.match(stdout, /mark-static publish \[directory\|file\.md\]/);
	assert.match(stdout, /mark-static sources/);
	assert.match(stdout, /mark-static build .\/docs --review/);
	assert.match(stdout, /mark-static preview --review/);
	assert.match(stdout, /mark-static-review\.html/);
	assert.match(stdout, /mark-static preview .\/docs --repository/);
	assert.match(stdout, /mark-static build .*--repository-path/);
	assert.match(stdout, /unresolved links and images marked/);
	assert.match(stdout, /--guide/);
	assert.match(stdout, /--accept-repair/);
	assert.match(stdout, /--install, --no-install/);
	assert.match(stdout, /--git, --no-git/);
	assert.match(stdout, /--git-commit, --no-git-commit/);
	assert.match(stdout, /--list-presets/);
});

test('prints available scaffold presets', async () => {
	const { stdout } = await runCli(['--list-presets']);

	assert.match(stdout, /Content presets:/);
	assert.match(stdout, /minimal/);
	assert.match(stdout, /Migration presets/);
	assert.match(stdout, /starlight +src\/content\/docs/);
	assert.match(stdout, /Theme presets:/);
	assert.match(stdout, /Deployment targets:/);
});

test('published package contains the scaffold CLI template payload', async () => {
	const { stdout } = await runPnpm(['pack', '--dry-run', '--json']);
	const pack = parsePackJson(stdout);
	const files = new Set(pack.files.map((file) => file.path));

	assert.equal(files.has('.github/workflows/deploy.yml'), true);
	assert.equal(files.has('.github/workflows/ci.yml'), false);
	assert.equal(files.has('scripts/create-site.mjs'), true);
	assert.equal(files.has('scripts/deploy.mjs'), true);
	assert.equal(files.has('scripts/import.mjs'), true);
	assert.equal(files.has('scripts/remote-import.mjs'), true);
	assert.equal(files.has('src/lib/import-source.js'), true);
	assert.equal(files.has('scripts/review-recovery.mjs'), true);
	assert.equal(files.has('src/lib/review-website.js'), true);
	assert.equal(files.has('scripts/automatic-repairs.mjs'), true);
	assert.equal(files.has('scripts/sibling-docs.mjs'), true);
	assert.equal(files.has('scripts/shared-markdown.mjs'), true);
	assert.equal(files.has('scripts/myst.mjs'), true);
	assert.equal(files.has('src/lib/markdown/myst.js'), true);
	assert.equal(files.has('src/lib/markdown/myst-directives.js'), true);
	assert.equal(files.has('scripts/snippet-roots.mjs'), true);
	assert.equal(files.has('scripts/link-suggestions.mjs'), true);
	assert.equal(files.has('scripts/import-repairs.mjs'), true);
	assert.equal(files.has('scripts/url-prefixes.mjs'), true);
	assert.equal(files.has('scripts/guide-links.mjs'), true);
	assert.equal(files.has('scripts/detect-import.mjs'), true);
	assert.equal(files.has('scripts/external-link-suggestions.mjs'), true);
	assert.equal(files.has('scripts/hosted-api.mjs'), true);
	assert.equal(files.has('scripts/verify-api.mjs'), true);
	assert.equal(files.has('scripts/heading-repairs.mjs'), true);
	assert.equal(files.has('scripts/generated-docs.mjs'), true);
	assert.equal(files.has('scripts/historical-references.mjs'), true);
	assert.equal(files.has('scripts/standalone.mjs'), true);
	assert.equal(files.has('scripts/check-generated.mjs'), true);
	assert.equal(files.has('scripts/generate-content.mjs'), true);
	assert.equal(files.has('scripts/editions.mjs'), true);
	assert.equal(files.has('scripts/plugins.mjs'), true);
	assert.equal(files.has('src/hooks.server.js'), true);
	assert.equal(files.has('scripts/check-package.mjs'), true);
	assert.equal(files.has('CHANGELOG.md'), true);
	assert.equal(files.has('LICENSE'), true);
	assert.equal(files.has('README.md'), true);
	assert.equal(files.has('presets/content/minimal/01.Getting Started.md'), true);
	assert.equal(files.has('pnpm-lock.yaml'), true);
	assert.equal(files.has('vite.config.js'), true);
	assert.equal(files.has('svelte.config.js'), false);
	assert.equal(files.has('src/lib/fonts/geist.woff2'), true);
	assert.equal(files.has('static/css/geist-LICENSE.txt'), true);
	assert.equal(files.has('src/lib/reading.css'), true);
	assert.equal(files.has('src/lib/markdown/article.css'), true);
	assert.equal(files.has('src/website/fonts/instrument-serif-italic.woff2'), false);
	assert.equal(
		[...files].some((file) => file.startsWith('tests/')),
		false
	);
	assert.equal(
		[...files].some((file) => file.startsWith('static/content/')),
		false
	);
});

test('scaffolds a clean generated site with provider config', async () => {
	const fixture = await createFixture();
	const targetDir = path.join(fixture, 'acme-docs');

	const { stdout } = await runCli([
		targetDir,
		'--yes',
		'--name',
		'Acme Docs',
		'--description',
		'Acme documentation.',
		'--preset',
		'minimal',
		'--theme',
		'mono',
		'--background',
		'none',
		'--deploy',
		'netlify'
	]);

	const packageJson = JSON.parse(await fs.readFile(path.join(targetDir, 'package.json'), 'utf8'));
	const config = await fs.readFile(path.join(targetDir, 'markstatic.config.js'), 'utf8');
	const readme = await fs.readFile(path.join(targetDir, 'README.md'), 'utf8');
	const generatedContent = await fs.readFile(
		path.join(targetDir, 'src/lib/generated/content.js'),
		'utf8'
	);

	assert.equal(await exists(path.join(targetDir, 'src/website')), false);
	assert.match(stdout, /Created Acme Docs/);
	assert.match(stdout, /Project summary/);
	assert.match(stdout, /OK Project files written/);
	assert.equal(packageJson.name, 'acme-docs');
	assert.equal(packageJson.description, 'Acme documentation.');
	assert.equal(packageJson.private, true);
	assert.equal(packageJson.packageManager, 'pnpm@10.28.0');
	assert.equal(packageJson.pnpm?.overrides?.cookie, undefined);
	assert.equal(packageJson.imports['#lib/*'], './src/lib/*');
	assert.match(packageJson.dependencies['@sveltejs/kit'], /^\^3\./);
	assert.equal(packageJson.license, undefined);
	assert.equal(packageJson.homepage, undefined);
	assert.equal(packageJson.repository, undefined);
	assert.equal(packageJson.bugs, undefined);
	assert.equal(packageJson.keywords, undefined);
	assert.equal(packageJson.files, undefined);
	assert.equal(packageJson.bin, undefined);
	assert.equal(packageJson.publishConfig, undefined);
	assert.equal(packageJson.scripts['create-site'], undefined);
	assert.equal(packageJson.scripts['package:check'], undefined);
	assert.equal(packageJson.scripts['pack:check'], undefined);
	assert.equal(packageJson.scripts['release:check'], undefined);
	assert.equal(packageJson.scripts['release:dry-run'], undefined);
	assert.equal(packageJson.scripts.prepack, undefined);
	assert.equal(packageJson.scripts.prepublishOnly, undefined);
	assert.equal(packageJson.scripts.test, undefined);
	assert.equal(packageJson.scripts['test:smoke'], undefined);
	assert.match(config, /name: 'Acme Docs'/);
	assert.match(config, /preset: 'mono'/);
	assert.match(readme, /pnpm docs:check/);
	assert.match(generatedContent, /Getting Started/);
	assert.equal(await exists(path.join(targetDir, 'scripts/create-site.mjs')), false);
	assert.equal(await exists(path.join(targetDir, 'scripts/check-package.mjs')), false);
	assert.equal(await exists(path.join(targetDir, 'scripts/check-generated.mjs')), true);
	assert.equal(await exists(path.join(targetDir, 'tests')), false);
	assert.equal(await exists(path.join(targetDir, '.gitignore')), true);
	assert.equal(await exists(path.join(targetDir, '.npmrc')), true);
	assert.equal(await exists(path.join(targetDir, 'netlify.toml')), true);
	assert.equal(await exists(path.join(targetDir, '.github')), false);
});

test('init scaffolds into the current empty directory by default', async () => {
	const targetDir = await createFixture();

	await runCli(['init', '--yes', '--name', 'Local Docs', '--deploy', 'static'], { cwd: targetDir });

	const packageJson = JSON.parse(await fs.readFile(path.join(targetDir, 'package.json'), 'utf8'));
	const config = await fs.readFile(path.join(targetDir, 'markstatic.config.js'), 'utf8');

	assert.equal(packageJson.name, path.basename(targetDir).toLowerCase());
	assert.match(config, /name: 'Local Docs'/);
	assert.equal(await exists(path.join(targetDir, '.github')), false);
	assert.equal(await exists(path.join(targetDir, 'netlify.toml')), false);
	assert.equal(await exists(path.join(targetDir, 'vercel.json')), false);
});

test('github pages scaffold uses first-party pages deployment', async () => {
	const fixture = await createFixture();
	const targetDir = path.join(fixture, 'pages-docs');

	const { stdout } = await runCli([
		targetDir,
		'--yes',
		'--name',
		'Pages Docs',
		'--preset',
		'minimal',
		'--deploy',
		'github-pages'
	]);

	const workflow = await fs.readFile(path.join(targetDir, '.github/workflows/deploy.yml'), 'utf8');

	assert.match(stdout, /setup github-pages --dry-run --repo owner\/name/);
	assert.match(workflow, /actions\/upload-pages-artifact@v5/);
	assert.match(workflow, /actions\/deploy-pages@v5/);
	assert.doesNotMatch(workflow, /peaceiris/);
	assert.doesNotMatch(workflow, /FORCE_JAVASCRIPT_ACTIONS_TO_NODE24/);
});

test('can initialize git, install dependencies, and create an initial commit when requested', async () => {
	const fixture = await createFixture();
	const targetDir = path.join(fixture, 'ready-docs');
	const binDir = path.join(fixture, 'bin');
	const installLog = path.join(fixture, 'install.log');
	await fs.mkdir(binDir);
	const fakePnpm = path.join(binDir, 'pnpm');
	const fakePnpmSource = [
		'#!/usr/bin/env node',
		"const fs = require('node:fs');",
		`fs.writeFileSync(${JSON.stringify(installLog)}, process.cwd() + '\\n' + process.argv.slice(2).join(' '));`,
		''
	].join('\n');
	await fs.writeFile(fakePnpm, fakePnpmSource);
	await fs.chmod(fakePnpm, 0o755);

	const { stdout } = await runCli(
		[
			targetDir,
			'--yes',
			'--name',
			'Ready Docs',
			'--deploy',
			'static',
			'--install',
			'--git',
			'--git-commit'
		],
		{
			env: {
				PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
				GIT_AUTHOR_NAME: 'Mark Static Test',
				GIT_AUTHOR_EMAIL: 'mark-static@example.invalid',
				GIT_COMMITTER_NAME: 'Mark Static Test',
				GIT_COMMITTER_EMAIL: 'mark-static@example.invalid'
			}
		}
	);
	const installLogContents = await fs.readFile(installLog, 'utf8');
	const realTargetDir = await fs.realpath(targetDir);
	const { stdout: commitSubject } = await execFileAsync('git', ['log', '--format=%s', '-1'], {
		cwd: targetDir
	});
	const { stdout: gitStatus } = await execFileAsync('git', ['status', '--short'], {
		cwd: targetDir
	});

	assert.match(stdout, /Git repository initialized/);
	assert.match(stdout, /Dependencies installed/);
	assert.match(stdout, /Initial commit created/);
	assert.doesNotMatch(stdout, /\n {2}pnpm install/);
	assert.equal(await exists(path.join(targetDir, '.git')), true);
	assert.equal(installLogContents, `${realTargetDir}\ninstall`);
	assert.equal(commitSubject.trim(), 'Initial documentation site');
	assert.equal(gitStatus, '');
});

test('rejects conflicting post-scaffold flags', async () => {
	const fixture = await createFixture();

	await assert.rejects(
		runCli([path.join(fixture, 'install-conflict'), '--yes', '--install', '--no-install']),
		/Cannot use --install and --no-install together/
	);
	await assert.rejects(
		runCli([path.join(fixture, 'git-conflict'), '--yes', '--git', '--no-git']),
		/Cannot use --git and --no-git together/
	);
	await assert.rejects(
		runCli([path.join(fixture, 'commit-conflict'), '--yes', '--git-commit', '--no-git-commit']),
		/Cannot use --git-commit and --no-git-commit together/
	);
	await assert.rejects(
		runCli([path.join(fixture, 'no-git-commit'), '--yes', '--no-git', '--git-commit']),
		/Cannot use --no-git and --git-commit together/
	);
});

test('dev and build reject invalid inputs without scaffolding or overwriting user files', async (t) => {
	const cwd = await createFixture();
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	await assert.rejects(runCli(['dev', 'missing'], { cwd }), /Markdown directory not found/);
	await assert.rejects(runCli(['build', '--bogus'], { cwd }), /Unknown option/);
	assert.deepEqual(await fs.readdir(cwd), []);
	await fs.mkdir(path.join(cwd, 'docs'));
	await fs.writeFile(path.join(cwd, 'docs/README.md'), '# Notes');
	await fs.mkdir(path.join(cwd, 'build'));
	await fs.writeFile(path.join(cwd, 'build/user.txt'), 'keep');
	await assert.rejects(runCli(['build'], { cwd }), /Output directory is not empty/);
	await assert.rejects(runCli(['build', '--out-dir', 'docs'], { cwd }), /Output directory/);
	assert.equal(await fs.readFile(path.join(cwd, 'build/user.txt'), 'utf8'), 'keep');
	assert.equal(await fs.readFile(path.join(cwd, 'docs/README.md'), 'utf8'), '# Notes');
});

test('review builds and saved previews keep production output and project code separate', async (t) => {
	const cwd = await createFixture();
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	const run = (...args) => runCli(args, { cwd });
	await assert.rejects(run('build', '--review', '--strict'), /Choose --review or --strict/);
	for (const command of ['check', 'dev', 'generate'])
		await assert.rejects(run(command, '--review'), /Unknown option/);
	await assert.rejects(run('preview', '--review', 'docs'), /serves a static build/);
	await assert.rejects(
		run('preview', '--review', '--repository', 'upstream'),
		/serves a static build/
	);
	await assert.rejects(run('preview', '--out-dir', 'other'), /preview --review/);
	await fs.mkdir(path.join(cwd, 'docs'));
	await fs.mkdir(path.join(cwd, 'build'));
	await fs.mkdir(path.join(cwd, 'build-review'));
	await fs.writeFile(path.join(cwd, 'build/.mark-static-build'), 'mark-static\n');
	await fs.writeFile(
		path.join(cwd, 'build-review/.mark-static-build'),
		'mark-static-review\n/manual'
	);
	await assert.rejects(
		run('build', '--review', '--out-dir', 'build'),
		/Output directory is not empty/
	);
	await assert.rejects(run('build', '--out-dir', 'build-review'), /Output directory is not empty/);
	await fs.writeFile(path.join(cwd, 'markstatic.config.js'), 'throw Error("must skip config")');
	await assert.rejects(run('preview', '--review', '--out-dir', 'build'), /No review build/);
	await assert.rejects(run('preview', '--review', '--out-dir', 'missing'), /No review build/);
});

test('validates project themes, resolves config-relative paths and can skip project code', async (t) => {
	const cwd = await createFixture();
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	await fs.mkdir(path.join(cwd, 'nested/notes'), { recursive: true });
	await fs.writeFile(path.join(cwd, 'nested/notes/README.md'), '# Notes');
	await fs.writeFile(
		path.join(cwd, 'nested/project.mjs'),
		"export default {content:{dir:'notes'},theme:{preset:'forest'}}"
	);
	const config = ['--config', 'nested/project.mjs'];
	assert.match((await runCli(['check', ...config], { cwd })).stdout, /Checked 1/);
	await assert.rejects(runCli(['check', ...config, '--no-config'], { cwd }), /Choose --config/);
	await assert.rejects(
		runCli(['check', ...config, '--theme', 'unknown'], { cwd }),
		/Invalid theme preset/
	);
	await assert.rejects(
		runCli(['check', ...config, '--background', 'unknown'], { cwd }),
		/Invalid background/
	);
	const file = path.join(cwd, 'markstatic.config.js');
	await fs.writeFile(file, "export default {theme:{skeleton:'../escape'}}");
	await assert.rejects(runCli(['check', 'nested/notes'], { cwd }), /Invalid Skeleton theme/);
	await fs.writeFile(file, "throw new Error('Untrusted config ran')");
	assert.match(
		(await runCli(['check', 'nested/notes', '--no-config'], { cwd })).stdout,
		/Checked 1/
	);
	await assert.rejects(runCli(['migrate'], { cwd }), /No standalone/);
});

async function importFixture(t, files) {
	const cwd = await createFixture();
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	for (const [file, contents] of Object.entries(files)) {
		await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
		await fs.writeFile(path.join(cwd, file), contents);
	}
	const run = (...args) => runCli(args, { cwd });
	const inspect = async (...args) => JSON.parse((await run('import', '--json', ...args)).stdout);
	return { cwd, run, inspect };
}

test('a detached guide saves only its own chapters and works without the upstream checkout', async (t) => {
	const dir = 'docs/source/guide';
	const { cwd, run, inspect } = await importFixture(t, {
		'upstream/.git/config': '',
		'upstream/zensical.toml': [
			'[project]',
			'docs_dir = "docs/source"',
			'nav = ["other/index.md", { Guide = [{ Begin = "guide/z.md" }, "guide/a.md"] }]'
		].join('\n'),
		['upstream/' + dir + '/a.md']: '# A',
		['upstream/' + dir + '/z.md']: '# Z',
		'copy/a.md': '# A',
		'copy/z.md': '# Z'
	});
	const args = ['copy', '--repository', 'upstream', '--repository-path', dir];
	const local = 'upstream/' + dir;
	async function order(...args) {
		await run('generate', ...args);
		const module = await fs.readFile(path.join(cwd, 'src/lib/generated/content.js'), 'utf8');
		const { pages } = await import('data:text/javascript,' + encodeURIComponent(module));
		return pages.map((p) => p.breadcrumb.map((b) => b.title).join('/'));
	}
	assert.deepEqual(await order(local, '--no-config'), ['A', 'Z']);
	assert.deepEqual(await order(local), ['Guide/Begin', 'Guide/A']);
	assert.equal((await inspect('copy')).config.navigation, undefined);
	const saved = await inspect(...args, '--write');
	assert.deepEqual([...saved.errors, ...saved.warnings], []);
	assert.deepEqual(saved.config.navigation, {
		source: 'zensical.toml',
		items: [{ title: 'Guide', children: [{ file: 'z.md', title: 'Begin' }, { file: 'a.md' }] }]
	});
	await fs.rename(path.join(cwd, 'upstream'), path.join(cwd, 'gone'));
	assert.match((await run('check')).stdout, /Checked 2/);
	assert.deepEqual(await order(), ['Guide/Begin', 'Guide/A']);
});

test('guided import explains unmatched menu entries and duplicate book chapters', async (t) => {
	const { cwd, run, inspect } = await importFixture(t, {
		'mkdocs.yml': 'nav: [intro.md, missing.md]',
		'docs/intro.md': '# Introduction'
	});
	const menu = await inspect();
	assert.match(menu.issueGroups[0].action, /Check the menu/);
	const { stdout } = await run('import', '--guide');
	assert.match(stdout, /missing\.md/);
	assert.match(stdout, /Check the menu/);
	assert.doesNotMatch(stdout, /undefined/);
	await fs.writeFile(
		path.join(cwd, 'docs/SUMMARY.md'),
		'# Book\n\n- [Start](intro.md)\n- [Again](intro.md)'
	);
	const book = await inspect();
	assert.match(book.issueGroups[0].action, /Keep one link/);
	assert.equal(book.config.navigation, undefined);
});

test('import and check recover source filename case without saving a repair or editing Markdown', async (t) => {
	const source = '# Remotes\n\n[Scripts](./scripts.md#setup)';
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/configuration/remotes.md': source,
		'docs/configuration/Scripts.md': '# Scripts\n\n## Setup'
	});
	assert.match((await run('check', 'docs')).stdout, /Checked 2/);
	const plan = await inspect('docs', '--write');
	assert.deepEqual(plan.errors, []);
	assert.deepEqual(plan.unresolvedLinks, []);
	assert.equal(plan.config.linkRepairs, undefined);
	assert.match((await run('check')).stdout, /Checked 2/);
	assert.equal(await fs.readFile(path.join(cwd, 'docs/configuration/remotes.md'), 'utf8'), source);
});

test('import reports content loss after repairs and check catches it even with valid links', async (t) => {
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': '# Manual\n\n[One](#old) [Two](#old)\n\n## New',
		'docs/guide.md': '# Guide\n\n{{ render() }} {{ render() }}',
		'docs/blank.md': '---\ntitle: Empty\n---\n<ClientOnly />',
		'docs/snippet.md': '# Example\n\n{* docs_src/demo.py *}',
		'docs/hidden.md': '---\ndraft: true\n---\n{{ secret() }}'
	});
	const plan = await inspect();
	assert.deepEqual(plan.errors, []);
	assert.equal(plan.warnings.length, 4);
	assert.deepEqual(plan.contentIssues, [
		{ source: 'index.md', kind: 'removed-link', target: '#old', occurrences: 2 },
		{ source: 'blank.md', kind: 'empty-article', occurrences: 1 },
		{ source: 'guide.md', kind: 'template-call', target: 'render', occurrences: 2 },
		{
			source: 'snippet.md',
			kind: 'unavailable-include',
			target: 'docs_src/demo.py',
			occurrences: 1
		}
	]);
	assert.equal(plan.unresolvedLinks.length, 1);
	assert.ok(plan.issueGroups.every((issue) => issue.action));
	const { stdout } = await run('import', '--guide');
	assert.match(stdout, /Review content on 4 pages/);
	assert.match(stdout, /2 removed links/);
	assert.match(stdout, /2 unexpanded template calls/);
	assert.match(stdout, /1 unavailable include/);
	assert.doesNotMatch(stdout, /secret/);
	const saved = await inspect('--repair-link', plan.unresolvedLinks[0].id + '=#new', '--write');
	assert.deepEqual(saved.contentIssues, plan.contentIssues.slice(1));
	assert.equal(saved.config.contentIssues, undefined);
	assert.deepEqual(saved.unresolvedLinks, []);
	await assert.rejects(run('check'), /guide.md: unexpanded template call: render/);
	await fs.writeFile(path.join(cwd, 'docs/guide.md'), '# Guide\n\nExample: `{{ render() }}`');
	await fs.writeFile(path.join(cwd, 'docs/blank.md'), '# Filled');
	await fs.mkdir(path.join(cwd, 'docs/docs_src'));
	await fs.writeFile(path.join(cwd, 'docs/docs_src/demo.py'), 'print("hello")');
	assert.match((await run('check')).stdout, /Checked 4/);
});

test('managed commands discover a nested GitHub checkout and local public assets without writing settings', async (t) => {
	const { cwd, run, inspect } = await importFixture(t, {
		'.git/config':
			'[remote "other"]\n url = https://github.com/wrong/repo\n[remote "origin"]\n url = git@github.com:acme/manual.git\n',
		'package.json': '{"name":"manual","repository":"different/repo"}',
		'packages/docs/.vitepress/config.js': 'throw new Error("never execute")',
		'packages/docs/index.md':
			'# Start\n\n![Logo](/logo.svg) [Root](../../README.md) [Code](example.js)',
		'packages/docs/public/logo.svg': '<svg></svg>',
		'packages/docs/example.js': 'throw new Error("never execute")'
	});
	const plan = await inspect();
	assert.deepEqual(plan.frameworks, ['VitePress']);
	assert.deepEqual(plan.config.site, {
		repositoryUrl: 'https://github.com/acme/manual',
		repositoryPath: 'packages/docs',
		name: 'manual'
	});
	assert.equal(plan.config.imageRoot, 'public');
	assert.deepEqual(plan.errors, []);
	assert.deepEqual(plan.warnings, []);
	assert.match((await run('check')).stdout, /Checked 1/);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	await assert.rejects(run('check', 'packages/docs', '--no-config'), /Image target not found/);
	await run('eject', 'exported');
	const snapshot = await fs.readFile(path.join(cwd, 'exported/markstatic.config.js'), 'utf8');
	assert.match(snapshot, /repositoryPath: 'packages\/docs'/);
	assert.equal(
		await fs.readFile(path.join(cwd, 'exported/static/content/logo.svg'), 'utf8'),
		'<svg></svg>'
	);
	await fs.writeFile(
		path.join(cwd, 'markstatic.config.js'),
		"export default {content:{dir:'packages/docs'},site:{repositoryUrl:''}}"
	);
	await assert.rejects(run('check'), /Image target not found/);
});

test('import proposes validated portable settings and only creates a new file on request', async (t) => {
	const index = [
		'---',
		'redirect_from: [old-start, /welcome/]',
		'---',
		'# Start',
		'',
		'![Chart](/img/chart.png) [Example](/examples/sample.html) [All](/examples/)',
		'[Learn](01.learn-more.md#Install-) [Old](/old-start)',
		'',
		'```md',
		'![Other](/ignored.png)',
		'```'
	].join('\n');
	const { cwd, run, inspect } = await importFixture(t, {
		'package.json':
			'{"type":"commonjs","repository":{"url":"git+https://github.com/acme/guide.git"}}',
		'documentation/index.md': index,
		'documentation/01.learn-more.md': 'Intro\n\n## Install\n\n## Use',
		'documentation/secret.md':
			'---\ndraft: true\nredirect_from: /private\n---\n![Draft](/ignored.png)',
		'website/docusaurus.config.js': 'throw new Error("must not execute")',
		'website/static/img/chart.png': 'chart',
		'public/ignored.png': 'unused',
		'examples/sample.html': 'example'
	});
	const before = await fs.readdir(cwd, { recursive: true });
	const plan = await inspect('--dry-run');
	assert.deepEqual(await fs.readdir(cwd, { recursive: true }), before);
	assert.deepEqual(plan.frameworks, ['Docusaurus']);
	assert.equal(plan.pages, 2);
	assert.deepEqual([...plan.errors, ...plan.warnings], []);
	assert.equal(plan.config.content.dir, 'documentation');
	assert.equal(plan.config.site.repositoryUrl, 'https://github.com/acme/guide');
	assert.equal(plan.config.imageRoot, '../website/static');
	assert.deepEqual(plan.config.repositoryLinks, {
		examples: 'examples/',
		'examples/sample.html': 'examples/sample.html'
	});
	assert.deepEqual(plan.config.fallbackTitles, { '01.learn-more.md': 'Learn more' });
	assert.deepEqual(plan.config.redirects, { '/old-start': 'index.md', '/welcome': 'index.md' });
	assert.deepEqual(plan.config.fragmentAliases, { '01.learn-more.md#Install-': '#install' });
	const checked = await run('check');
	assert.match(
		checked.stdout,
		/Automatic repairs .*1 title .*2 repository links .*2 redirects .*1 heading mapping .*imageRoot ..\/website\/static/
	);
	assert.match(checked.stdout, /Checked 2/);
	assert.deepEqual(await fs.readdir(cwd, { recursive: true }), before);
	await assert.rejects(run('check', 'documentation', '--no-config'), /Image target not found/);
	assert.match((await run('import', '--write')).stdout, /Created markstatic.config.js/);
	const configured = await run('check');
	assert.match(configured.stdout, /Checked 2/);
	assert.doesNotMatch(configured.stdout, /Automatic repairs/);
	const config = path.join(cwd, 'markstatic.config.js');
	assert.match(await fs.readFile(config, 'utf8'), /^module.exports = /);
	await fs.writeFile(config, 'throw new Error("should not run")');
	assert.deepEqual(await inspect(), plan);
	await assert.rejects(run('import', '--write'), /Refusing to overwrite/);
	await assert.rejects(run('import', '--write', '--dry-run'), /Choose --write/);
	assert.equal(await fs.readFile(config, 'utf8'), 'throw new Error("should not run")');
	assert.equal(await fs.readFile(path.join(cwd, 'documentation/index.md'), 'utf8'), index);
});

test('standalone export preserves automatic repairs without keeping paths into the checkout', async (t) => {
	const { cwd, run } = await importFixture(t, {
		'package.json': '{"repository":"acme/manual"}',
		'docs/index.md':
			'# Start\n\n![Chart](/chart.png) [Demo](/example/demo.html) [Try](/legacy#Install-)',
		'docs/guide.md': '---\nredirect_from: /legacy\n---\nIntro\n\n## Install\n\n## Options',
		'website/static/chart.png': 'chart',
		'website/static/unused.png': 'extra',
		'example/demo.html': 'demo'
	});
	await run('eject', 'exported');
	const snapshot = await fs.readFile(path.join(cwd, 'exported/markstatic.config.js'), 'utf8');
	assert.match(snapshot, /fragmentAliases/);
	assert.match(snapshot, /fallbackTitles/);
	assert.match(snapshot, /repositoryLinks/);
	assert.doesNotMatch(snapshot, /autoRepair|website\/static|imageRoot/);
	assert.equal(await exists(path.join(cwd, 'exported/static/content/unused.png')), false);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	await fs.rename(path.join(cwd, 'website'), path.join(cwd, 'removed'));
	assert.match(
		(await run('check', '--config', 'exported/markstatic.config.js')).stdout,
		/Checked 2/
	);
});

test('import keeps unresolved targets visible, avoids ambiguous suggestions and ignores linked paths', async (t) => {
	const { cwd, inspect, run } = await importFixture(t, {
		'.git/config': '[remote "origin"]\nurl = https://secret@github.com/private/project.git',
		'package.json': '{"repository":"https://github.com.example.com/a/b"}',
		'docs/index.md':
			'---\nredirect_from: [/twice, /../unsafe]\n---\n# Index\n\n![Icon](/icon.png) [Bad](missing.md) [Old](guide.md#AB-) [Repo](../README.md)',
		'docs/guide.md': '---\nredirect_from: /twice\n---\n# Guide\n\n## A B\n\n## A.B',
		'website/static/icon.png': 'one',
		'public/icon.png': 'two',
		'other/config.js': 'keep'
	});
	await fs.symlink(path.join(cwd, 'other'), path.join(cwd, 'docs/public'), 'junction');
	await fs.symlink(path.join(cwd, 'other/config.js'), path.join(cwd, 'markstatic.config.js'));
	const plan = await inspect();
	assert.doesNotMatch(JSON.stringify(plan), /secret|github.com/);
	for (const key of ['redirects', 'imageRoot', 'fragmentAliases'])
		assert.equal(plan.config[key], undefined);
	assert.equal(plan.errors.length, 3);
	assert.match(plan.notes.join(' '), /Several directories/);
	assert.match(plan.notes.join(' '), /Multiple pages/);
	assert.match(plan.warnings.join(' '), /site.repositoryUrl/);
	await assert.rejects(run('import', '--write'), /Refusing to overwrite/);
	assert.equal(await fs.readFile(path.join(cwd, 'other/config.js'), 'utf8'), 'keep');
});

test('repository recovery keeps edited Markdown and exports only referenced companion files', async (t) => {
	const page = [
		'# Guide',
		'![Chart](/images/plot.png) [Examples](/examples/) [Source](../README.md)',
		'',
		'{* docs_src/app.py *}',
		'',
		'{{#include ../examples/sample.js}}'
	].join('\n');
	const { cwd, run, inspect } = await importFixture(t, {
		'copy/index.md': page,
		'copy/guide.md': '# My edits',
		'copy/CLAUDE.md': '@AGENTS.md',
		'upstream/docs/index.md': page,
		'upstream/src/CLAUDE.md': '@AGENTS.md',
		'upstream/docs/guide.md': '# Original',
		'upstream/docs/extra.md': '# Upstream only',
		'upstream/.git/config': '[remote "origin"]\nurl = git@github.com:acme/manual.git',
		'upstream/README.md': '# Project',
		'upstream/markstatic.config.js': 'throw new Error("never execute")',
		'upstream/docs_src/app.py': 'print("hello")',
		'upstream/docs_src/private.py': 'unreferenced',
		'upstream/examples/sample.js': 'throw new Error("example only")',
		'upstream/website/static/images/plot.png': 'picture',
		'upstream/website/static/images/other.png': 'unused'
	});
	const before = await inspect('copy');
	assert.match(before.notes.join(' '), /source links.*code examples.*site images.*--repository/);
	const args = ['copy', '--repository', 'upstream'];
	const check = await run('check', ...args);
	assert.match(check.stdout, /Using repository files from upstream\/docs \(matched index.md\)/);
	assert.match(check.stdout, /Checked 2 documentation pages/);
	assert.match((await run('check', '--repository', 'upstream')).stdout, /Checked 3/);
	await run('export', ...args, '--out-dir', 'portable');
	assert.match(
		await fs.readFile(path.join(cwd, 'portable/static/content/guide.md'), 'utf8'),
		/My edits/
	);
	assert.doesNotMatch(
		await fs.readFile(path.join(cwd, 'portable/markstatic.config.js'), 'utf8'),
		/upstream|autoRepair/
	);
	const { stdout } = await run('import', ...args, '--guide', '--dry-run');
	assert.match(stdout, /Recovered 2 example files, 1 image and 2 repository links/);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	const plan = await inspect(...args, '--write');
	assert.deepEqual(plan.repositoryRecovery, {
		directory: 'upstream',
		path: 'docs',
		matchedSource: 'index.md',
		images: 1,
		examples: 2,
		links: 2
	});
	assert.deepEqual([...plan.errors, ...plan.warnings], []);
	assert.equal(plan.pages, 2);
	assert.equal(plan.config.content.dir, 'copy');
	assert.equal(plan.config.site.repositoryPath, 'docs');
	assert.equal(plan.config.imageRoot, '../upstream/website/static');
	assert.deepEqual(plan.config.includeRoots, {
		docs_src: '../upstream/docs_src',
		'../examples': '../upstream/examples'
	});
	assert.deepEqual(plan.config.repositoryLinks, { examples: 'examples/' });
	assert.equal(await fs.readFile(path.join(cwd, 'copy/index.md'), 'utf8'), page);
	assert.equal(await exists(path.join(cwd, 'copy/images')), false);
	await run('check');
	await run('eject', 'exported');
	const exported = path.join(cwd, 'exported');
	assert.equal(
		await fs.readFile(path.join(exported, 'static/content/guide.md'), 'utf8'),
		'# My edits'
	);
	assert.equal(
		await fs.readFile(path.join(exported, 'static/content/images/plot.png'), 'utf8'),
		'picture'
	);
	const files = await fs.readdir(exported, { recursive: true });
	assert.ok(!files.some((file) => /other\.png|private\.py|extra\.md|CLAUDE\.md/.test(file)));
	await fs.rename(path.join(cwd, 'upstream'), path.join(cwd, 'removed'));
	await runCli(['check'], { cwd: exported });
	await runCli(['check'], { cwd: path.join(cwd, 'portable') });
});

test('a detached copy can use the current checkout without flags, even after local edits', async (t) => {
	const readme = '# Start\n\n[Project](../README.md) ![Chart](/chart.png)';
	const { cwd } = await importFixture(t, {
		'original/.git/config': '[remote "origin"]\nurl = git@github.com:acme/manual.git',
		'original/documentation/index.md': readme,
		'original/documentation/example.md': '# Example',
		'original/documentation/guide.md': '# Original',
		'original/documentation/other.md': '# Upstream only',
		'original/README.md': '# Project',
		'original/public/chart.png': 'chart',
		'edited/index.md': readme,
		'edited/example.md': '# Example',
		'edited/guide.md': '# Edited locally'
	});
	const root = path.join(cwd, 'original');
	const run = (...args) => runCli(args, { cwd: root });
	const { stdout } = await run('check', '../edited');
	assert.match(stdout, /Using repository files from documentation/);
	assert.match(stdout, /Checked 3/);
	const plan = JSON.parse((await run('import', '../edited', '--json')).stdout);
	assert.equal(plan.repositoryRecovery.path, 'documentation');
	assert.equal(plan.repositoryRecovery.links, 1);
	assert.equal(plan.repositoryRecovery.images, 1);
	assert.equal(plan.config.content.dir, '../edited');
	await assert.rejects(run('check', '../edited', '--no-config'), /Image target not found/);
	await run('eject', 'exported', '--from', '../edited');
	const snapshot = await fs.readFile(path.join(root, 'exported/markstatic.config.js'), 'utf8');
	assert.match(snapshot, /repositoryPath: 'documentation'/);
	assert.equal(await exists(path.join(root, 'markstatic.config.js')), false);
	assert.equal(await exists(path.join(root, 'exported/static/content/other.md')), false);
	assert.equal(
		await fs.readFile(path.join(root, 'exported/static/content/guide.md'), 'utf8'),
		'# Edited locally'
	);
});

test('automatic matching respects ownership, ambiguity, drafts and repeated boilerplate', async (t) => {
	const { cwd } = await importFixture(t, {
		'original/.git/config': '[remote "origin"]\nurl = https://github.com/acme/manual',
		'original/docs/index.md': '# Guide',
		'original/docs/repeated.md': '# Guide',
		'original/docs/private.md': '---\ndraft: true\n---\n# Hidden',
		'original/docs/intro.md': '# Intro',
		'original/docs/LICENSE.md': '# License'
	});
	const root = path.join(cwd, 'original');
	const copy = path.join(cwd, 'copy');
	await fs.cp(path.join(root, 'docs'), copy, { recursive: true });
	await fs.writeFile(path.join(copy, 'intro.md'), '# Edits');
	const inspect = async (...extra) =>
		JSON.parse((await runCli(['import', '../copy', '--json', ...extra], { cwd: root })).stdout);
	assert.equal((await inspect()).repositoryRecovery, undefined);
	assert.equal((await inspect('--repository', '.')).repositoryRecovery.path, 'docs');
	await fs.writeFile(path.join(copy, 'intro.md'), '# Intro');
	await fs.cp(path.join(root, 'docs'), path.join(root, 'website/docs'), { recursive: true });
	assert.equal((await inspect()).repositoryRecovery, undefined);
	await fs.mkdir(path.join(root, 'website/.git'));
	assert.equal((await inspect()).repositoryRecovery.path, 'docs');
	await fs.rename(path.join(root, 'website'), path.join(root, 'other'));
	await fs.mkdir(path.join(copy, '.git'));
	await fs.writeFile(
		path.join(copy, '.git/config'),
		'[remote "origin"]\nurl = https://github.com/acme/fork'
	);
	assert.equal((await inspect()).config.site.repositoryUrl, 'https://github.com/acme/fork');
});

test('a draft-only copy can still be checked without using drafts as checkout evidence', async (t) => {
	const draft = '---\ndraft: true\n---\n# Coming soon';
	const { cwd } = await importFixture(t, {
		'original/.git/config': '[remote "origin"]\nurl = https://github.com/acme/manual',
		'original/docs/soon.md': draft,
		'copy/soon.md': draft
	});
	const run = (...args) =>
		runCli(['check', '../copy', '--include-drafts', ...args], { cwd: path.join(cwd, 'original') });
	const { stdout } = await run();
	assert.match(stdout, /Checked 1 documentation pages/);
	assert.doesNotMatch(stdout, /Using repository files|github.com/);
	await assert.rejects(run('--repository', '.'), /No matching published Markdown page/);
});

test('repository document imports use only published snippets and export them outside static', async (t) => {
	const home = '--8<-- "README.md"\n\n[Changes](changelog.md#latest)';
	const changes = '--8<-- "CHANGELOG.md"';
	const license = '# Terms\n\n~~~text\n--8<-- "LICENSE"\n~~~';
	const { cwd, run, inspect } = await importFixture(t, {
		'copy/index.md': home,
		'copy/changelog.md': changes,
		'copy/license.md': license,
		'copy/draft.md': '---\ndraft: true\n---\n--8<-- "SECURITY.md"',
		'copy/examples.md': '# Examples\n\n![Site](/diagram.png)\n\n~~~md\n--8<-- "NOTICE"\n~~~',
		'upstream/docs/index.md': home,
		'upstream/docs/changelog.md': changes,
		'upstream/docs/license.md': license,
		'upstream/zensical.toml': '',
		'upstream/README.md':
			'# Guide\n\nShared overview\n\n![Example](demo.svg) ![Diagram](diagram.png)',
		'upstream/demo.svg': '<svg xmlns="http://www.w3.org/2000/svg"><title>Demo</title></svg>',
		'upstream/diagram.png': 'diagram',
		'upstream/public/diagram.png': 'site image',
		'upstream/unused.png': 'unused',
		'upstream/CHANGELOG.md': '# Latest\n\nNew release',
		'upstream/LICENSE': 'Public terms',
		'upstream/NOTICE': 'unused',
		'upstream/SECURITY.md': 'draft only'
	});
	const files = ['CHANGELOG.md', 'LICENSE', 'README.md'];
	const local = await inspect('upstream/docs');
	assert.deepEqual(local.config.repositoryIncludes, { dir: '..', files });
	await run('check', 'upstream/docs');
	await assert.rejects(run('check', 'upstream/docs', '--no-config'), /README.md/);
	const plan = await inspect('copy', '--repository', 'upstream', '--write');
	assert.deepEqual(plan.config.repositoryIncludes, { dir: '../upstream', files });
	assert.equal(plan.repositoryRecovery.images, 3);
	assert.match(plan.notes.join(' '), /demo.svg, diagram.png/);
	assert.deepEqual([...plan.errors, ...plan.warnings, ...plan.contentIssues], []);
	assert.match(plan.notes.join(' '), /Review repositoryIncludes/);
	await run('check');
	await run('eject', 'exported');
	const exported = path.join(cwd, 'exported');
	assert.deepEqual((await fs.readdir(path.join(exported, 'includes/repository'))).sort(), [
		...files,
		'demo.svg',
		'diagram.png'
	]);
	assert.equal(await exists(path.join(exported, 'static/content/demo.svg')), false);
	assert.equal(await exists(path.join(exported, 'static/content/unused.png')), false);
	assert.equal(
		await fs.readFile(path.join(exported, 'includes/repository/diagram.png'), 'utf8'),
		'diagram'
	);
	assert.equal(
		await fs.readFile(
			path.join(exported, 'static/content/.mark-static-images/diagram.png'),
			'utf8'
		),
		'site image'
	);
	assert.equal(await exists(path.join(exported, 'static/content/README.md')), false);
	assert.equal(await fs.readFile(path.join(exported, 'static/content/index.md'), 'utf8'), home);
	await fs.rename(path.join(cwd, 'upstream'), path.join(cwd, 'removed'));
	await runCli(['check'], { cwd: exported });
});

test('repository documents respect checkout boundaries, local sources and literal names', async (t) => {
	const { cwd, inspect } = await importFixture(t, {
		'.git/config': '',
		'README.md': 'outer',
		'project/.git/config': '',
		'project/docs/index.md':
			'# Manual\n\n--8<-- "README.md"\n\n--8<-- "LICENSE"\n\n--8<-- "NOTICE"',
		'project/docs/LICENSE': 'local',
		'project/LICENSE': 'external'
	});
	await fs.symlink('../README.md', path.join(cwd, 'project/NOTICE'));
	const plan = await inspect('project/docs');
	assert.equal(plan.config.repositoryIncludes, undefined);
	assert.deepEqual(
		plan.contentIssues.map(({ target }) => target),
		['README.md', 'NOTICE']
	);
});

test('repository matching rejects ambiguous, stale and unsafe checkout sources before writing', async (t) => {
	const { cwd, inspect, run } = await importFixture(t, {
		'copy/intro.md': '# Guide',
		'copy/private.md': '---\ndraft: true\n---\n# Hidden',
		'upstream/docs/intro.md': '# Guide',
		'upstream/website/docs/intro.md': '# Guide',
		'upstream/other/private.md': '---\ndraft: true\n---\n# Hidden',
		'upstream/other/intro.md': '# Unrelated',
		'upstream/package.json': '{"name":"manual","version":"1.0.0"}'
	});
	const args = ['copy', '--repository', 'upstream'];
	await assert.rejects(run('check', ...args), /Multiple checkout directories match/);
	await assert.rejects(run('build', 'copy', '--repository-path', 'docs'), /requires --repository/);
	await assert.rejects(run('dev', ...args, '--no-config'), /--repository.*--no-config/);
	await assert.rejects(
		run('preview', ...args, '--repository-path', 'other'),
		/No matching published/
	);
	await assert.rejects(inspect(...args, '--write'), /Multiple checkout directories match/);
	const plan = await inspect(...args, '--repository-path', 'website/docs');
	assert.equal(plan.repositoryRecovery.path, 'website/docs');
	await assert.rejects(
		inspect(...args, '--repository-path', 'other', '--write'),
		/No matching published/
	);
	await fs.symlink(path.join(cwd, 'copy'), path.join(cwd, 'upstream/linked'), 'junction');
	for (const dir of ['../copy', 'linked', '/tmp', '.git', 'docs/../docs'])
		await assert.rejects(
			inspect(...args, '--repository-path', dir, '--write'),
			/inside the checkout/
		);
	await assert.rejects(inspect('copy', '--repository-path', 'docs'), /requires --repository/);
	await assert.rejects(
		inspect('copy', '--repository', 'https://github.com/acme/manual'),
		/local checkout/
	);
	await fs.writeFile(path.join(cwd, 'copy/package.json'), '{"name":"manual","version":"2.0.0"}');
	await assert.rejects(inspect(...args, '--repository-path', 'docs', '--write'), /same release/);
	await assert.rejects(run('check', ...args, '--repository-path', 'docs'), /same release/);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	await fs.writeFile(path.join(cwd, 'markstatic.config.js'), 'throw new Error("never execute")');
	await assert.rejects(run('check', ...args), /--repository.*project config/);
});

test('nested MkDocs recovers declared snippets without a GitHub origin and respects checkout boundaries', async (t) => {
	const article = '# Start\n\n{* ../../docs_src/demo.py *}\n\n![Logo](/assets/logo.png)';
	const { inspect, run } = await importFixture(t, {
		'.git/config': '[remote "origin"]\nurl = https://github.com/wrong/parent',
		'project/docs/en/mkdocs.yml': 'site_name: Example',
		'project/docs/en/docs/index.md': article,
		'project/docs_src/demo.py': 'print("demo")',
		'project/src/assets/logo.png': 'asset',
		'project/angular.json': JSON.stringify({
			projects: {
				manual: { sourceRoot: 'src', architect: { build: { options: { assets: ['src/assets'] } } } }
			}
		}),
		'copy/index.md': article
	});
	const args = ['--repository', 'project', '--repository-path', 'docs/en/docs'];
	assert.match((await run('check', ...args)).stdout, /Checked 1/);
	assert.match((await run('check', 'copy', ...args)).stdout, /Checked 1/);
	const local = await inspect(...args);
	assert.equal(local.config.content.dir, 'project/docs/en/docs');
	assert.equal(local.config.site.repositoryUrl, undefined);
	assert.deepEqual(local.config.includeRoots, { '../../docs_src': '../../../docs_src' });
	assert.equal(local.config.imageRoot, '../../../src');
	const detached = await inspect('copy', ...args, '--write');
	assert.deepEqual(detached.config.includeRoots, { '../../docs_src': '../project/docs_src' });
	assert.equal(detached.repositoryRecovery.images, 1);
	assert.equal(detached.repositoryRecovery.examples, 1);
	assert.deepEqual([...detached.errors, ...detached.warnings], []);
	await run('check');
});

test('a nested guide discovers PyMdown sources, persists the mapping and exports just its inputs', async (t) => {
	const home = [
		'# Guide',
		'=== "Python"\n\n    ~~~python\n    --8<-- "python/guide/start.py:example"\n    ~~~',
		'--8<--\npython/guide/other.py:2:2\n--8<--',
		'~~~md\n--8<-- "python/ignored.py"\n~~~',
		';--8<-- "python/ignored.py"'
	].join('\n\n');
	const { cwd, run, inspect } = await importFixture(t, {
		'copy/index.md': home,
		'upstream/.git/config': '',
		'upstream/docs/source/guide/index.md': home,
		'upstream/docs/source/guide/draft.md': '---\ndraft: true\n---\n--8<-- "rust/private.rs"',
		'upstream/docs/source/src/python/guide/start.py':
			'hidden\n# --8<-- [start:example]\nprint("<script>")\n# --8<-- [end:example]',
		'upstream/docs/source/src/python/guide/other.py': 'unused\nsecond',
		'upstream/docs/source/src/python/ignored.py': 'private',
		'upstream/docs/source/src/rust/private.rs': 'private',
		'upstream/docs/source/snippets/python/guide/start.py': 'no matching section'
	});
	const args = ['copy', '--repository', 'upstream', '--repository-path', 'docs/source/guide'];
	const local = await inspect('upstream/docs/source/guide');
	assert.deepEqual(local.config.includeRoots, { python: '../src/python' });
	assert.deepEqual(local.contentIssues, []);
	assert.equal(local.repositoryRecovery.examples, 2);
	assert.equal((await inspect('copy')).config.includeRoots, undefined);
	await assert.rejects(
		run('check', 'upstream/docs/source/guide', '--no-config'),
		/missing or unsafe include/
	);
	assert.match((await run('check', ...args)).stdout, /includeRoots .*src\/python/);
	await run('export', ...args, '--out-dir', 'portable');
	const saved = await inspect(...args, '--write');
	assert.deepEqual(saved.config.includeRoots, { python: '../upstream/docs/source/src/python' });
	assert.deepEqual([...saved.errors, ...saved.warnings], []);
	await run('check');
	const portable = path.join(cwd, 'portable');
	const files = await fs.readdir(portable, { recursive: true });
	assert.equal(files.filter((file) => file.endsWith('.py')).length, 2);
	assert.ok(files.includes(path.join('includes', '0', 'guide', 'start.py')));
	await fs.rename(path.join(cwd, 'upstream'), path.join(cwd, 'gone'));
	await runCli(['check'], { cwd: portable });
	assert.equal(await fs.readFile(path.join(cwd, 'copy/index.md'), 'utf8'), home);
});

test('a VuePress manual reuses only referenced sibling examples and raster images in standalone exports', async (t) => {
	const home = '# Start\n\n@[code](@snippets/try.sh)\n\n![Plot](../assets/plot.png)';
	const { cwd, run, inspect } = await importFixture(t, {
		'copy/index.md': home,
		'upstream/book/index.md': home,
		'upstream/.vuepress/config.js': 'throw new Error("never execute")',
		'upstream/snippets/try.sh': 'echo example',
		'upstream/snippets/other.sh': 'private',
		'upstream/assets/plot.png': 'picture',
		'upstream/assets/other.png': 'private'
	});
	const args = ['copy', '--repository', 'upstream'];
	const initial = await inspect('copy');
	assert.equal(initial.errors.length, 2);
	await run('check', ...args);
	await run('export', ...args, '--out-dir', 'portable');
	const plan = await inspect(...args, '--write');
	assert.deepEqual([...plan.errors, ...plan.warnings, ...plan.contentIssues], []);
	assert.equal(plan.repositoryRecovery.images, 1);
	assert.equal(plan.repositoryRecovery.examples, 1);
	assert.equal(plan.config.siblingAssets, '../upstream/assets');
	assert.deepEqual(plan.config.includeRoots, { '@snippets': '../upstream/snippets' });
	await run('check');
	const portable = path.join(cwd, 'portable');
	const files = await fs.readdir(portable, { recursive: true });
	assert.ok(!files.some((file) => /other\.(png|sh)|static\/.*try\.sh/.test(file)));
	assert.equal(
		await fs.readFile(path.join(portable, 'includes/assets/plot.png'), 'utf8'),
		'picture'
	);
	await fs.rename(path.join(cwd, 'upstream'), path.join(cwd, 'removed'));
	await runCli(['check'], { cwd: portable });
	assert.equal(await fs.readFile(path.join(cwd, 'copy/index.md'), 'utf8'), home);
	await fs.mkdir(path.join(cwd, 'copy/@snippets'));
	await fs.writeFile(path.join(cwd, 'copy/@snippets/try.sh'), 'local');
	const local = await inspect('copy', '--repository', 'removed');
	assert.equal(local.config.includeRoots, undefined);
	assert.deepEqual(local.errors, []);
});

test('a matched checkout recovers only reviewed sibling media and exports it portably', async (t) => {
	const snapshots = [
		'# Snapshots',
		'<img src="../media/snapshot-testing.png" alt="Snapshot">',
		'~~~md\n![Example](../media/private.png)\n~~~'
	].join('\n\n');
	const cli = [
		'# CLI',
		'![Verbose](../media/verbose-reporter.png?v=2#report)',
		'![Tap](../media/tap-reporter.png) ![Again](../media/tap-reporter.png)'
	].join('\n\n');
	const images = ['snapshot-testing.png', 'tap-reporter.png', 'verbose-reporter.png'];
	const { cwd, run, inspect } = await importFixture(t, {
		'upstream/.git/config': '',
		'upstream/docs/04-snapshot-testing.md': snapshots,
		'upstream/docs/05-command-line.md': cli,
		...Object.fromEntries(images.map((name) => ['upstream/media/' + name, name])),
		'upstream/media/private.png': 'not for publication',
		'upstream/media/logo.svg': '<svg/>',
		'copy/04-snapshot-testing.md': snapshots,
		'copy/05-command-line.md': cli,
		'copy/draft.md': '---\ndraft: true\n---\n# Draft\n\n![Hidden](../media/private.png)',
		'media/snapshot-testing.png': 'untrusted neighbor'
	});
	assert.equal((await inspect('copy')).errors.length, 4);
	assert.equal((await inspect('upstream/docs')).config.siblingMedia, undefined);
	const args = ['copy', '--repository', 'upstream'];
	const auto = await runCli(['import', '../copy', '--json'], { cwd: path.join(cwd, 'upstream') });
	assert.deepEqual(JSON.parse(auto.stdout).config.siblingMedia.files, images);
	await run('check', ...args);
	await assert.rejects(run('export', ...args, '--out-dir', 'upstream/media/site'), /outside/);
	await run('export', ...args, '--out-dir', 'portable');
	const plan = await inspect(...args, '--write');
	assert.deepEqual([...plan.errors, ...plan.warnings], []);
	assert.equal(plan.repositoryRecovery.images, 3);
	assert.deepEqual(plan.config.siblingMedia, { dir: '../upstream/media', files: images });
	for (const image of images) assert.ok(plan.notes.some((note) => note.includes('media/' + image)));
	await run('check');
	const article = path.join(cwd, 'copy/05-command-line.md');
	assert.equal(await fs.readFile(article, 'utf8'), cli);
	await fs.appendFile(article, '\n\n![Extra](../media/private.png)');
	await assert.rejects(run('check'), /Image target not found: \.\.\/media\/private\.png/);
	const portable = path.join(cwd, 'portable');
	const media = path.join(portable, 'includes/media');
	assert.deepEqual((await fs.readdir(media)).sort(), images);
	for (const image of images)
		assert.equal(await fs.readFile(path.join(media, image), 'utf8'), image);
	assert.equal(await exists(path.join(portable, 'static/content/media')), false);
	assert.equal(
		await fs.readFile(path.join(portable, 'static/content/05-command-line.md'), 'utf8'),
		cli
	);
	await fs.rename(path.join(cwd, 'upstream'), path.join(cwd, 'removed'));
	await runCli(['check'], { cwd: portable });
});

test('a checkout recovers exact sibling manuals while retaining local articles and saved repairs', async (t) => {
	const source = [
		'# Manual',
		'[Tutorial](explore.md) [Command](/commands/docs/explore.md)',
		'[Usage](/commands/docs/explore.html?mode=all#usage) [Clean](/commands/docs/explore)',
		'[Index](/commands/) [Index HTML](/commands/index.html) [Relative](../commands/docs/explore#usage)',
		'[SDK](/reference/Client%20SDK.md#api) [Local](/reference/local.md)'
	].join('\n\n');
	const { cwd, run, inspect } = await importFixture(t, {
		'copy/index.md': source,
		'copy/explore.md': '# Tutorial',
		'copy/reference/local.md': '# Local',
		'upstream/book/index.md': source,
		'upstream/.git/config': '[remote "origin"]\nurl = https://github.com/acme/manual.git',
		'upstream/commands/docs/explore.md': '# Reference\n\n## Usage\n\nUnpublished text',
		'upstream/commands/README.md': '# Commands',
		'upstream/reference/Client SDK.md': '# API',
		'upstream/reference/local.md': '# Different'
	});
	const args = ['copy', '--repository', 'upstream'];
	const plan = await inspect(...args);
	const github = 'https://github.com/acme/manual/blob/HEAD/';
	assert.deepEqual(plan.errors, []);
	assert.equal(plan.repositoryRecovery.links, 7);
	assert.deepEqual(Object.fromEntries(plan.config.linkRepairs.map((r) => [r.from, r.to])), {
		'/commands/docs/explore.md': github + 'commands/docs/explore.md',
		'/commands/docs/explore.html?mode=all#usage':
			github + 'commands/docs/explore.md?mode=all#usage',
		'/commands/docs/explore': github + 'commands/docs/explore.md',
		'/commands/': github + 'commands/README.md',
		'/commands/index.html': github + 'commands/README.md',
		'../commands/docs/explore#usage': github + 'commands/docs/explore.md#usage',
		'/reference/Client%20SDK.md#api': github + 'reference/Client%20SDK.md#api'
	});
	await run('check', ...args);
	await run('import', ...args, '--write');
	await fs.rename(path.join(cwd, 'upstream'), path.join(cwd, 'moved'));
	await run('check');
	assert.equal(await fs.readFile(path.join(cwd, 'copy/index.md'), 'utf8'), source);
});

test('sibling destinations veto conflicting prefix and individual suggestions even without a remote', async (t) => {
	const source =
		'# Start\n\n[Command](/commands/a.md) [B](/commands/b.md) [C](/commands/c.md) [D](/commands/d.md#details)';
	const { cwd, inspect, run } = await importFixture(t, {
		'docs/index.md': source,
		'docs/a.md': '# A',
		'docs/b.md': '# B',
		'docs/c.md': '# C',
		'docs/d.md': '# D\n\n## Details'
	});
	const before = await inspect();
	const choice = before.repairSuggestions.find((item) => item.setting === 'urlPrefixes');
	assert.ok(choice);
	await fs.mkdir(path.join(cwd, '.git'));
	await fs.mkdir(path.join(cwd, 'commands'));
	await fs.writeFile(path.join(cwd, 'commands/a.md'), '# A command');
	await fs.writeFile(path.join(cwd, 'commands/d.md'), '# D command\n\n```md\n## Details\n```');
	const conflict = await inspect();
	assert.equal(conflict.errors.length, 4);
	assert.equal(
		conflict.unresolvedLinks.find((link) => link.url === '/commands/a.md').suggestion,
		undefined
	);
	assert.deepEqual(conflict.repairSuggestions, []);
	await assert.rejects(run('import', '--accept-repair', choice.id), /stale repair/);
	await fs.writeFile(
		path.join(cwd, '.git/config'),
		'[remote "origin"]\nurl = https://github.com/acme/project.git'
	);
	const resolved = await inspect();
	assert.equal(resolved.config.linkRepairs.length, 1);
	assert.equal(resolved.errors.length, 3);
	assert.deepEqual(resolved.repairSuggestions, []);
	assert.deepEqual(resolved.headingRepairs, []);
	assert.match(
		resolved.unresolvedLinks.find((link) => link.url.endsWith('#details')).action,
		/sibling/
	);
});

test('checkout recovery keeps conflicting relative and absolute source links unresolved', async (t) => {
	const page = '# Code\n\n[Root](/example.js) [Local](example.js) [Demo](demo.js#L1)';
	const { inspect } = await importFixture(t, {
		'copy/index.md': page,
		'source/docs/index.md': page,
		'source/package.json': '{"repository":"acme/manual"}',
		'source/example.js': 'root',
		'source/docs/example.js': 'local',
		'source/docs/demo.js': 'example'
	});
	const plan = await inspect('copy', '--repository', 'source');
	assert.deepEqual(plan.config.repositoryLinks, { 'demo.js': 'docs/demo.js' });
	assert.equal(plan.repositoryRecovery.links, 1);
	assert.match(plan.notes.join(' '), /Conflicting repository destinations for example.js/);
	assert.equal(plan.errors.length, 2);
});

test('checkout recovery confirms outside directory and example links before exporting exact destinations', async (t) => {
	const source = 'packaging/linux/README.md';
	const directory = '../../../extras/packaging/linux/?tab=readme#usage';
	const file = '../../../examples/hello%20world.py#L5';
	const page = `# Packaging\n\n[Linux](${directory}) [See also](${directory}) [Example](${file})`;
	const { cwd, run, inspect } = await importFixture(t, {
		['copy/' + source]: page,
		['repo/docs/' + source]: page,
		'repo/.git/config': '[remote "origin"]\nurl = https://github.com/acme/manual.git',
		'repo/extras/packaging/linux/Makefile': 'private',
		'repo/examples/hello world.py': 'private',
		'repo/examples/config.json': 'private',
		'outside/file.py': 'private'
	});
	const args = ['copy', '--repository', 'repo'];
	const plan = await inspect(...args);
	assert.deepEqual(plan.errors, []);
	assert.equal(plan.repositoryRecovery.links, 3);
	assert.deepEqual(plan.config.linkRepairs, [
		{
			source,
			kind: 'link',
			from: directory,
			to: 'https://github.com/acme/manual/tree/HEAD/extras/packaging/linux?tab=readme#usage'
		},
		{
			source,
			kind: 'link',
			from: file,
			to: 'https://github.com/acme/manual/blob/HEAD/examples/hello%20world.py#L5'
		}
	]);
	assert.match((await run('check', ...args)).stdout, /2 source links/);
	await run('export', ...args, '--out-dir', 'portable');
	const exported = path.join(cwd, 'portable');
	const files = await fs.readdir(exported, { recursive: true });
	assert.ok(!files.some((file) => /Makefile|world\.py/.test(file)));
	await fs.symlink(path.join(cwd, 'outside'), path.join(cwd, 'repo/linked'), 'junction');
	const rejected = [
		'../../../linked/',
		'../../../linked/file.py',
		'../../../../outside/file.py',
		'../../../extras/../examples/hello%20world.py',
		'../../../examples%2Fhello%20world.py',
		'../../../examples/missing.py',
		'../../../examples/config.json',
		'../../../examples/hello%20world.py/'
	];
	await fs.writeFile(
		path.join(cwd, 'copy/packaging/linux/unsafe.md'),
		'# Links\n\n' + rejected.map((url) => '[Link](' + url + ')').join(' ')
	);
	const unsafe = await inspect(...args);
	assert.equal(unsafe.errors.length, rejected.length);
	assert.deepEqual(unsafe.config.linkRepairs, plan.config.linkRepairs);
	await assert.rejects(run('check', ...args), /Found 8 documentation issue/);
	await fs.rename(path.join(cwd, 'repo'), path.join(cwd, 'gone'));
	await runCli(['check'], { cwd: exported });
});

test('Sphinx imports, checks and exports keep only referenced project documents without running conf.py', async (t) => {
	const home =
		'# Manual\n\n[Details](labels/details)\n\n```{note}\nRead {doc}`authors`\n```\n\n' +
		':::{list-table} Credits\n* - [](authors.md)\n  - [](author:details)\n:::\n\n' +
		'```{toctree}\n:hidden:\n\nauthors\n```';
	const authors = '```{include} ../AUTHORS.md\n```';
	const { cwd, inspect, run } = await importFixture(t, {
		'copy/index.md': home,
		'copy/authors.md': authors,
		'upstream/docs/index.md': home,
		'upstream/docs/authors.md': authors,
		'upstream/docs/conf.py': 'raise RuntimeError("do not evaluate")',
		'upstream/AUTHORS.md':
			'# Authors\n\n(labels/details)=\n(author:details)=\n\n## Details\n\nThe contributors',
		'upstream/README.md': 'unreferenced',
		'upstream/.git/config': '[remote "origin"]\nurl = https://github.com/acme/manual.git'
	});
	const detached = await inspect('copy');
	assert.ok(detached.contentIssues.some((i) => i.kind === 'unavailable-include'));
	const args = ['copy', '--repository', 'upstream'];
	const plan = await inspect(...args, '--write');
	assert.deepEqual(plan.frameworks, ['Sphinx']);
	assert.deepEqual(plan.config.repositoryIncludes, { dir: '../upstream', files: ['AUTHORS.md'] });
	assert.deepEqual([...plan.errors, ...plan.warnings, ...plan.contentIssues], []);
	await run('check');
	await run('eject', 'exported');
	const site = path.join(cwd, 'exported');
	assert.deepEqual(await fs.readdir(path.join(site, 'includes/repository')), ['AUTHORS.md']);
	assert.equal(await fs.readFile(path.join(site, 'static/content/authors.md'), 'utf8'), authors);
	assert.equal(await fs.readFile(path.join(site, 'static/content/index.md'), 'utf8'), home);
	await fs.rename(path.join(cwd, 'upstream'), path.join(cwd, 'gone'));
	await runCli(['check'], { cwd: site });
});

test('shared Markdown survives import and standalone export without the checkout', async (t) => {
	const dir = 'docs/framework/vue';
	const ref = 'docs/framework/react/start.md';
	const original = [
		'---',
		'title: Original',
		'---',
		'# React guide',
		'',
		'[Local](./local.md) [React only](./other.md?mode=all#usage) [Demo](./examples/basic)',
		'',
		"[//]: # 'Demo'",
		'',
		'Parent example',
		'',
		"[//]: # 'Demo'"
	].join('\n');
	const variant = [
		'---',
		'title: Vue guide',
		'ref: ' + ref,
		'replace: { React: Vue }',
		'---',
		"[//]: # 'Demo'",
		'',
		'[Custom](./local.md#custom)',
		'',
		"[//]: # 'Demo'"
	].join('\n');
	const local = '# Local\n\n## Custom';
	const { cwd, run, inspect } = await importFixture(t, {
		'copy/start.md': variant,
		'copy/local.md': local,
		['repo/' + dir + '/start.md']: variant,
		['repo/' + dir + '/local.md']: local,
		['repo/' + ref]: original,
		'repo/docs/framework/react/private.md': 'This sibling should never be copied',
		'repo/docs/framework/react/other.md': '# Other\n\n## Usage',
		'repo/examples/react/basic/run.js': 'private source',
		'repo/.git/config': '[remote "origin"]\nurl = https://github.com/acme/manual.git'
	});
	const args = ['copy', '--repository', 'repo', '--repository-path', dir];
	const expected = [
		'https://github.com/acme/manual/blob/HEAD/docs/framework/react/other.md?mode=all#usage',
		'https://github.com/acme/manual/tree/HEAD/examples/react/basic'
	];
	for (const plan of [await inspect(...args), await inspect('repo/' + dir)]) {
		assert.deepEqual(plan.errors, []);
		assert.deepEqual(plan.warnings, []);
		assert.deepEqual(plan.config.linkRepairs.map((item) => item.to).sort(), expected);
		assert.deepEqual(Object.keys(plan.config.sharedMarkdown), [ref]);
		assert.match(plan.config.sharedMarkdown[ref].markdown, /React guide/);
		assert.doesNotMatch(
			JSON.stringify(plan.config),
			/private source|should never be copied|title: Original/
		);
	}
	const missing = await inspect('copy');
	assert.equal(missing.config.sharedMarkdown, undefined);
	assert.ok(missing.contentIssues.some((i) => i.kind === 'shared-markdown' && i.target === ref));
	assert.match(missing.notes.join(' '), /--repository/);
	await run('export', ...args, '--out-dir', 'portable');
	await run('import', ...args, '--write');
	await fs.rename(path.join(cwd, 'repo'), path.join(cwd, 'gone'));
	await run('check');
	await runCli(['check'], { cwd: path.join(cwd, 'portable') });
	assert.equal(await fs.readFile(path.join(cwd, 'copy/start.md'), 'utf8'), variant);
	assert.equal(
		await fs.readFile(path.join(cwd, 'portable/static/content/start.md'), 'utf8'),
		variant
	);
});

test('shared Markdown validates inherited fragments and leaves local overrides for review', async (t) => {
	const parent = 'docs/framework/react';
	const dir = 'docs/framework/vue';
	const variant =
		'---\nref: ' +
		parent +
		'/source.md\n---\n' +
		"[//]: # 'Example'\n\n[Changed](./demo.md)\n\n[//]: # 'Example'";
	const { cwd, inspect } = await importFixture(t, {
		['repo/' + dir + '/index.md']: variant,
		['repo/' + dir + '/guide.md']: '# Guide',
		['repo/' + parent + '/source.md']:
			'# Base\n\n[Topic](./guide.md#topic)\n\n' +
			"[//]: # 'Example'\n\n[Old](./demo.md)\n\n[//]: # 'Example'",
		['repo/' + parent + '/guide.md']: '# Guide\n\n## Topic',
		['repo/' + parent + '/demo.md']: '# Example',
		'repo/.git/config': '[remote "origin"]\nurl = https://github.com/acme/manual.git'
	});
	const plan = await inspect('repo/' + dir);
	assert.deepEqual(plan.config.linkRepairs, [
		{
			source: 'index.md',
			kind: 'heading',
			from: './guide.md#topic',
			to: 'https://github.com/acme/manual/blob/HEAD/' + parent + '/guide.md#topic'
		}
	]);
	assert.deepEqual(plan.errors, ['index.md: link target not found: ./demo.md']);
	await fs.writeFile(path.join(cwd, 'repo', parent, 'guide.md'), '# Removed');
	const updated = await inspect('repo/' + dir);
	assert.equal(updated.config.linkRepairs, undefined);
	assert.equal(updated.errors.length, 2);
});

test('framework example repairs survive a detached import and export without copying source code', async (t) => {
	const dir = 'docs/framework/react';
	const start = '# Guide\n\n[Try](./examples/basic) [Again](./examples/basic)';
	const guide = '# Guide\n\n[Example](../examples/basic/?tab=readme#usage)';
	const { cwd, run, inspect } = await importFixture(t, {
		'copy/start.md': start,
		'copy/guides/setup.md': guide,
		['repo/' + dir + '/start.md']: start,
		['repo/' + dir + '/guides/setup.md']: guide,
		'repo/examples/react/basic/run.js': 'private',
		'repo/examples/vue/basic/other.js': 'other',
		'repo/.git/config': '[remote "origin"]\nurl = git@github.com:acme/manual.git'
	});
	const args = ['copy', '--repository', 'repo', '--repository-path', dir];
	const url = 'https://github.com/acme/manual/tree/HEAD/examples/react/basic';
	const expected = [
		{
			source: 'guides/setup.md',
			kind: 'link',
			from: '../examples/basic/?tab=readme#usage',
			to: url + '?tab=readme#usage'
		},
		{ source: 'start.md', kind: 'link', from: './examples/basic', to: url }
	];
	for (const plan of [await inspect('repo/' + dir), await inspect(...args)]) {
		assert.deepEqual(plan.errors, []);
		assert.equal(plan.repositoryRecovery.links, 3);
		assert.equal(plan.repositoryRecovery.examples, 0);
		assert.deepEqual(plan.config.linkRepairs, expected);
		assert.equal(plan.config.repositoryLinks, undefined);
		assert.equal(plan.config.includeRoots, undefined);
	}
	await assert.rejects(run('check', 'copy', '--no-config'), /link target not found/);
	assert.match((await run('check', ...args)).stdout, /2 source links/);
	await run('export', ...args, '--out-dir', 'portable');
	const exported = path.join(cwd, 'portable');
	const files = await fs.readdir(exported, { recursive: true });
	assert.ok(!files.some((file) => /(?:run|other)\.js$/.test(file)));
	await run('import', ...args, '--write');
	await fs.rename(path.join(cwd, 'repo'), path.join(cwd, 'moved'));
	await run('check');
	await runCli(['check'], { cwd: exported });
	assert.equal(await fs.readFile(path.join(cwd, 'copy/start.md'), 'utf8'), start);
});

test('a framework example needs a verified remote and cannot replace an omitted document', async (t) => {
	const page = '# Start\n\n[Try](./examples/basic)';
	const { cwd, inspect } = await importFixture(t, {
		'copy/start.md': page,
		'repo/docs/framework/react/start.md': page,
		'repo/.git/config': '',
		'repo/examples/react/basic/run.js': 'private'
	});
	const args = ['copy', '--repository', 'repo', '--repository-path', 'docs/framework/react'];
	async function unresolved() {
		const plan = await inspect(...args);
		assert.equal(plan.config.linkRepairs, undefined);
		assert.equal(plan.errors.length, 1);
	}
	await unresolved();
	await fs.writeFile(
		path.join(cwd, 'repo/.git/config'),
		'[remote "origin"]\nurl = git@github.com:acme/manual.git'
	);
	const local = path.join(cwd, 'repo/docs/framework/react/examples');
	await fs.mkdir(local);
	await fs.writeFile(path.join(local, 'basic.md'), '# Original');
	await unresolved();
	await fs.unlink(path.join(local, 'basic.md'));
	await fs.writeFile(path.join(cwd, 'repo/examples/react/.git'), 'gitdir: ../nested');
	await unresolved();
});

test('checkout recovery preserves local examples and skips unsafe and unused companions', async (t) => {
	const page =
		'# Start\n\n{* docs_src/demo.py *}\n\n![Logo](/logo.png) ![Hidden](/bad.png) ![SVG](/file.svg)';
	const { cwd, inspect } = await importFixture(t, {
		'copy/index.md': page,
		'copy/docs_src/demo.py': 'print("local")',
		'source/docs/index.md': page,
		'source/docs_src/demo.py': 'print("upstream")',
		'source/examples/other.js': 'unused',
		'source/public/logo.png': 'picture',
		'source/public/file.svg': '<script>unsafe</script>',
		'private/other.png': 'unrelated'
	});
	await fs.symlink(path.join(cwd, 'private/other.png'), path.join(cwd, 'source/public/bad.png'));
	const plan = await inspect('copy', '--repository', 'source');
	assert.equal(plan.config.includeRoots, undefined);
	assert.equal(plan.repositoryRecovery.examples, 0);
	assert.equal(plan.repositoryRecovery.images, 1);
	assert.equal(plan.errors.length, 2);
	assert.match(plan.errors.join(' '), /bad\.png.*file\.svg/);
});

test('guided import groups resolved destinations by severity and counts the final diagnostics', async (t) => {
	const { run, inspect } = await importFixture(t, {
		'docs/index.md': '# Start\n\n[One](gone.md) [Two](gone.md) [A](/api/start) [B](/api/end)',
		'docs/a/guide.md': '# A\n\n[Gone](../gone.md) [Other](gone.md) [Missing](#lost) [Again](#lost)',
		'docs/b/guide.md': '# B\n\n[Other](gone.md) ![](/icons/missing.png) [Gone](../a/guide.md#lost)',
		'docs/c.md': '# C\n\n{{#include missing.rs}}',
		'docs/templates.md':
			'# Templates\n\n[User](%7B%7Buser.url%7D%7D) ![User](%7B%7Buser.icon%7D%7D)',
		'docs/private.md': '---\ndraft: true\n---\n# Hidden\n\n[Hidden](../private-marker.md)'
	});
	const plan = await inspect('--guide');
	assert.deepEqual(plan.repairSuggestions, []);
	assert.doesNotMatch(JSON.stringify(plan), /private-marker/);
	const { issueGroups } = plan;
	assert.equal(issueGroups[0].target, 'gone.md');
	assert.equal(issueGroups[0].count, 3);
	assert.equal(issueGroups[0].files, 2);
	assert.equal(issueGroups[0].examples.length, 2);
	assert.equal(issueGroups[1].target, 'api/');
	assert.equal(issueGroups[1].count, 2);
	assert.equal(issueGroups.find(({ kind }) => kind === 'template').count, 2);
	const links = issueGroups.filter(({ kind }) => kind === 'link');
	assert.deepEqual(links.map(({ target }) => target).sort(), ['a/', 'api/', 'b/', 'gone.md']);
	assert.deepEqual(
		issueGroups
			.filter(({ kind }) => kind === 'heading')
			.map(({ severity, target, count }) => [severity, target, count]),
		[
			['error', 'a/guide.md', 1],
			['warning', 'a/guide.md', 1]
		]
	);
	for (const [kind, setting] of [
		['image', 'imageRoot'],
		['alt', 'fallbackImageAlts'],
		['include', 'includeRoots']
	])
		assert.ok(issueGroups.find((group) => group.kind === kind).action.includes(setting));
	for (const severity of ['error', 'warning']) {
		const groups = issueGroups.filter((group) => group.severity === severity);
		assert.equal(
			groups.reduce((sum, group) => sum + group.count, 0),
			plan[severity + 's'].length
		);
	}
	const { stdout } = await run('import', '--guide');
	assert.match(stdout, /3 errors across 2 files → gone.md/);
	assert.match(stdout, /mark-static preview.*unresolved links/);
	assert.match(stdout, /Use --json to see all .* issue groups/);
	assert.doesNotMatch(stdout, /Choose repair numbers|export default/);
});

test('guided import rechecks chosen local and hosted repairs without changing the source', async (t) => {
	const index = [
		'# Start',
		'[Installation](guide.md#instalation) [Installations](guide.html?view=all#instalation)',
		'[Old](guide.md#retry-delay)',
		'[Hosted](/remote/app) [Evidence](https://docs.example.org/remote/app)',
		'[More](/more/api) [Evidence](https://docs.example.org/more/api)'
	].join('\n\n');
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': index,
		'docs/guide.md':
			'# Retry\n\n## Delay\n\n## Installation {#setup}\n\n[Installation](#instalation)',
		'docs/draft.md': '---\ndraft: true\n---\n# Skipped\n\n[Secret](guide.md#instalation)'
	});
	const plan = await inspect();
	assert.deepEqual(plan.config.fragmentAliases, { 'guide.md#retry-delay': '#delay' });
	assert.equal(plan.config.externalLinks, undefined);
	assert.equal(plan.repairSuggestions.length, 3);
	const [heading] = plan.repairSuggestions;
	assert.equal(heading.setting, 'fragmentAliases');
	assert.equal(heading.from, 'guide.md#instalation');
	assert.equal(heading.to, '#setup');
	assert.equal(heading.occurrences, 3);
	assert.match(heading.evidence, /Installation/);
	const remote = plan.repairSuggestions.find(({ from }) => from === 'remote/app');
	const other = plan.repairSuggestions.find(({ from }) => from === 'more/api');
	const { stdout } = await run('import', '--guide');
	assert.match(stdout, new RegExp('--accept-repair ' + heading.id));
	assert.doesNotMatch(stdout, /Choose repair numbers/);
	const args = ['--accept-repair', heading.id, '--accept-repair', remote.id];
	const preview = await inspect(...args, '--dry-run');
	assert.deepEqual(preview.beforeRepairs, { errors: 4, warnings: 1 });
	assert.deepEqual(preview.repairSuggestions, [other]);
	assert.deepEqual(preview.appliedRepairs, [heading, remote]);
	assert.deepEqual(preview.config.externalLinks, { 'remote/app': remote.to });
	assert.deepEqual(preview.config.fragmentAliases, {
		...plan.config.fragmentAliases,
		[heading.from]: heading.to
	});
	assert.deepEqual(preview.errors, ['index.md: link target not found: /more/api']);
	assert.deepEqual(preview.warnings, []);
	assert.equal(preview.issueGroups.length, 1);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	const saved = await inspect(...args, '--accept-external-links', '--write');
	assert.equal(saved.appliedRepairs.length, 3);
	assert.deepEqual(saved.repairSuggestions, []);
	assert.deepEqual([...saved.errors, ...saved.warnings, ...saved.issueGroups], []);
	assert.match((await run('check')).stdout, /Checked 2/);
	assert.equal(await fs.readFile(path.join(cwd, 'docs/index.md'), 'utf8'), index);
	await assert.rejects(run('import', ...args, '--write'), /Refusing to overwrite/);
});

test('guided import refuses stale choices and withholds ambiguous or conflicting heading matches', async (t) => {
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': '# Start\n\n[Installation](#instalation)\n\n## Installation {#first}',
		'docs/tie.md':
			'# Tie\n\n[Installation](#instalation)\n\n## Installation A\n\n## Installation B',
		'docs/conflict.md':
			'# Conflict\n\n[Installation](#instalation) [Other](#instalation)\n\n## Installation',
		'docs/version.md': '# Versions\n\n[Release 12](#release-12)\n\n## Release 13',
		'docs/definitions.md':
			'# Options\n\n[cacheDir](#cachedir)\n\n`cacheDir`\n: Cache path.\n\n## Cache directory',
		'docs/list.md':
			'# Settings\n\n[Installation](#instalation)\n\n<dl><dt id="instalation">Options</dt></dl>\n\n## Installation',
		'docs/inline.md':
			'# Manual\n\n[Installation](#instalation)\n\n*Installation*{ #instalation }\n\n## Installation',
		'docs/bold.md':
			'# Manual\n\n[Installation](#instalation)\n\n**Installation**{ #instalation }\n\n## Installation'
	});
	const { repairSuggestions, issueGroups, unresolvedLinks, warnings } = await inspect();
	assert.equal(repairSuggestions.length, 1);
	assert.ok(!unresolvedLinks.some((link) => link.source === 'bold.md'));
	assert.ok(!warnings.some((warning) => warning.startsWith('bold.md:')));
	const anchors = issueGroups.filter(({ kind }) => kind === 'anchor');
	assert.deepEqual(anchors.map(({ target }) => target).sort(), [
		'definitions.md',
		'inline.md',
		'list.md'
	]);
	assert.match(anchors[0].action, /standalone/);
	const [{ id }] = repairSuggestions;
	await fs.writeFile(
		path.join(cwd, 'docs/index.md'),
		'# Start\n\n[Installation](#instalation)\n\n## Installation {#second}'
	);
	const [next] = (await inspect()).repairSuggestions;
	assert.notEqual(next.id, id);
	await assert.rejects(
		run('import', '--accept-repair', next.id, '--accept-repair', id, '--write'),
		/Unknown or stale repair ID/
	);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
});

test('import suggests a reviewed URL prefix only for distinct published pages with valid anchors', async (t) => {
	const source = [
		'# Start',
		'[Intro](/en/docs/intro/?v=2#setup) [Guides](/en/docs/guides/) [Home](/en/docs/)',
		'[Unknown](/en/docs/missing) [Old](/en/docs/intro#absent) ![Image](/en/docs/intro)',
		'[Intro](https://site.example.org/en/docs/intro) [Guides](https://site.example.org/en/docs/guides)'
	].join('\n\n');
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': source,
		'docs/intro.md': '# Introduction\n\n## Installation {#setup}',
		'docs/guides/index.md': '# Guides\n\n[Intro](/en/docs/intro/?v=2#setup)'
	});
	const base = await inspect();
	assert.equal(base.repairSuggestions.length, 1);
	const [choice] = base.repairSuggestions;
	assert.equal(choice.setting, 'urlPrefixes');
	assert.equal(choice.from, '/en/docs/');
	assert.equal(choice.to, '/');
	assert.equal(choice.occurrences, 4);
	assert.equal(choice.matches.length, 3);
	const intro = choice.matches.find(({ target }) => target === 'intro.md');
	assert.equal(intro.fragment, 'setup');
	assert.equal(intro.occurrences, 2);
	assert.equal(base.config.urlPrefixes, undefined);
	assert.deepEqual(base.externalLinkSuggestions, []);
	assert.deepEqual((await inspect('--accept-external-links')).config, base.config);
	const args = ['--accept-repair', choice.id];
	const plan = await inspect(...args);
	assert.deepEqual(plan.config.urlPrefixes, { '/en/docs/': '/' });
	assert.equal(plan.config.linkRepairs, undefined);
	assert.equal(plan.beforeRepairs.errors - plan.errors.length, 4);
	assert.deepEqual(plan.repairSuggestions, []);
	assert.deepEqual(plan.linkRepairGroups, []);
	assert.deepEqual(plan.unresolvedLinks.map(({ kind }) => kind).sort(), [
		'heading',
		'image',
		'link'
	]);
	const old = plan.unresolvedLinks.find(({ kind }) => kind === 'heading');
	assert.equal(old.target, 'intro.md');
	const fixed = await inspect(...args, '--repair-link', old.id + '=#setup');
	assert.equal(fixed.errors.length, 2);
	await fs.writeFile(path.join(cwd, 'docs/index.md'), source + '\n\n[Extra](/en/docs/intro)');
	await assert.rejects(run('import', ...args, '--write'), /stale repair ID/);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
});

test('prefix substitution uses the referring tree and replays only the matching edition', async (t) => {
	const { planReview } = await import('../scripts/import.mjs');
	const home = [
		'# Manual',
		'[Intro](/docs/concepts/intro/?v=2#setup) [More](/docs/concepts/more.html)',
		'[Home](/docs/) [Missing](/docs/concepts/intro#gone) ![Image](/docs/concepts/more)',
		'[Other](https://site.example.org/docs/concepts/more.html)'
	].join('\n\n');
	const { cwd, inspect, run } = await importFixture(t, {
		'docs/latest/index.md': home,
		'docs/latest/concepts/intro.md': '# Intro\n\n## Installation {#setup}',
		'docs/latest/concepts/more.md': '# More\n\n[Repeat](/docs/concepts/intro/?v=2#setup)',
		'docs/v1/index.md': '# Previous\n\n[Old](/docs/concepts/obsolete)',
		'docs/v1/concepts/intro.md': '# Intro\n\n## Setup',
		'docs/v1/concepts/more.md': '# More',
		'docs/v1/concepts/obsolete.md': '# Obsolete'
	});
	const plan = await inspect();
	assert.equal(plan.repairSuggestions.length, 1);
	const [choice] = plan.repairSuggestions;
	assert.equal(choice.setting, 'urlPrefixes');
	assert.equal(choice.from, '/docs/');
	assert.equal(choice.to, '/latest/');
	assert.equal(choice.occurrences, 4);
	assert.equal(choice.matches.length, 3);
	assert.ok(choice.matches.every(({ target }) => target.startsWith('latest/')));
	assert.deepEqual(plan.externalLinkSuggestions, []);
	assert.equal(plan.config.urlPrefixes, undefined);
	const { options } = await planReview({ root: cwd, content: path.join(cwd, 'docs') });
	assert.equal(options.length, 1);
	const [option] = options;
	assert.equal(option.to, choice.to);
	assert.equal(option.links.length, choice.occurrences);
	assert.ok(option.links.every(([source]) => source.startsWith('latest/')));
	await fs.writeFile(
		path.join(cwd, 'selection.json'),
		JSON.stringify({ version: 2, repairs: [], recovery: [option.id] })
	);
	const args = ['--review-file', 'selection.json'];
	const selected = await inspect(...args, '--dry-run');
	assert.deepEqual(selected.config.urlPrefixes, { '/docs/': '/latest/' });
	assert.equal(selected.beforeRepairs.errors - selected.errors.length, 4);
	assert.deepEqual(selected.unresolvedLinks.map(({ kind }) => kind).sort(), [
		'heading',
		'image',
		'link'
	]);
	assert.equal(
		selected.unresolvedLinks.find((link) => link.kind === 'heading').target,
		'latest/concepts/intro.md'
	);
	assert.ok(selected.errors.some((error) => error.includes('obsolete')));
	assert.deepEqual((await inspect('--accept-repair', choice.id)).config, selected.config);
	await fs.appendFile(path.join(cwd, 'docs/v1/index.md'), '\n\n[Intro](/docs/concepts/intro)');
	assert.deepEqual(
		(await inspect()).repairSuggestions.filter((item) => item.setting === 'urlPrefixes'),
		[]
	);
	await assert.rejects(run('import', ...args, '--write'), /stale recovery/);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	assert.equal(await fs.readFile(path.join(cwd, 'docs/latest/index.md'), 'utf8'), home);
});

test('prefix proposals never turn a command reference into a self-link or repeat a nearby article', async (t) => {
	const home = '# Manual\n\n[A](/commands/a.md) [B](/commands/b.md) [C](/commands/c.md)';
	const { cwd, inspect, run } = await importFixture(t, {
		'docs/index.md': home,
		'docs/a.md': '# A\n\n## Details',
		'docs/b.md': '# B',
		'docs/c.md': '# C'
	});
	const { planReview } = await import('../scripts/import.mjs');
	const review = () => planReview({ root: cwd, content: path.join(cwd, 'docs') });
	const prefix = (plan) => plan.repairSuggestions.find((item) => item.setting === 'urlPrefixes');
	const original = prefix(await inspect());
	assert.equal(original.from, '/commands/');
	const option = (await review()).options.find((item) => item.setting === 'urlPrefixes');
	await fs.writeFile(
		path.join(cwd, 'selection.json'),
		JSON.stringify({ version: 2, repairs: [], recovery: [option.id] })
	);
	const write = (file, source) => fs.writeFile(path.join(cwd, 'docs', file), source);
	await write('a.md', '# A\n\n[Command](/commands/a.md)\n\n## Details');
	const self = await inspect();
	assert.equal(prefix(self), undefined);
	assert.match(self.unresolvedLinks.find((link) => link.source === 'a.md').action, /this article/);
	const repeated = self.unresolvedLinks.find(
		(link) => link.source === 'index.md' && link.url === '/commands/a.md'
	);
	assert.equal(repeated.suggestion, undefined);
	assert.match(repeated.action, /Another article.*a\.md/);
	await write('a.md', '# A\n\n[Section](/commands/a.md#details)\n\n## Details');
	assert.ok(prefix(await inspect()));
	await write('index.md', home + ' and [tutorial](a.md)');
	const conflict = await inspect();
	assert.equal(prefix(conflict), undefined);
	const duplicate = conflict.unresolvedLinks.find(
		(link) => link.source === 'index.md' && link.url === '/commands/a.md'
	);
	assert.equal(duplicate.suggestion, undefined);
	assert.match(duplicate.action, /nearby link already goes to a\.md/);
	assert.equal(
		(await review()).options.some((item) => item.setting === 'urlPrefixes'),
		false
	);
	await assert.rejects(run('import', '--accept-repair', original.id), /stale repair/);
	await assert.rejects(run('import', '--review-file', 'selection.json'), /stale recovery/);
	await write('index.md', home + '\n\n[Tutorial](a.md)');
	assert.ok(prefix(await inspect()));
	await write('index.md', home + ' [Section](a.md#details) [Query](a.md?lang=en)');
	assert.ok(prefix(await inspect()));
});

test('a prefix cannot switch editions to recover a missing heading or a shared path', async (t) => {
	const { inspect } = await importFixture(t, {
		'docs/current/index.md': [
			'# Current',
			'[A](/manual/a#removed) [B](/manual/b#removed)',
			'[Shared](/docs/shared) [New](/docs/new)'
		].join('\n\n'),
		'docs/current/a.md': '# A',
		'docs/current/b.md': '# B',
		'docs/current/shared.md': '# Shared',
		'docs/current/new.md': '# New',
		'docs/v1/index.md': '# Previous\n\n[Shared](/docs/shared)',
		'docs/v1/a.md': '# A\n\n## Removed',
		'docs/v1/b.md': '# B\n\n## Removed',
		'docs/v1/shared.md': '# Shared'
	});
	assert.deepEqual((await inspect()).repairSuggestions, []);
});

test('prefix substitution checks whole paths, source files, slugs and directory indexes', async (t) => {
	const { inspect, run } = await importFixture(t, {
		'docs/index.md': [
			'# Manual',
			'[Start](/old/reference/start) [API](/old/reference/guides/index.html)',
			'[SDK](/old/reference/Client%20SDK.md) [API](/old/reference/Client%20SDK.md#api)',
			'[Gone](/old/reference/removed)'
		].join('\n\n'),
		'docs/new/api/intro.md': '---\nslug: start\n---\n# Introduction',
		'docs/new/api/guides/README.md': '# Guides',
		'docs/new/api/Client SDK.md': '# Client SDK\n\n## API',
		'docs/elsewhere/removed.md': '# Removed'
	});
	const { repairSuggestions, headingRepairs } = await inspect();
	assert.equal(headingRepairs.length, 1);
	assert.equal(repairSuggestions.length, 1);
	const [choice] = repairSuggestions;
	assert.equal(choice.occurrences, 3);
	const { stdout } = await run('import', '--guide', '--dry-run');
	assert.match(stdout, /\/old\/reference\/ → \/new\/api\//);
	assert.match(stdout, /Client%20SDK.md → new\/api\/Client SDK.md/);
	const saved = await inspect('--accept-repair', choice.id, '--write');
	assert.deepEqual(saved.config.urlPrefixes, { '/old/reference/': '/new/api/' });
	assert.equal(saved.errors.length, 1);
	assert.match(saved.errors[0], /removed/);
});

test('prefix substitution withholds competing folders, weak evidence and protected paths', async (t) => {
	const { inspect } = await importFixture(t, {
		'docs/index.md': [
			'# Manual',
			'[A](/both/a) [B](/both/b) [Again](/both/a)',
			'[C](/old/c) [Alias](/old/c.md) [D](/old/d#gone) [Start](/old/)',
			'[Draft](/old/hidden) [Skipped](/old/skip.mdx) [Private](/old/private)',
			'[Traversal](/old/../old/d) [Encoded](/old%2fd) [Relative](old/d) ![Image](/old/d)'
		].join('\n\n'),
		'docs/one/a.md': '# A',
		'docs/one/b.md': '# B',
		'docs/two/a.md': '# A',
		'docs/two/b.md': '# B',
		'docs/new/index.md': '# Home',
		'docs/new/c.md': '# C',
		'docs/new/d.md': '# D',
		'docs/new/skip.mdx': '# Skip',
		'docs/new/hidden.md': '---\ndraft: true\n---\n# Hidden',
		'docs/new/private.md': '# Public',
		'docs/old/private.md': '---\ndraft: true\n---\n# Private'
	});
	assert.deepEqual((await inspect()).repairSuggestions, []);
});

test('prefix detection withholds ambiguous, relative, private and single-page matches', async (t) => {
	const { inspect } = await importFixture(t, {
		'docs/index.md': [
			'# Start',
			'[A](/old/nested/a) [B](/old/nested/b)',
			'[A](/single/a) [Again](/single/a#one) [Home](/single/) [Bad](/single/b#wrong)',
			'[A](relative/a) [B](relative/b) ![Logo](/single/b)',
			'[Draft](/single/private) [Skip](/single/skip.mdx) [File](/single/paired)',
			'[Escaped](/single%2Fb) [Traversal](/single/c/../b)',
			'```md\n[B](/single/b)\n```'
		].join('\n\n'),
		'docs/a.md': '# A\n\n## One',
		'docs/b.md': '# B',
		'docs/nested/a.md': '# Another A',
		'docs/nested/b.md': '# Another B',
		'docs/paired.md': '# File',
		'docs/paired/index.md': '# Directory',
		'docs/skip.mdx': '# Skipped',
		'docs/private.md': '---\ndraft: true\n---\n# Hidden\n\n[B](/single/b)'
	});
	assert.deepEqual((await inspect()).repairSuggestions, []);
});

test('import, check and production reject the same malformed article URLs', async (t) => {
	const { run, inspect } = await importFixture(t, {
		'docs/index.md':
			'# Start\n\n[Invalid](https://bad.example:port/) ![Logo](https://bad%5C%60/logo.png)'
	});
	const plan = await inspect();
	assert.deepEqual(plan.errors, [
		'index.md: Invalid link URL: https://bad.example:port/',
		'index.md: Invalid image URL: https://bad%5C%60/logo.png'
	]);
	assert.equal(plan.issueGroups.length, 2);
	assert.ok(plan.issueGroups.every((group) => group.kind === 'url' && group.action));
	assert.deepEqual(plan.repairSuggestions, []);
	for (const command of ['check', 'build']) {
		await assert.rejects(run(command), ({ stderr }) => {
			for (const error of plan.errors) assert.ok(stderr.includes(error), stderr);
			assert.doesNotMatch(stderr, /prerender_invalid_url/);
			return true;
		});
	}
});

test('a descriptive reference to the same section can rescue a generic cross-page link', async (t) => {
	const { cwd, inspect } = await importFixture(t, {
		'docs/index.md': '# Start\n\nRead [here](operations.html#triage-meetings).',
		'docs/operations.md':
			'# Operations\n\n[Triage meetings](#triage-meetings)\n\n### Weekly triage meeting'
	});
	const plan = await inspect();
	const link = plan.unresolvedLinks.find((item) => item.source === 'index.md');
	assert.equal(link.suggestion.to, '/content/operations#weekly-triage-meeting');
	assert.match(link.suggestion.evidence, /Another link/);
	const file = path.join(cwd, 'review.json');
	await fs.writeFile(file, JSON.stringify({ version: 1, repairs: [link.suggestion.id] }));
	assert.deepEqual((await inspect('--review-file', file)).errors, []);
	await fs.writeFile(
		path.join(cwd, 'docs/other.md'),
		'# Other\n\n[Release notes](operations.md#triage-meetings)'
	);
	const changed = await inspect();
	assert.equal(
		changed.unresolvedLinks.find((item) => item.source === 'index.md').suggestion.pageOnly,
		true
	);
	await assert.rejects(inspect('--review-file', file), /stale or duplicate/);
});

test('trusted website recovery normalizes the mount and accepts only literal relative paths', async () => {
	const { websiteBase, websitePath, websiteTarget } = await import('../src/lib/review-website.js');
	const base = websiteBase('https://DOCS.example.org/Guide/v1');
	assert.equal(base, 'https://docs.example.org/Guide/v1/');
	assert.equal(
		websiteTarget(base, 'api/@scope/lib/#client.run'),
		base + 'api/@scope/lib/#client.run'
	);
	for (const url of [
		null,
		'',
		'file:///etc',
		'http://example.org',
		'https://user:pass@example.org',
		'https://127.0.0.1',
		'https://[::1]',
		'https://host.local',
		'https://localhost',
		'https://example.org:443',
		base + '?key=x',
		base + '#hash',
		base + '.hidden',
		base + '../escape',
		base + '%2e%2e',
		base + '//other',
		base + 'a\\b',
		base + '\n'
	]) {
		assert.equal(websiteBase(url), undefined, String(url));
	}
	for (const value of [
		null,
		'',
		'#only',
		'/absolute',
		'//other.org',
		'https://other.org',
		'a:foo',
		'javascript:alert(1)',
		'admin?key=secret',
		'%2e%2e/escape',
		'a/%2f/secret',
		'../out',
		'a/../b',
		'a//b',
		'a/.git/config',
		'node_modules/foo',
		'a\\b',
		'x#one#two',
		'x#abc?secret',
		'x#',
		'a\n',
		'x\u202edoc',
		'{{secret}}',
		'a'.repeat(2049)
	]) {
		assert.equal(websitePath(value), false, String(value));
	}
});

test('website candidates respect source directories, hidden content and the original fragment', async (t) => {
	const { run, inspect } = await importFixture(t, {
		'docs/index.md':
			'# Manual\n\n[Draft](draft.md) [Query](/private?token=abc) ![Image](/file.png) [Heading](#missing) [Asset](out.zip) [Hidden](.secret/index.md) [Unsafe](../notes.txt) [Public](/api/@scope/name.html#method) [Template]({{secret}}) [Escaped](%2e%2e/escape.html)',
		'docs/draft.md': '---\ndraft: true\n---\n# Hidden\n\n[Secret](/private)',
		'docs/guides/start.md':
			'# Start\n\n[Client](../api/client/index.md#Client.get) [Usage](local.md) [Legacy](../../class/Old.html#use)'
	});
	const base = 'https://docs.example.org/site/';
	assert.ok((await inspect()).unresolvedLinks.every((link) => !link.website));
	const plan = await inspect('--website', base);
	const urls = Object.fromEntries(
		plan.unresolvedLinks.filter((l) => l.website).map((l) => [l.url, l.website.to])
	);
	assert.deepEqual(urls, {
		'/file.png': base + 'file.png',
		'out.zip': base + 'out.zip',
		'/api/@scope/name.html#method': base + 'api/@scope/name.html#method',
		'../api/client/index.md#Client.get': base + 'api/client/#Client.get',
		'local.md': base + 'guides/local',
		'../../class/Old.html#use': undefined
	});
	assert.equal(plan.config.linkRepairs, undefined);
	await assert.rejects(run('build', '--website', base), /build --review/);
	await assert.rejects(
		run('build', '--review', '--no-config', '--website', base),
		/automatic detection/
	);
	await assert.rejects(
		run('build', '--review', '--include-drafts', '--website', base),
		/published content/
	);
	await assert.rejects(
		run('build', '--review', '--website', 'http://docs.example.org/'),
		/public HTTPS/
	);
	await assert.rejects(inspect('--verify-website', '--website', base), /review file/);
});

test('website assets keep the published path, resource kind and source-specific scope', async (t) => {
	const { planReview } = await import('../scripts/import.mjs');
	const { reviewedWebsiteLinks } = await import('../scripts/review-recovery.mjs');
	const home = [
		'# Manual',
		'![Logo](/docs/Logo.svg) [Logo](/docs/Logo.svg) ![Other](/docs/Logo.svg)',
		'![Private](.hidden/file.png) ![Token](/p.jpg?key=abc) ![Fragment](/p.svg#icon)',
		'![Template]({{user.png}}) ![Outside](../banner.gif) ![Encoded](a%2fb.png)',
		'![Wrong](/manual.pdf) ![Unknown](image) ![Local](here.png) [Script](/client.js)',
		'[Archive](/project.zip?token=abc) [Config](/.env.json) [Hidden](x/../private.png)'
	].join('\n\n');
	const { cwd, inspect } = await importFixture(t, {
		'docs/index.md': home,
		'docs/here.png': 'local',
		'docs/draft.md': '---\ndraft: true\n---\n# Draft\n\n![Secret](/private.png)',
		'docs/guide/start.md': '# Guide\n\n![Demo](../images/demo.gif) [Book](files/guide.pdf)'
	});
	const base = 'https://docs.example.org/manual/';
	const report = await planReview({ root: cwd, content: path.join(cwd, 'docs') });
	const plan = await inspect('--website', base);
	const links = plan.unresolvedLinks.filter((l) => l.website);
	assert.deepEqual(
		links.map((l) => [l.kind, l.website.asset, l.website.to, l.occurrences]).sort(),
		[
			['image', 'image', base + 'docs/Logo.svg', 2],
			['link', 'image', base + 'docs/Logo.svg', 1],
			['image', 'image', base + 'images/demo.gif', 1],
			['link', 'pdf', base + 'guide/files/guide.pdf', 1]
		].sort()
	);
	assert.deepEqual(
		report.websites.map((l) => l.website.id),
		links.map((l) => l.website.id)
	);
	assert.equal(new Set(links.map((l) => l.website.id)).size, 4);
	const logo = links.find((l) => l.kind === 'image' && l.occurrences === 2);
	const book = links.find((l) => l.website.asset === 'pdf');
	const selection = (link, path) => ({ base, links: [{ id: link.website.id, path }] });
	for (const path of ['missing', 'new.js', 'book.pdf', 'img.svg#icon', 'page#other.png'])
		assert.throws(
			() => reviewedWebsiteLinks(links, selection(logo, path), base),
			/Invalid website/
		);
	assert.throws(
		() => reviewedWebsiteLinks(links, selection(book, 'x.png'), base),
		/Invalid website/
	);
	const website = selection(logo, 'public/new.webp');
	await fs.writeFile(
		path.join(cwd, 'selection.json'),
		JSON.stringify({ version: 3, repairs: [], recovery: [], website })
	);
	const args = ['--website', base, '--review-file', 'selection.json'];
	const selected = await inspect(...args);
	assert.deepEqual(selected.config.linkRepairs, [
		{ source: 'index.md', kind: 'image', from: '/docs/Logo.svg', to: base + 'public/new.webp' }
	]);
	assert.ok(selected.unresolvedLinks.some((l) => l.kind === 'link' && l.url === logo.url));
	await fs.writeFile(path.join(cwd, 'docs/index.md'), home.replace('![Other](/docs/Logo.svg)', ''));
	await assert.rejects(inspect(...args, '--write'), /stale/);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
});

test('website repair downloads reject mismatched trust, injected URLs, stale references and conflicts before writing', async (t) => {
	const { readReview } = await import('../scripts/review-recovery.mjs');
	const home = '# Manual\n\n[Install](old/install.md) [Start](/archive/a) [Other](/archive/b)';
	const { cwd, inspect } = await importFixture(t, {
		'docs/index.md': home,
		'docs/install.md': '# Install',
		'docs/a.md': '# A',
		'docs/b.md': '# B'
	});
	const base = 'https://docs.example.org/guide/';
	const file = path.join(cwd, 'choice.json');
	const args = ['--review-file', file, '--write'];
	const trust = ['--website', base];
	const plan = await inspect(...trust);
	const local = plan.unresolvedLinks.find((l) => l.url === 'old/install.md');
	const { id } = local.website;
	const save = (links, options = {}) =>
		fs.writeFile(
			file,
			JSON.stringify({
				version: 3,
				repairs: [],
				recovery: [],
				website: { base, links },
				...options
			})
		);
	for (const entry of [
		{ id, to: 'https://other.example.org/' },
		{ id, path: '../private' },
		{ id, path: 'https://other.example.org' },
		{ id, path: '//other.example.org' },
		{ id, path: 'x%2fy' },
		{ id, path: 'x?query' },
		{ id, path: 3 },
		null
	]) {
		await save([entry]);
		await assert.rejects(readReview(file), /Invalid review/);
	}
	for (const extra of [
		{ settings: {} },
		{ website: { base, links: [] } },
		{ website: { base, links: [{ id }], extra: 1 } },
		{ website: { base: 'http://evil.example.org/', links: [{ id }] } },
		{ version: 2 }
	]) {
		await save([{ id }], extra);
		await assert.rejects(readReview(file), /Invalid review/);
	}
	await save([{ id }]);
	await assert.rejects(inspect(...args), /same trusted HTTPS base/);
	await assert.rejects(inspect(...args, '--website', base + 'other/'), /same trusted HTTPS base/);
	await assert.rejects(
		inspect(...args, '--website', 'https://other.example.org/guide/'),
		/same trusted HTTPS base/
	);
	await save([{ id }, { id, path: 'elsewhere' }]);
	await assert.rejects(inspect(...args, ...trust), /duplicate website/);
	await save([{ id }], { repairs: [local.suggestion.id] });
	await assert.rejects(inspect(...args, ...trust), /duplicate link/);
	const { planReview } = await import('../scripts/import.mjs');
	const report = await planReview({ root: cwd, content: path.join(cwd, 'docs') });
	const prefix = report.options.find((o) => o.setting === 'urlPrefixes');
	const mapped = plan.unresolvedLinks.find((l) => l.url === '/archive/a');
	await save([{ id: mapped.website.id }], { recovery: [prefix.id] });
	await assert.rejects(inspect(...args, ...trust), /stale/);
	await save([{ id }]);
	for (const content of [home.replace('Install', 'Guide'), home + ' [Another](old/install.md)']) {
		await fs.writeFile(path.join(cwd, 'docs/index.md'), content);
		await assert.rejects(inspect(...args, ...trust), /stale/);
	}
	await fs.writeFile(path.join(cwd, 'docs/index.md'), home);
	await fs.mkdir(path.join(cwd, 'docs/old'));
	await fs.writeFile(path.join(cwd, 'docs/old/install.md'), '# Recovered');
	await assert.rejects(inspect(...args, ...trust), /stale/);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
});

test('website verification checks selected pages, exact anchors and assets before writing a mixed review', async (t) => {
	const { planReview } = await import('../scripts/import.mjs');
	const { cwd, inspect } = await importFixture(t, {
		'docs/index.md':
			'# Manual\n\n[Install](old/install.md) [Start](/archive/a) [Other](/archive/b) [API](/api#open) [Read](/api#read) [Missing](/bad) [Other](/ignore) ![Demo](/demo.gif) [Download](/demo.gif)',
		'docs/install.md': '# Install',
		'docs/a.md': '# A',
		'docs/b.md': '# B',
		'mock.mjs': `
			import { appendFileSync } from 'node:fs';
			globalThis.fetch = async (url,options)=>{
				appendFileSync('requests',[url,options.redirect,options.credentials].join(' ')+'\\n');
				if (url.pathname.endsWith('/demo.gif')) return new Response('GIF89a...', {headers:{'content-type':'image/gif'}});
				return new Response('<title>API</title><a name="read"></a><h2 id="open"></h2><script id="bad"></script>',{headers:{'content-type':'text/html'}});
			};
		`
	});
	const base = 'https://docs.example.org/v1/';
	const file = path.join(cwd, 'choice.json');
	const args = ['--website', base.slice(0, -1), '--review-file', file];
	const report = await planReview({ root: cwd, content: path.join(cwd, 'docs') });
	const initial = await inspect('--website', base);
	const local = initial.unresolvedLinks.find((l) => l.url === 'old/install.md');
	const links = report.websites
		.filter((l) => l.url.startsWith('/api') || l.url === '/demo.gif')
		.map((l) => ({ id: l.website.id }));
	const edited = { id: report.websites.find((l) => l.url === '/bad').website.id, path: 'api#bad' };
	links.push(edited);
	const save = () =>
		fs.writeFile(
			file,
			JSON.stringify({
				version: 3,
				repairs: [local.suggestion.id],
				recovery: [report.options.find((o) => o.setting === 'urlPrefixes').id],
				website: { base, links }
			})
		);
	await save();
	const run = async (...extra) =>
		JSON.parse(
			(
				await execFileAsync(
					process.execPath,
					['--import', './mock.mjs', createSiteScript, 'import', '--json', ...args, ...extra],
					{ cwd }
				)
			).stdout
		);
	const requests = path.join(cwd, 'requests');
	const offline = await run('--dry-run');
	assert.equal(offline.errors.length, 1);
	assert.equal(offline.websiteVerification.status, 'unverified');
	assert.equal(offline.websiteVerification.destinations, 2);
	assert.match(offline.errors[0], /ignore/);
	assert.equal(
		offline.appliedRepairs.filter((r) => r.verified === false && r.setting === 'linkRepairs')
			.length,
		5
	);
	assert.equal(await exists(requests), false);
	const imageId = report.websites.find((w) => w.kind === 'image').website.id;
	const image = links.find((l) => l.id === imageId);
	image.path = 'wrong.gif';
	await save();
	await assert.rejects(run('--verify-website', '--write'), /wrong.gif/);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	delete image.path;
	await save();
	await assert.rejects(run('--verify-website', '--write'), /api#bad/);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	edited.path = 'api#read';
	await save();
	const saved = await run('--verify-website', '--write');
	assert.equal(
		saved.appliedRepairs.filter((r) => r.verified && r.setting === 'linkRepairs').length,
		5
	);
	assert.equal(saved.config.linkRepairs.find((r) => r.kind === 'image').to, base + 'demo.gif');
	assert.equal(saved.config.linkRepairs.find((r) => r.from === '/bad').to, base + 'api#read');
	assert.equal(
		saved.config.linkRepairs.find((r) => r.from === 'old/install.md').to,
		'/content/install'
	);
	assert.deepEqual(saved.config.urlPrefixes, { '/archive/': '/' });
	assert.deepEqual(
		(await fs.readFile(requests, 'utf8')).trim().split('\n').sort(),
		['api', 'api', 'api', 'demo.gif', 'demo.gif', 'demo.gif', 'wrong.gif'].map(
			(file) => base + file + ' manual omit'
		)
	);
});

test('website assets require the expected MIME type and file signature without reading the whole download', async (t) => {
	const { verifyWebsite } = await import('../scripts/verify-api.mjs');
	const base = 'https://docs.example.org/';
	const samples = {
		'logo.svg': [
			'image/svg+xml; charset=utf-8',
			'<?xml version="1.0"?>\n<!-- Logo --><svg viewBox="0 0 1 1"/>'
		],
		'demo.gif': ['image/gif', 'GIF89a'],
		'screen.PNG': ['image/png', '\x89PNG\r\n\x1a\n'],
		'photo.jpeg': ['image/jpeg', '\xff\xd8\xff'],
		'cover.webp': ['image/webp', 'RIFF1234WEBP'],
		'small.avif': ['image/avif', '1234ftypavif'],
		'guide.pdf': ['application/pdf', '%PDF-1.6'],
		'example.zip': ['application/zip', 'PK\x03\x04'],
		'data.csv': ['text/csv', 'day,count\n'],
		'data.json': ['application/json', '{"hello":1}'],
		'video.mp4': ['video/mp4', '1234ftyp'],
		'movie.webm': ['video/webm', '\x1a\x45\xdf\xa3'],
		'sound.mp3': ['audio/mpeg', 'ID3'],
		'voice.wav': ['audio/wav', 'RIFF1234WAVE'],
		'recording.ogg': ['audio/ogg', 'OggS']
	};
	const invalid = {
		'empty.png': ['image/png', ''],
		'wrong.jpg': ['image/png', '\x89PNG\r\n\x1a\n'],
		'fallback.svg': ['text/html', '<svg/>'],
		'fake.svg': ['image/svg+xml', '<html><svg/></html>'],
		'fake.gif': ['image/gif', '<html>Missing</html>'],
		'fake.pdf': ['application/pdf', 'missing'],
		'fake.zip': ['application/octet-stream', 'PK\x03\x04']
	};
	let cancelled = false;
	t.mock.method(globalThis, 'fetch', async (url) => {
		const name = url.href.slice(base.length);
		if (name === 'redirect.gif') return globalThis.Response.redirect(base + 'redirect.gif.html');
		if (name === 'large.gif') {
			const body = new globalThis.ReadableStream({
				start(controller) {
					controller.enqueue(Buffer.from('GIF'));
					controller.enqueue(Buffer.from('89a' + 'x'.repeat(5000)));
				},
				cancel() {
					cancelled = true;
				}
			});
			return new globalThis.Response(body, { headers: { 'content-type': 'image/gif' } });
		}
		const [type, content] = samples[name] ?? invalid[name] ?? ['text/html', 'Page'];
		return new globalThis.Response(Buffer.from(content, 'latin1'), {
			headers: { 'content-type': type }
		});
	});
	const check = (names) =>
		verifyWebsite(
			names.map((path) => ({ to: base + path })),
			base
		);
	await check([...Object.keys(samples), 'large.gif']);
	assert.ok(cancelled);
	const blocked = [...Object.keys(invalid), 'redirect.gif', 'demo.gif#frag'];
	await assert.rejects(check(blocked), (e) => blocked.every((p) => e.message.includes(base + p)));
});

test('website verification batches distinct paths, shares fragments and reports every failed selection in review order', async (t) => {
	const { verifyWebsite } = await import('../scripts/verify-api.mjs');
	const base = 'https://docs.example.org/guide/';
	const pages = Array.from({ length: 65 }, (_, i) => ({ to: base + 'page' + i }));
	const selected = [
		...pages,
		{ to: base + 'page0#here' },
		{ to: base + 'page1#gone' },
		pages[0],
		pages[64]
	];
	const calls = [];
	const progress = [];
	let active = 0,
		peak = 0;
	t.mock.method(globalThis, 'fetch', async (url) => {
		calls.push(url.href);
		peak = Math.max(peak, ++active);
		await new Promise((resolve) => globalThis.setTimeout(resolve, 1));
		active--;
		if (url.href === pages[64].to) return new globalThis.Response(null, { status: 404 });
		if (url.href === pages[33].to) throw new Error('network unavailable');
		return new globalThis.Response('<h2 id="here">Text</h2>', {
			headers: { 'content-type': 'text/html' }
		});
	});
	await assert.rejects(verifyWebsite([...selected, { to: base + '../escape' }], base), /trusted/);
	assert.equal(calls.length, 0);
	await assert.rejects(
		verifyWebsite(selected, base, (index, total, size) => {
			progress.push([index, total, size, active, calls.length]);
		}),
		(error) => {
			assert.deepEqual(error.websiteVerification, {
				destinations: 65,
				batches: 3,
				selections: 69,
				verified: 65,
				status: 'failed',
				failures: [
					{ url: pages[33].to, reason: 'Request failed' },
					{ url: pages[64].to, reason: 'HTTP 404' },
					{ url: base + 'page1#gone', reason: 'Missing exact anchor' }
				]
			});
			assert.match(error.message, /correct the failed paths/);
			return true;
		}
	);
	assert.equal(peak, 3);
	assert.deepEqual(progress, [
		[1, 3, 32, 0, 0],
		[2, 3, 32, 0, 32],
		[3, 3, 1, 0, 64]
	]);
	assert.deepEqual(
		calls,
		pages.map(({ to }) => to)
	);
});

test('website imports verify a whole review before writing and keep progress out of JSON', async (t) => {
	const { cwd, inspect } = await importFixture(t, {
		'docs/index.md':
			'# Manual\n\n' +
			Array.from({ length: 34 }, (_, i) => '![Map](/map-' + i + '.svg)').join('\n\n'),
		'mock.mjs': `
			import { existsSync } from 'node:fs';
			globalThis.fetch = async (url) => {
				if (url.pathname.endsWith('/map-33.svg') && !existsSync('fixed'))
					return new Response('Not found', {status:404});
				return new Response('<svg/>', {headers:{'content-type':'image/svg+xml'}});
			};
		`
	});
	const base = 'https://docs.example.org/';
	const original = await inspect('--website', base);
	const links = original.unresolvedLinks.map(({ website }) => ({ id: website.id }));
	await fs.writeFile(
		path.join(cwd, 'review.json'),
		JSON.stringify({
			version: 3,
			repairs: [],
			recovery: [],
			website: { base, links }
		})
	);
	const run = (...opts) =>
		execFileAsync(
			process.execPath,
			[
				'--import',
				'./mock.mjs',
				createSiteScript,
				'import',
				'docs',
				'--review-file',
				'review.json',
				'--website',
				base,
				...opts
			],
			{ cwd }
		);
	const config = path.join(cwd, 'markstatic.config.js');
	const dry = await run('--dry-run');
	assert.match(dry.stdout, /Offline review · 34 website destinations unverified/);
	assert.match(dry.stdout, /Add --verify-website/);
	await assert.rejects(run('--verify-website', '--write', '--json'), (error) => {
		const failure = JSON.parse(error.stdout);
		assert.deepEqual(failure.websiteVerification, {
			status: 'failed',
			verified: 33,
			selections: 34,
			destinations: 34,
			batches: 2,
			failures: [{ url: base + 'map-33.svg', reason: 'HTTP 404' }]
		});
		assert.equal(failure.config, undefined);
		assert.match(error.stderr, /No configuration written/);
		assert.doesNotMatch(error.stderr, /Checking website batch/);
		return true;
	});
	assert.equal(await exists(config), false);
	await fs.writeFile(path.join(cwd, 'fixed'), '');
	const verified = await run('--verify-website', '--dry-run');
	assert.match(
		verified.stderr,
		/batch 1 of 2 · 32 destinations[\s\S]*batch 2 of 2 · 2 destinations/
	);
	assert.match(
		verified.stdout,
		/Verified 34 selections across 34 website destinations in 2 batches/
	);
	assert.equal(await exists(config), false);
	const saved = JSON.parse((await run('--verify-website', '--write', '--json')).stdout);
	assert.deepEqual(saved.websiteVerification, {
		status: 'verified',
		verified: 34,
		selections: 34,
		destinations: 34,
		batches: 2,
		failures: []
	});
	assert.equal(saved.config.linkRepairs.length, 34);
	assert.equal(await exists(config), true);
});

test('website verification bounds requests and rejects unsafe redirects and unsupported responses', async (t) => {
	const { verifyWebsite } = await import('../scripts/verify-api.mjs');
	const base = 'https://docs.example.org/guide/';
	const calls = [];
	t.mock.method(globalThis, 'fetch', async (url) => {
		calls.push(url.href);
		const path = url.href.slice(base.length);
		const redirect = {
			cross: 'https://other.example.org/guide/cross',
			outside: '/GUIDE/outside',
			login: '/guide/login-page',
			section: 'section#new',
			page: 'page/'
		};
		if (redirect[path])
			return new globalThis.Response(null, { status: 302, headers: { location: redirect[path] } });
		const types = {
			'feed.xml': 'application/rss+xml',
			'llms.txt': 'text/plain',
			other: 'text/plain',
			'fake.xml': 'text/html'
		};
		const body =
			path === 'soft'
				? '<title>Page not found</title>'
				: '<h1>Title</h1><template><a id="hidden"></a></template>';
		return new globalThis.Response(body, {
			headers: { 'content-type': types[path] ?? 'text/html' }
		});
	});
	const check = (...paths) =>
		verifyWebsite(
			paths.map((path) => ({ to: base + path })),
			base
		);
	await assert.rejects(verifyWebsite([{ to: 'https://elsewhere.org/guide/' }], base), /trusted/);
	assert.deepEqual(calls, []);
	await check('page', 'llms.txt', 'feed.xml');
	assert.deepEqual(
		calls.sort(),
		['page', 'page/', 'llms.txt', 'feed.xml'].map((p) => base + p).sort()
	);
	calls.length = 0;
	const blocked = [
		'cross',
		'outside',
		'login',
		'section',
		'soft',
		'other',
		'fake.xml',
		'llms.txt#frag',
		'guide#hidden'
	];
	await assert.rejects(check(...blocked), (error) =>
		blocked.every((item) => error.message.includes(base + item))
	);
	assert.deepEqual(calls.sort(), blocked.map((p) => base + p.split('#')[0]).sort());
});

test('review recovery replays checked import options and local links together, with no draft or checkout paths', async (t) => {
	const { planReview } = await import('../scripts/import.mjs');
	const home = [
		'# Manual',
		'[Reference](transactions.mdx#usage) [Install](old/install.md) [Read](ref.md#further-reading)',
		'[Open](api/classes/Client.md#open-) [A](https://docs.example.org/a.html) [B](https://docs.example.org/b.html)',
		'[Docs](/previous/a) [Info](/previous/b)'
	].join('\n\n');
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': home,
		'docs/typedoc.json': '{}',
		'docs/a.md': '# Alpha',
		'docs/b.md': '# Beta',
		'docs/transactions.mdx': '# Transactions\n\n## Usage',
		'docs/private.mdx': '---\ndraft: true\n---\n# Hidden',
		'docs/ref.md': '---\nfurther_reading: [https://example.com/learn]\n---\n# Reference',
		'docs/install.md': '# Installation'
	});
	const report = await planReview({ root: cwd, content: path.join(cwd, 'docs') });
	assert.doesNotMatch(
		JSON.stringify(report),
		/private\.mdx|Hidden|https:\/\/example.com\/learn|mark-static-cli-/
	);
	const by = (setting) => report.options.find((item) => item.setting === setting);
	assert.deepEqual(by('staticMdx').sources, ['transactions.mdx']);
	assert.equal(by('staticMdx').before - by('staticMdx').errors, 1);
	assert.equal(by('generatedDocs').source, 'ref.md');
	assert.equal(by('externalLinks').hostedApi, true);
	assert.equal(by('urlPrefixes').occurrences, 2);
	const initial = await inspect();
	const install = initial.unresolvedLinks.find((link) => link.url === 'old/install.md');
	const file = path.join(cwd, 'selection.json');
	const select = (options, repairs = []) =>
		fs.writeFile(file, JSON.stringify({ version: 2, repairs, recovery: options.map((o) => o.id) }));
	const args = ['--review-file', file];
	await select([by('externalLinks')]);
	const only = await inspect(...args);
	assert.deepEqual(only.config.externalLinks, {
		'api/classes/Client.md#open-': 'https://docs.example.org/api/classes/Client.html#open-'
	});
	assert.equal(only.config.generatedDocs, undefined);
	assert.equal(only.config.staticMdx, undefined);
	assert.equal(only.config.urlPrefixes, undefined);
	assert.match(only.errors.join(), /further-reading/);
	await select(report.options, [install.suggestion.id]);
	const preview = await inspect(...args, '--dry-run');
	assert.deepEqual(preview.errors, []);
	assert.equal(preview.config.staticMdx, true);
	assert.match(preview.config.generatedDocs['ref.md'].append, /Further reading/);
	assert.deepEqual(preview.config.urlPrefixes, { '/previous/': '/' });
	assert.deepEqual(preview.config.externalLinks, only.config.externalLinks);
	assert.equal(preview.config.linkRepairs.length, 1);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	const output = (await run('import', ...args, '--dry-run')).stdout;
	assert.match(output, /Include published MDX/);
	assert.match(output, /ref.md · HTTPS/);
	assert.match(output, /Check unverified external URLs/);
	assert.deepEqual((await inspect(...args, '--write')).config, preview.config);
	assert.equal(await fs.readFile(path.join(cwd, 'docs/index.md'), 'utf8'), home);
	await run('check');
});

test('project review IDs reject injected settings, stale scopes and duplicates before writing', async (t) => {
	const { planReview } = await import('../scripts/import.mjs');
	const home =
		'# Start\n\n[Mode](ref.md#further-reading) [Intro](guide.mdx) [Hosted](/remote/app) [Evidence](https://docs.example.org/remote/app)';
	const mdx = '# Guide';
	const ref = '---\nfurther_reading: [https://example.com/start]\n---\n# Ref';
	const { cwd, run } = await importFixture(t, {
		'docs/index.md': home,
		'docs/ref.md': ref,
		'docs/guide.mdx': mdx
	});
	const content = path.join(cwd, 'docs');
	const { options } = await planReview({ root: cwd, content });
	const id = (setting) => options.find((o) => o.setting === setting).id;
	const reject = async (recovery, extra = {}) => {
		await fs.writeFile(
			path.join(cwd, 'review.json'),
			JSON.stringify({ version: 2, repairs: [], recovery, ...extra })
		);
		await assert.rejects(
			run('import', '--review-file', 'review.json', '--write'),
			/Invalid review file|Duplicate recovery|stale recovery/
		);
		assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	};
	await reject([]);
	await reject([id('staticMdx')], { repository: '../secret' });
	await reject([{ id: id('externalLinks'), to: 'https://other.example.org' }]);
	await reject([id('generatedDocs'), id('generatedDocs')]);
	await fs.writeFile(path.join(content, 'guide.mdx'), mdx + '\nChanged');
	await reject([id('staticMdx')]);
	await fs.writeFile(path.join(content, 'ref.md'), ref.replace('/start', '/other'));
	await reject([id('generatedDocs')]);
	await fs.writeFile(path.join(content, 'index.md'), home.replace('[Hosted]', '[Changed]'));
	await reject([id('externalLinks')]);
});

test('review suggestions replay only selected current destinations and preserve the source', async (t) => {
	const home = [
		'# Start',
		'[Quick start](/old/quick-start?mode=all#setup) [Again](/old/quick-start?mode=all#setup)',
		'[Install](guide.md#gone) [Installation](guide.md#instalation)',
		'![Wrong](lost/logo.png) ![Existing](img/logo.png)',
		'[Troubleshooting](old.md) [Retired chapter](guide.md#retired)'
	].join('\n\n');
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': home,
		'docs/guide.md': '# Guide\n\n## Installation {#first}',
		'docs/new/quick-start.md': '# Quick start\n\n## First steps {#setup}',
		'docs/issues.md': '# Troubleshooting',
		'docs/img/logo.png': 'logo'
	});
	const plan = await inspect();
	const byUrl = (url) => plan.unresolvedLinks.find((link) => link.url === url);
	const moved = byUrl('/old/quick-start?mode=all#setup');
	assert.equal(moved.occurrences, 2);
	assert.equal(moved.suggestion.to, '/content/new/quick-start#setup');
	assert.equal(byUrl('guide.md#instalation').suggestion.to, '/content/guide#first');
	assert.equal(byUrl('guide.md#gone').suggestion.pageOnly, true);
	assert.equal(byUrl('old.md').suggestion.to, '/content/issues');
	assert.equal(byUrl('lost/logo.png').suggestion.to, 'img/logo.png');
	assert.equal(plan.config.linkRepairs, undefined);
	const file = path.join(cwd, 'repairs.json');
	const select = (...repairs) => fs.writeFile(file, JSON.stringify({ version: 1, repairs }));
	const args = ['--review-file', file];
	await select(moved.suggestion.id);
	const preview = await inspect(...args, '--dry-run');
	assert.equal(preview.errors.length, plan.errors.length - 2);
	assert.deepEqual(preview.config.linkRepairs, [
		{ source: 'index.md', kind: 'link', from: moved.url, to: moved.suggestion.to }
	]);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	await assert.rejects(
		run('import', ...args, '--repair-link', moved.id + '=guide.md', '--write'),
		/duplicate link ID/
	);
	await select(...plan.unresolvedLinks.map((link) => link.suggestion.id));
	const { stdout } = await run('import', ...args, '--dry-run');
	for (const { id } of plan.unresolvedLinks) assert.ok(stdout.includes('[' + id + '] linkRepairs'));
	assert.match(stdout, /removes the missing section from the destination\. See index\.md/);
	const saved = await inspect(...args, '--write');
	assert.deepEqual([...saved.errors, ...saved.warnings, ...saved.unresolvedLinks], []);
	assert.equal(saved.appliedRepairs.length, 6);
	assert.ok(
		saved.appliedRepairs.some((item) => item.evidence.includes('removes the missing section'))
	);
	assert.match((await run('check')).stdout, /Checked 4/);
	assert.equal(await fs.readFile(path.join(cwd, 'docs/index.md'), 'utf8'), home);
	await assert.rejects(run('import', ...args, '--write'), /Refusing to overwrite/);
});

test('review files reject malformed, injected, duplicated and stale selections before writing', async (t) => {
	const source = '# Start\n\n[Install](/old/install.md)';
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': source,
		'docs/install.md': '# Install'
	});
	const {
		unresolvedLinks: [
			{
				suggestion: { id }
			}
		]
	} = await inspect();
	const file = path.join(cwd, 'repair.json');
	const reject = async (json, reason) => {
		await fs.writeFile(file, json);
		await assert.rejects(run('import', '--review-file', file, '--write'), reason);
		assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	};
	for (const text of [
		'{',
		'null',
		'[]',
		'{"version":1,"repairs":[]}',
		JSON.stringify({ version: 2, repairs: [id] }),
		JSON.stringify({ version: 1, repairs: [id], to: 'https://example.org' }),
		JSON.stringify({ version: 1, repairs: [{ id, to: 'javascript:alert(1)' }] })
	])
		await reject(text, /Invalid review file/);
	const stale = /stale or duplicate review repair/;
	await reject(JSON.stringify({ version: 1, repairs: [id, id] }), stale);
	const json = JSON.stringify({ version: 1, repairs: [id] });
	await fs.writeFile(path.join(cwd, 'docs/index.md'), source + ' [More](/old/install.md)');
	await reject(json, stale);
	await fs.writeFile(path.join(cwd, 'docs/index.md'), source);
	await fs.writeFile(path.join(cwd, 'docs/install.md'), '---\nslug: moved\n---\n# Install');
	await reject(json, stale);
	await fs.mkdir(path.join(cwd, 'docs/old'));
	await fs.writeFile(path.join(cwd, 'docs/old/install.md'), '# Now available');
	await reject(json, stale);
});

test('local suggestions withhold ambiguous, unrendered, unsafe and unpublished targets', async (t) => {
	const { inspect } = await importFixture(t, {
		'docs/index.md': [
			'# Start',
			'[Old](/old/config.md) [Missing anchor](old/guide.md#gone) [Typo](#instalation)',
			'[Guide](x/../old/guide.md) [Draft](/old/draft.md) [Skipped](/old/skip.mdx)',
			'![One](one/a.png) ![Two](two/a.png) ![Ambiguous](old/a.png) ![Hidden](old/private.png)',
			'## Installation',
			'*Installation*{ #instalation }'
		].join('\n\n'),
		'docs/a/config.md': '# A',
		'docs/b/config.md': '# B',
		'docs/one/a.png': 'a',
		'docs/two/a.png': 'b',
		'docs/images/private.png': 'private',
		'docs/guide.md': '# Guide',
		'docs/skip.mdx': '# Skipped',
		'docs/draft.md': '---\ndraft: true\n---\n# Draft'
	});
	const { unresolvedLinks } = await inspect();
	assert.ok(unresolvedLinks.length >= 7);
	assert.deepEqual(
		unresolvedLinks.filter((link) => link.suggestion),
		[]
	);
});

test('individual import repairs are repeatable and scoped to the article and exact resource', async (t) => {
	const source = [
		'# Start',
		'[First](missing.md) [Repeat](missing.md)',
		'[Install](guide.md#old) [History](#retired) [Other](gone.png) ![Picture](gone.png)',
		'[Legacy](../class/old.html#local)',
		'[Theme](theme.md#theme) [Existing](guide.md)',
		'```md\n[Sample](ignored.md)\n```'
	].join('\n\n');
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': source,
		'docs/guide.md': '# Guide\n\n## Installation {#install}',
		'docs/theme.md': '# Theme\n\n[Different](missing.md)',
		'docs/images/example.png': 'image',
		'docs/draft.md': '---\ndraft: true\n---\n# Hidden\n\n[Secret](secret.md)'
	});
	const plan = await inspect('--guide');
	assert.equal(plan.unresolvedLinks.length, 7);
	assert.equal(plan.config.linkRepairs, undefined);
	const [first] = plan.unresolvedLinks;
	assert.equal(first.occurrences, 2);
	assert.equal(first.source, 'index.md');
	assert.equal(first.label, 'First');
	assert.equal(first.url, 'missing.md');
	assert.equal(plan.unresolvedLinks.at(-1).severity, 'warning');
	assert.equal(new Set(plan.unresolvedLinks.map((x) => x.id)).size, 7);
	const { stdout } = await run('import', '--guide');
	assert.match(stdout, new RegExp('--repair-link ' + first.id + '=destination'));
	assert.doesNotMatch(stdout, /ignored.md|secret.md/);
	const choose = (item, to) => ['--repair-link', item.id + '=' + to];
	const partial = await inspect(...choose(first, 'guide.md'), '--dry-run');
	assert.equal(partial.unresolvedLinks.length, 6);
	assert.equal(partial.unresolvedLinks.find((x) => x.url === 'missing.md').source, 'theme.md');
	assert.deepEqual(partial.config.linkRepairs, [
		{ kind: 'link', source: 'index.md', from: 'missing.md', to: 'guide.md' }
	]);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	const options = plan.unresolvedLinks.flatMap((item) => {
		if (item.kind === 'image') return choose(item, 'images/example.png');
		if (item.url === 'guide.md#old') return choose(item, '#install');
		if (item.url === '#retired') return choose(item, 'theme.md#theme');
		if (item.url.startsWith('../'))
			return choose(item, 'https://docs.example.org/api?view=full#local');
		return choose(item, item.source === 'theme.md' ? 'index.md' : 'guide.md');
	});
	const saved = await inspect('--write', ...options);
	assert.deepEqual(saved.beforeRepairs, { errors: 7, warnings: 1 });
	assert.equal(saved.appliedRepairs.length, 7);
	assert.deepEqual(
		[...saved.errors, ...saved.warnings, ...saved.unresolvedLinks, ...saved.issueGroups],
		[]
	);
	assert.match((await run('check')).stdout, /Checked 3/);
	assert.equal(await fs.readFile(path.join(cwd, 'docs/index.md'), 'utf8'), source);
	await assert.rejects(run('import', '--write', ...options), /Refusing to overwrite/);
});

test('guided import can replace a malformed link containing an embedded URL', async (t) => {
	const { inspect } = await importFixture(t, {
		'docs/index.md': '# Users\n\n[Kronk]([https://](https://www.kronkai.com/)'
	});
	const [link] = (await inspect()).unresolvedLinks;
	assert.equal(link.label, 'Kronk');
	const plan = await inspect('--repair-link', link.id + '=https://www.kronkai.com/');
	assert.equal(plan.config.linkRepairs[0].from, link.url);
	assert.deepEqual(plan.errors, []);
});

test('manual link choices follow accepted suggestions and reject invalid or stale input before writing', async (t) => {
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md':
			'# Start\n\n[Example](/api/start) [Official](https://docs.example.org/api/start) [Old](guide.md#old)',
		'docs/guide.md': '# Guide\n\n## Updated',
		'docs/hidden.md': '---\ndraft: true\n---\n# Secret'
	});
	const initial = await inspect();
	const [suggestion] = initial.repairSuggestions;
	const heading = initial.unresolvedLinks.find(({ kind }) => kind === 'heading');
	const link = initial.unresolvedLinks.find(({ kind }) => kind === 'link');
	assert.equal(heading.target, 'guide.md');
	const chosen = ['--repair-link', heading.id + '=#updated'];
	const accepted = await inspect('--accept-repair', suggestion.id, ...chosen);
	assert.deepEqual(accepted.unresolvedLinks, []);
	assert.equal(accepted.appliedRepairs.length, 2);
	assert.equal(accepted.config.externalLinks['api/start'], 'https://docs.example.org/api/start');
	const manual = await inspect('--repair-link', link.id + '=guide.md', ...chosen);
	assert.deepEqual(
		[...manual.errors, ...manual.externalLinkSuggestions, ...manual.repairSuggestions],
		[]
	);
	assert.equal(manual.config.externalLinks, undefined);
	for (const args of [
		['--repair-link', 'oops'],
		[...chosen, ...chosen],
		['--accept-external-links', '--repair-link', link.id + '=guide.md'],
		...[
			'hidden.md',
			'https://user:pass@example.org/',
			'guide.md#wrong',
			'../outside.md',
			'javascript:alert(1)'
		].map((to) => ['--repair-link', heading.id + '=' + to])
	])
		await assert.rejects(run('import', '--write', ...args), /repair-link|link ID|linkRepairs/);
	await fs.writeFile(path.join(cwd, 'docs/guide.md'), '# Guide\n\n## Old');
	await assert.rejects(run('import', '--write', ...chosen), /stale/);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
});

test('bulk guided repairs group exact destinations and preserve the original source scope', async (t) => {
	const shared = '[Read](/lost.png) ![See](/lost.png) [Other](missing.md)';
	const source =
		'# Start\n\n' + shared + ' [Again](/lost.png) [Old](guide.md#retired) [More](/lost.png?x=1)';
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': source,
		'docs/guide.md': '# Guide\n\n[Here](#retired)\n\n## Installation {#setup}',
		'docs/nested/page.md':
			'# Page\n\n' + shared + ' [Old](../guide.md#retired) [Another](/lost.png#other)',
		'docs/other.md': '# Different\n\n[Other](#retired) [With query](guide.md?x=1#retired)',
		'docs/hidden.md': '---\ndraft: true\n---\n# Hidden\n\n' + shared,
		'docs/logo.png': 'image'
	});
	const plan = await inspect('--guide');
	assert.equal(plan.linkRepairGroups.length, 3);
	assert.equal(plan.config.linkRepairs, undefined);
	const [link, heading, image] = plan.linkRepairGroups;
	assert.deepEqual(
		[link.kind, link.destination, link.files, link.occurrences],
		['link', '/lost.png', 2, 3]
	);
	assert.deepEqual(
		[heading.destination, heading.files, heading.errors, heading.warnings],
		['guide.md#retired', 3, 2, 1]
	);
	assert.deepEqual([image.kind, image.destination, image.occurrences], ['image', '/lost.png', 2]);
	assert.deepEqual(
		new Set(heading.linkIds),
		new Set(
			plan.unresolvedLinks
				.filter((l) => l.target === 'guide.md' && !l.url.includes('?'))
				.map((l) => l.id)
		)
	);
	const { stdout } = await run('import', '--guide');
	assert.ok(stdout.includes('--repair-group ' + link.id + '=destination'));
	assert.match(stdout, /2 errors, 1 warning across 3 files/);
	assert.doesNotMatch(stdout, /hidden.md/);

	const pick = (group, to) => ['--repair-group', group.id + '=' + to];
	const args = [
		...pick(link, 'https://docs.example.org/logo?view=full'),
		...pick(heading, '#setup'),
		...pick(image, 'logo.png')
	];
	const result = await inspect(...args, '--dry-run');
	assert.deepEqual(result.linkRepairGroups, []);
	assert.deepEqual(result.unresolvedLinks.map((l) => l.url).sort(), [
		'#retired',
		'/lost.png#other',
		'/lost.png?x=1',
		'guide.md?x=1#retired',
		'missing.md',
		'missing.md'
	]);
	assert.equal(result.beforeRepairs.errors - result.errors.length, 7);
	assert.equal(result.beforeRepairs.warnings - result.warnings.length, 1);
	assert.equal(result.appliedRepairs.length, 3);
	assert.deepEqual(result.appliedRepairs[1].linkIds, heading.linkIds);
	assert.equal(result.config.linkRepairs.length, 7);
	assert.equal(result.config.externalLinks, undefined);
	assert.equal(result.config.fragmentAliases, undefined);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	assert.deepEqual((await inspect(...args, '--write')).config, result.config);
	assert.equal(await fs.readFile(path.join(cwd, 'docs/index.md'), 'utf8'), source);
});

test('bulk repair IDs track the reviewed members and reject conflicts before writing', async (t) => {
	const page = '# Page\n\n[Missing](/gone)';
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': '# Home\n\n[Missing](/gone)',
		'docs/a.md': page,
		'docs/b.md': page
	});
	const plan = await inspect();
	const [group] = plan.linkRepairGroups;
	const all = ['--repair-group', group.id + '=index.md'];
	const exception = ['--repair-link', group.linkIds[0] + '=a.md'];
	const [subset] = (await inspect(...exception)).linkRepairGroups;
	assert.notEqual(subset.id, group.id);
	assert.equal(subset.linkIds.length, 2);
	const mixed = await inspect('--repair-group', subset.id + '=index.md', ...exception);
	assert.deepEqual(mixed.errors, []);
	assert.deepEqual(
		mixed.config.linkRepairs.map((repair) => repair.to),
		['a.md', 'index.md', 'index.md']
	);
	for (const args of [
		['--repair-group', 'wrong'],
		[...all, ...all],
		[...all, ...exception],
		['--repair-group', group.id + '=javascript:alert(1)'],
		['--repair-group', group.id + '=index.md#missing']
	])
		await assert.rejects(run('import', '--write', ...args), /repair-group|group ID|linkRepairs/);
	await fs.writeFile(path.join(cwd, 'docs/a.md'), page + ' [Unrelated](/other)');
	assert.equal((await inspect()).linkRepairGroups[0].id, group.id);
	await fs.writeFile(path.join(cwd, 'docs/a.md'), page + ' [Again](/gone)');
	await assert.rejects(run('import', '--write', ...all), /stale/);
	await fs.writeFile(path.join(cwd, 'docs/a.md'), page);
	await fs.writeFile(path.join(cwd, 'docs/new.md'), page);
	await assert.rejects(run('import', '--write', ...all), /stale/);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
});

async function terminalFixture(t, files) {
	const { cwd, run, inspect } = await importFixture(t, {
		...files,
		'terminal.mjs': `
			import readline from 'node:readline/promises';
			import { syncBuiltinESMExports } from 'node:module';
			process.stdin.isTTY = process.stdout.isTTY = true;
			const answers = JSON.parse(process.env.ANSWERS);
			// Choosing a manual and reviewing repairs can use separate prompts.
			process.on('beforeExit', () => {
				if (answers.length) throw new Error('Unused answers: ' + answers);
			});
			readline.createInterface = () => ({
				async question(prompt) {
					console.log(prompt);
					if (!answers.length) throw new Error('Unexpected question: ' + prompt);
					return answers.shift();
				},
				close() {}
			});
			syncBuiltinESMExports();
		`
	});
	const guide = async (answers, mode = '--write', ...options) => {
		const { stdout } = await execFileAsync(
			process.execPath,
			['--import', './terminal.mjs', createSiteScript, 'import', '--guide', mode, ...options],
			{ cwd, env: { ...process.env, ANSWERS: JSON.stringify(answers), NO_COLOR: '1' } }
		);
		return stdout;
	};
	return { cwd, run, inspect, guide };
}

test('the preset guide scopes a manual before asking to save its settings', async (t) => {
	const { cwd, guide } = await terminalFixture(t, {
		'docs/en/index.md': '# Introduction',
		'docs/fr/index.md': '# Bienvenue',
		'mkdocs.yml': 'site_name: Guide'
	});
	const file = path.join(cwd, 'markstatic.config.js');
	const choose = (...answers) => guide(answers, '--write', '--preset', 'mkdocs');
	await assert.rejects(choose('0'), /Invalid manual number/);
	await choose('2', 'no');
	assert.equal(await exists(file), false);
	const output = await choose('3', 'yes');
	assert.match(output, /Choose a manual by number[\s\S]*Found 1 documentation page in docs\/fr/);
	assert.match(output, /MkDocs migration/);
	assert.equal((await import(pathToFileURL(file))).default.content.dir, 'docs/fr');
});

test('the guide reviews, replays and saves independent URL prefixes without editing Markdown', async (t) => {
	const source = [
		'# Start',
		'[Intro](/guide/v10/intro#install) [API](/guide/v10/api) [More](/guide/v10/api#example)',
		'[Intro](/legacy/intro) [API](/legacy/api)'
	].join('\n\n');
	const { cwd, guide, inspect, run } = await terminalFixture(t, {
		'docs/index.md': source,
		'docs/intro.md': '# Intro\n\n## Install',
		'docs/api.md': '# API\n\n## Example'
	});
	const { repairSuggestions } = await inspect();
	assert.equal(repairSuggestions.length, 2);
	const args = repairSuggestions.flatMap(({ id }) => ['--accept-repair', id]);
	const expected = await inspect(...args, '--dry-run');
	assert.deepEqual(expected.errors, []);
	assert.deepEqual(expected.config.urlPrefixes, { '/guide/v10/': '/', '/legacy/': '/' });
	const dry = await guide(['1 2'], '--dry-run');
	assert.match(dry, /2 distinct published pages/);
	assert.match(dry, /\/guide\/v10\/intro#install → intro.md#install/);
	for (const { id } of repairSuggestions) assert.ok(dry.includes('--accept-repair ' + id));
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	await guide(['1 2', 'yes']);
	const saved = await import(pathToFileURL(path.join(cwd, 'markstatic.config.js')));
	assert.deepEqual(saved.default, expected.config);
	assert.match((await run('check')).stdout, /Checked 3/);
	assert.equal(await fs.readFile(path.join(cwd, 'docs/index.md'), 'utf8'), source);
});

test('the terminal guide can apply the proposed local destination directly', async (t) => {
	const { guide, inspect } = await terminalFixture(t, {
		'docs/index.md': '# Start\n\n[Install](old/install.md)',
		'docs/install.md': '# Install'
	});
	const {
		unresolvedLinks: [link]
	} = await inspect();
	const output = await guide([link.id, '!'], '--dry-run');
	assert.match(output, /Suggested \/content\/install/);
	assert.match(output, /0 errors and 0 warnings/);
	assert.ok(output.includes("--repair-link '" + link.id + '=' + link.suggestion.to + "'"));
});

test('interactive guided import rechecks each destination and confirms the combined selection', async (t) => {
	const source = [
		'# Start',
		'[Hosted](/api/start) [Official](https://docs.example.org/api/start)',
		'[Old](guide.md#old) [Moved](gone.md) ![Logo](lost.png)'
	].join('\n\n');
	const { cwd, run, inspect, guide } = await terminalFixture(t, {
		'docs/index.md': source,
		'docs/guide.md': '# Guide\n\n## Installation steps {#setup}',
		'docs/logo.png': 'image'
	});
	const plan = await inspect();
	const id = (url) => plan.unresolvedLinks.find((link) => link.url === url).id;
	const moved = id('gone.md');
	const dry = await guide(['', moved, "https://example.org/what's-new", ''], '--dry-run');
	assert.doesNotMatch(dry, /→ \/#start/);
	assert.match(dry, /unverified/);
	assert.ok(dry.includes("--repair-link '" + moved + "=https://example.org/what'\\''s-new'"));
	assert.doesNotMatch(dry, /Create markstatic/);
	const declined = await guide(['1', moved, '?moved', '', '', 'n']);
	assert.match(declined, /Start → \/#start/);
	assert.match(declined, /No files changed/);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	const output = await guide([
		'1',
		'99',
		moved,
		'?zzzzzzzzzz',
		'?installation steps',
		'1',
		id('guide.md#old'),
		'#missing',
		'#setup',
		id('lost.png'),
		'logo.png',
		'y'
	]);
	assert.match(output, /Choose a listed link/);
	assert.match(output, /No published pages matched/);
	assert.match(output, /Installation steps → \/content\/guide#setup/);
	assert.match(output, /Headings in guide.md/);
	assert.match(output, /Invalid linkRepairs destination/);
	assert.match(output, /0 errors and 0 warnings/);
	assert.ok(output.includes('--accept-repair ' + plan.repairSuggestions[0].id));
	assert.ok(output.includes("--repair-link '" + moved + "=/content/guide#setup'"));
	assert.match(output, /Created markstatic.config.js/);
	assert.match((await run('check')).stdout, /Checked 2/);
	assert.equal(await fs.readFile(path.join(cwd, 'docs/index.md'), 'utf8'), source);
});

test('interactive bulk repair reviews sources, handles exceptions and replays the remaining group', async (t) => {
	const files = Object.fromEntries(
		Array.from({ length: 10 }, (_, i) => [
			'docs/page-' + i + '.md',
			'# Page ' + i + '\n\n[Install](/old)'
		])
	);
	const { cwd, guide, inspect, run } = await terminalFixture(t, {
		...files,
		'docs/index.md': '# Start',
		'docs/guide.md': '# Guide\n\n## Installation steps {#setup}'
	});
	const [group] = (await inspect()).linkRepairGroups;
	const [first, second] = group.linkIds;
	const skipped = await guide(['1', '', 'i', 'g', '', 'n']);
	assert.match(skipped, /No files changed/);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	const partial = ['--repair-link', first + '=index.md', '--repair-link', second + '=index.md'];
	const [remaining] = (await inspect(...partial)).linkRepairGroups;
	const args = [...partial, '--repair-group', remaining.id + '=/content/guide#setup'];
	const expected = await inspect(...args);
	const answers = [
		'99',
		group.id,
		'n',
		'p',
		'11',
		'1 2',
		'index.md',
		remaining.id,
		'all',
		'guide.md#invalid',
		'?installation steps',
		'1'
	];
	const dry = await guide(answers, '--dry-run');
	assert.match(dry, /Choose a listed group/);
	assert.match(dry, /Choose listed entry numbers/);
	assert.match(dry, /10 errors across 10 files/);
	assert.match(dry, /10\. \[\w+\] error · page-9.md/);
	assert.match(dry, /Validation now finds 8 errors/);
	assert.match(dry, /Invalid linkRepairs destination/);
	assert.match(dry, /Validation now finds 0 errors and 0 warnings/);
	assert.ok(dry.includes("--repair-link '" + first + "=index.md'"));
	assert.ok(dry.includes("--repair-link '" + second + "=index.md'"));
	assert.ok(dry.includes("--repair-group '" + remaining.id + "=/content/guide#setup'"));
	assert.equal((dry.match(/--repair-group /g) ?? []).length, 1);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	await guide([...answers, 'yes']);
	const saved = await import(pathToFileURL(path.join(cwd, 'markstatic.config.js')));
	assert.deepEqual(saved.default, expected.config);
	assert.match((await run('check')).stdout, /Checked 12/);
});

test('import reports recovered image paths and checks exact image roots first', async (t) => {
	const home = [
		'# Manual',
		'![Screen](/book/images/shot%201.webp?size=2#light)',
		'<img src="/book/images/icon.svg" alt="Logo">',
		'![Exact](/book/images/site.png)',
		'~~~md\n![Code](/book/images/example.png)\n~~~'
	].join('\n\n');
	const { cwd, inspect, run } = await importFixture(t, {
		'docs/index.md': home,
		'docs/images/shot 1.webp': 'screen',
		'docs/images/icon.svg': 'icon',
		'docs/images/site.png': 'fallback',
		'docs/public/book/images/site.png': 'exact',
		'docs/images/example.png': 'example',
		'docs/draft.md': '---\ndraft: true\n---\n# Draft\n\n![Hidden](/book/images/example.png)'
	});
	const dry = await run('import', 'docs', '--dry-run');
	assert.match(dry.stdout, /Recovered 2 image references/);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	const plan = await inspect('--write');
	assert.deepEqual(plan.imageRepairs, [
		{
			source: 'index.md',
			from: '/book/images/shot%201.webp?size=2#light',
			to: 'images/shot 1.webp'
		},
		{ source: 'index.md', from: '/book/images/icon.svg', to: 'images/icon.svg' }
	]);
	assert.equal(plan.config.imageRoot, 'public');
	assert.equal(plan.config.linkRepairs, undefined);
	assert.equal(plan.config.urlPrefixes, undefined);
	assert.deepEqual(
		[...plan.errors, ...plan.warnings, ...plan.unresolvedLinks, ...plan.repairSuggestions],
		[]
	);
	assert.match((await run('check')).stdout, /Checked 1/);
	assert.equal(await fs.readFile(path.join(cwd, 'docs/index.md'), 'utf8'), home);
});

test('ambiguous image prefixes stay available for guided repair', async (t) => {
	const { inspect, run } = await importFixture(t, {
		'docs/index.md': '# Home\n\n![Logo](/book/v2/img/logo.png)',
		'docs/v2/img/logo.png': 'first',
		'docs/img/logo.png': 'second'
	});
	const plan = await inspect();
	assert.deepEqual(plan.imageRepairs, []);
	assert.equal(plan.errors.length, 1);
	assert.equal(plan.unresolvedLinks[0].kind, 'image');
	const repaired = await inspect(
		'--repair-link',
		plan.unresolvedLinks[0].id + '=img/logo.png',
		'--write'
	);
	assert.deepEqual(repaired.imageRepairs, []);
	assert.deepEqual(repaired.errors, []);
	assert.match((await run('check')).stdout, /Checked 1/);
});

test('guided import allows one reviewed image root and reports any images still missing', async (t) => {
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': '# Start\n\n![A](/a.png) ![B](/b.png)',
		'docs/public/a.png': 'first',
		'docs/static/a.png': 'second',
		'docs/static/b.png': 'other'
	});
	const plan = await inspect();
	assert.equal(plan.config.imageRoot, undefined);
	const [both, one] = plan.repairSuggestions;
	assert.equal(both.setting, 'imageRoot');
	assert.equal(both.to, 'static');
	assert.equal(both.occurrences, 2);
	assert.equal(one.to, 'public');
	await assert.rejects(
		run('import', '--accept-repair', both.id, '--accept-repair', one.id, '--write'),
		/only one imageRoot/
	);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	const trial = await inspect('--accept-repair', one.id);
	assert.deepEqual(trial.errors, ['index.md: Image target not found: /b.png']);
	assert.deepEqual(trial.repairSuggestions, []);
	const result = await inspect('--accept-repair', both.id, '--write');
	assert.equal(result.config.imageRoot, 'static');
	assert.deepEqual(result.errors, []);
	assert.match((await run('check')).stdout, /Checked 1/);
});

test('import repairs heading and API references and checks the saved aliases', async (t) => {
	const links = [
		'# Start',
		'[retry.delay](options.md#retry-delay) [again](options.html?mode=all#retry-delay)',
		'[Thresholds](options.md#thresholds-number) [limits.timeouts.warn](options.md#limits-timeouts-warn)',
		'[RequestOptions](client.md#parameter-requestoptions) [Client.end()](client.md#clientendcallback-promise)',
		"[`client.on('ready', …)`](client.md#ready) [client.send(…)](client.md#send)",
		'[Console](client.md#client-event-console) [test](client.md#client-request-option-timeout)',
		'[Client.open](client.md#client-open) [InvalidError](errors.md#liberrorslibinvaliderror)',
		'[beforeEach](options.md#beforeach) [verbose](reporters.md#verbose)'
	].join('\n\n');
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': links,
		'docs/options.md': [
			'# retry',
			'## delay {#wait}',
			'## thresholds [string | number]',
			'## limits.timeouts',
			'- warn: time in seconds',
			'## beforeEach'
		].join('\n\n'),
		'docs/client.md': [
			'# Client API',
			'## client.request(options[, callback]) {#request}',
			'## client.end([callback]) {#end}',
			'## client.ready',
			"## client.on('ready', handler) {#ready-event}",
			'## client.send(body: string) {#send-body}',
			'## event: Client.console',
			'## option: Client.request.timeout = 100',
			'## async method: Client.open'
		].join('\n\n'),
		'docs/errors.md': '# Errors\n\n## Class: InvalidError',
		'docs/reporters.md': '# Reporters\n\n## Verbose Reporter'
	});
	const plan = await inspect('--dry-run');
	assert.deepEqual(plan.config.fragmentAliases, {
		'options.md#retry-delay': '#wait',
		'options.md#thresholds-number': '#thresholds-string--number',
		'options.md#limits-timeouts-warn': '#limitstimeouts',
		'client.md#parameter-requestoptions': '#request',
		'client.md#clientendcallback-promise': '#end',
		'client.md#ready': '#ready-event',
		'client.md#send': '#send-body',
		'client.md#client-event-console': '#event-clientconsole',
		'client.md#client-request-option-timeout': '#option-clientrequesttimeout--100',
		'client.md#client-open': '#async-method-clientopen',
		'errors.md#liberrorslibinvaliderror': '#class-invaliderror',
		'options.md#beforeach': '#beforeeach',
		'reporters.md#verbose': '#verbose-reporter'
	});
	assert.deepEqual(plan.headingRepairs[0], {
		from: 'options.md#retry-delay',
		to: '#wait',
		source: 'index.md',
		evidence: 'Heading with its parent',
		occurrences: 2
	});
	assert.deepEqual([...plan.errors, ...plan.warnings], []);
	assert.match((await run('import', '--write')).stdout, /Repaired 14 links with fragmentAliases/);
	assert.match((await run('check')).stdout, /Checked 5/);
	assert.equal(await fs.readFile(path.join(cwd, 'docs/index.md'), 'utf8'), links);
});

test('import follows moved sections, generated siblings and exact API destinations', async (t) => {
	const { inspect, run } = await importFixture(t, {
		'docs/index.md': [
			'# Start',
			'[--print](cli.md#print) [Section](guide.md#advanced-setup)',
			'[setClient()](client.md#setclientinstance) [Response](response.md)',
			'[Model.load()](api.html#model_Model-load) [parse](guide/api.md#api-parse)'
		].join('\n\n'),
		'docs/guide.md': '# Guide',
		'docs/guide/chapter.md': '# Setup\n\n{#advanced-setup}',
		'docs/cli.md': '# CLI\n\n[print](#print)',
		'docs/cli-generated.md': '# Commands\n\n## print',
		'docs/client.md': '# Client\n\n[Builder.insert()](#Builder-insert)',
		'docs/query-builder.md': '# Query Builder\n\n## insert',
		'docs/reference.md': '# Reference\n\n## sdk.setClient(instance)\n\n## Response',
		'docs/api.md': '# API\n\n<a name="api-parse"></a>',
		'docs/api/model.md': '# Model\n\n## Model.prototype.load(query) {#loading}'
	});
	const plan = await inspect('--write');
	assert.deepEqual(plan.config.fragmentAliases, {
		'cli.md#print': 'cli-generated.md#print',
		'guide.md#advanced-setup': 'guide/chapter.md#advanced-setup',
		'client.md#setclientinstance': 'reference.md#sdksetclientinstance',
		'client.md#Builder-insert': 'query-builder.md#insert',
		'response.md': 'reference.md#response',
		'api.md#model_Model-load': 'api/model.md#loading',
		'guide/api.md#api-parse': 'api.md#api-parse'
	});
	assert.deepEqual([...plan.errors, ...plan.warnings], []);
	assert.match((await run('check')).stdout, /Checked 10/);
});

test('import leaves ambiguous, conflicting, unpublished and unsupported API destinations unresolved', async (t) => {
	const { cwd, inspect } = await importFixture(t, {
		'docs/index.md': [
			'# Index',
			'[client.send()](client.md#send) [partial](client.md#cli) [typo](client.md#clien)',
			'[x.get()](client.md#get) [y.get()](client.md#get) [Options](client.md#parameter-fetchoptions)',
			'[Start](guide.md#start) [private](guide.md#hidden) [secret](planned.md#api-parse)',
			'[parse](linked/api.md#api-parse) [other](client.md#other) [both](client.md#Id)',
			'[live](client.md#real) [case](client.md#CLIENT)',
			'```md\n[Skipped](client.md#client-send)\n```'
		].join('\n\n'),
		'docs/client.md': [
			'# Client',
			'## client.send(text)',
			'## client.send(buffer)',
			'## x.get(url)',
			'## y.get(url)',
			'## client.fetch(options)',
			'## beforeEach {#real}',
			'<a id="id"></a><a id="ID"></a>',
			'```md\n## client.other()\n```',
			'<script><h2>Other</h2></script>'
		].join('\n\n'),
		'docs/guide.md': '# Guide',
		'docs/guide/a.md': '# A\n\n## Start',
		'docs/guide/b.md': '# B\n\n## Start',
		'docs/guide/private.md': '---\ndraft: true\n---\n# Hidden',
		'docs/planned.md': '---\ndraft: true\n---\n# Private',
		'docs/api.md': '# API\n\n{#api-parse}',
		'docs/old/planned.md': '# Old\n\n{#api-parse}',
		'outside/file': 'ignored'
	});
	await fs.symlink(path.join(cwd, 'outside'), path.join(cwd, 'docs/linked'), 'junction');
	const plan = await inspect();
	assert.deepEqual(plan.headingRepairs, []);
	assert.equal(plan.config.fragmentAliases, undefined);
	assert.equal(plan.errors.length, 12);
});

test('import requires corroboration and explicit acceptance for hosted legacy API fragments', async (t) => {
	const { inspect, run } = await importFixture(t, {
		'docs/index.md': [
			'# Manual',
			'[One](https://example.org/ref/api/item.html) [Two](https://example.org/ref/api/user.html)',
			'[Item](api/item.html#item_Item-load) [Item](api/item.html#item_Item-save)',
			'[User](api/user.html#user_User-save)',
			'[Item.find()](api.html#item_Item-find) [find](api.html#item_Item-find)',
			'[User.find()](api.html#user_User-find) [wrong](api.html#item_Item-delete)',
			'[local](api.html#item_Item-local)'
		].join('\n\n'),
		'docs/api.md': '# API\n\n{#item_Item-local}'
	});
	const preview = await inspect();
	assert.equal(preview.config.externalLinks, undefined);
	assert.equal(preview.errors.length, 7);
	assert.deepEqual(
		preview.externalLinkSuggestions.map(({ pattern, occurrences }) => [pattern, occurrences]),
		[
			['api/*', 3],
			['api.html#item_Item-find', 2]
		]
	);
	const saved = await inspect('--accept-external-links', '--write');
	assert.equal(
		saved.config.externalLinks['api.html#item_Item-find'],
		'https://example.org/ref/api/item.html#item_Item-find'
	);
	assert.equal(saved.errors.length, 2);
	await assert.rejects(run('check'), /user_User-find/);
});

test('import requires published definitions and explains missing generated sections', async (t) => {
	const { inspect } = await importFixture(t, {
		'docs/index.md': [
			'# Manual',
			'[countDistinct](query.md#countdistinct) [countUsers](query.md#countusers)',
			'[Store](query.md#sdkstore) [Config](config.md#default-path)',
			'[Output](config.md#output)'
		].join('\n\n'),
		'docs/query.md': [
			'# Queries',
			'## count',
			'### Usage',
			'Use **countDistinct** to remove duplicates.',
			'~~~md\nUse countUsers to count users.\n<!-- AUTOGENERATED EXAMPLE -->\n~~~',
			'## *sdk.Store&lt;T&gt;* {#store-type}'
		].join('\n\n'),
		'docs/config.md': '# Config\n\n<!-- AUTOGENERATED SETTINGS -->'
	});
	const plan = await inspect();
	assert.deepEqual(plan.config.fragmentAliases, {
		'query.md#countdistinct': '#count',
		'query.md#sdkstore': '#store-type'
	});
	assert.equal(plan.errors.length, 3);
	assert.deepEqual(
		plan.notes.filter((note) => note.includes('autogenerated')),
		[
			'config.md contains an autogenerated section marker. Check the generated Markdown for missing headings.'
		]
	);
});

test('import detects missing generated TypeDoc references from published guide URLs', async (t) => {
	const { inspect, run } = await importFixture(t, {
		'docs/package.json': '{"devDependencies":{"typedoc-vitepress-theme":"1.0.0"}}',
		'docs/guide/intro.md': '# Intro\n\n[Options](../api/type-aliases/Options.md)',
		'docs/guide/setup.md': '# Setup',
		'docs/index.md': [
			'# Start',
			'[Intro](https://docs.example.org/manual/guide/intro.html#hello)',
			'[Setup](https://docs.example.org/manual/guide/setup.html)',
			'[Other](https://elsewhere.example.org/index.html)',
			'[Options](/api/type-aliases/Options.md)',
			'[Load](api/interfaces/Client.md#load-) [Save](api/interfaces/Client.md#save-)',
			'[Existing](api/functions/read.md#read)'
		].join('\n\n'),
		'docs/api/functions/read.md': '# Read'
	});
	const initial = await inspect('--guide');
	assert.equal(initial.errors.length, 4);
	assert.equal(initial.config.externalLinks, undefined);
	const [options, load, save] = initial.externalLinkSuggestions;
	assert.equal(options.pattern, 'api/type-aliases/Options.md');
	assert.equal(options.occurrences, 2);
	assert.match(options.evidence, /2 matching HTTPS/);
	assert.equal(load.pattern, 'api/interfaces/Client.md#load-');
	assert.equal(save.pattern, 'api/interfaces/Client.md#save-');
	const selected = initial.repairSuggestions.find(({ from }) => from === options.pattern);
	const partial = await inspect('--accept-repair', selected.id);
	assert.equal(partial.errors.length, 2);
	assert.deepEqual(partial.config.externalLinks, { [options.pattern]: options.url });
	const accepted = await inspect('--accept-external-links', '--write');
	assert.deepEqual(accepted.config.externalLinks, {
		'api/type-aliases/Options.md': 'https://docs.example.org/manual/api/type-aliases/Options.html',
		'api/interfaces/Client.md#load-':
			'https://docs.example.org/manual/api/interfaces/Client.html#load-',
		'api/interfaces/Client.md#save-':
			'https://docs.example.org/manual/api/interfaces/Client.html#save-'
	});
	assert.deepEqual(accepted.errors, []);
	assert.match((await run('check')).stdout, /Checked 4/);
});

test('hosted API proposals require consistent site evidence and ignore unsafe or local targets', async (t) => {
	const references = [
		'# Manual',
		'[Intro](https://docs.example.org/guide/intro#one)',
		'[Again](https://docs.example.org/guide/intro#two)',
		'![Not a link](https://docs.example.org/guide/setup)',
		'```md\n[Example](https://docs.example.org/guide/setup)\n```',
		'[Client](api/classes/Client.md#connect)',
		'[Draft](api/classes/Private.md) [Skipped](api/classes/Skipped.md)',
		'[Query](api/classes/Client.md?token=private#read)',
		'[Escaped](api/classes/Client.md#load%2D)',
		'[Hidden](api/classes/.private.md) [Path](api/../api/classes/Other.md)',
		'[Link](api/interfaces/Linked.md) [Outside](../api/classes/Outside.md)',
		'[Guide](api/setup.md) ![Image](api/functions/image.md)'
	].join('\n\n');
	const { cwd, inspect } = await importFixture(t, {
		'docs/index.md': references,
		'docs/guide/intro.md': '# Intro',
		'docs/guide/setup.md': '# Setup',
		'docs/api/classes/Private.md':
			'---\ndraft: true\n---\n# Private\n\n[Setup](https://docs.example.org/guide/setup)',
		'docs/api/classes/Skipped.mdx': '# Skipped',
		'docs/package.json': '{"dependencies":{"typedoc-plugin-markdown":"1.0.0"}}',
		'other/Linked.md': '# Linked'
	});
	await fs.symlink(path.join(cwd, 'other'), path.join(cwd, 'docs/api/interfaces'), 'junction');
	assert.deepEqual((await inspect()).externalLinkSuggestions, []);
	const write = (extra) =>
		fs.writeFile(path.join(cwd, 'docs/index.md'), references + '\n\n' + extra);
	const setup = '[Setup](https://docs.example.org/guide/setup)';
	await write(setup + ' [Conflict](https://mirror.example.org/guide/setup)');
	assert.deepEqual((await inspect()).externalLinkSuggestions, []);
	await write(setup + ' [HTML](https://docs.example.org/guide/intro.html)');
	assert.deepEqual((await inspect()).externalLinkSuggestions, []);
	await write(setup);
	const plan = await inspect('--accept-external-links');
	assert.deepEqual(plan.config.externalLinks, {
		'api/classes/Client.md#connect': 'https://docs.example.org/api/classes/Client#connect'
	});
	assert.ok(plan.errors.length > 0);
	await fs.writeFile(
		path.join(cwd, 'docs/package.json'),
		'{"homepage":"https://other.example.org"}'
	);
	assert.deepEqual((await inspect()).externalLinkSuggestions, []);
});

test('hosted API detection respects package homepages and trailing slash deployments', async (t) => {
	const { cwd, inspect } = await importFixture(t, {
		'package.json': '{"homepage":"https://docs.example.org/"}',
		'docs/index.md': [
			'# Manual',
			'[Intro](https://docs.example.org/v2/intro/)',
			'[Setup](https://docs.example.org/v2/setup/)',
			'[Client](reference/@tools/sdk/classes/Client.mdx#open)'
		].join('\n\n'),
		'docs/intro.md': '# Intro',
		'docs/setup.md': '# Setup'
	});
	const plan = await inspect('--accept-external-links');
	assert.deepEqual(plan.config.externalLinks, {
		'reference/@tools/sdk/classes/Client.mdx#open':
			'https://docs.example.org/v2/reference/@tools/sdk/classes/Client/#open'
	});
	assert.deepEqual(plan.errors, []);
	await fs.writeFile(
		path.join(cwd, 'docs/package.json'),
		'{"homepage":"https://other.example.org","devDependencies":{"typedoc":"1"}}'
	);
	assert.deepEqual((await inspect()).externalLinkSuggestions, []);
});

test('API verification checks one page per symbol and keeps review separate from acceptance', async (t) => {
	const { cwd } = await importFixture(t, {
		'docs/typedoc.json': '{}',
		'docs/a.md': '# A',
		'docs/b.md': '# B',
		'docs/index.md': [
			'# Manual',
			'[A](https://docs.example.org/a.html) [B](https://docs.example.org/b.html)',
			'[Client](api/classes/Client.md) [Open](api/classes/Client.md#open-)',
			'[Wrong case](api/classes/Client.md#Open-) [Missing](api/classes/Client.md#missing)',
			'[Close](api/classes/Client.md#close) [Other](api/classes/Other.md)',
			'[Docs](https://another.example.org/docs/install) [Install](docs/install)'
		].join('\n\n'),
		'mock.mjs': `
			import { appendFileSync } from 'node:fs';
			globalThis.fetch = async (url, options) => {
				appendFileSync('requests', [url, options.redirect, options.credentials].join(' ') + '\\n');
				if (url.pathname === '/api/classes/Client.html')
					return new Response(null, {status: 301, headers: {location: 'client'}});
				const html = '<title>_Client&lt;T&gt; | Docs</title><h2 id="open-">Open</h2>' +
					'<a name="close"></a><!-- <i id="missing"> -->' +
					'<script>const text = "<i id=missing>"</script><template><i id="missing"></i></template>';
				return new Response(html, {headers: {'content-type':'text/html; charset=utf-8'}});
			};
		`
	});
	const run = async (...args) => {
		const { stdout } = await execFileAsync(
			process.execPath,
			['--import', './mock.mjs', createSiteScript, 'import', '--json', ...args],
			{ cwd }
		);
		return JSON.parse(stdout);
	};
	const requests = path.join(cwd, 'requests');
	const offline = await run('--accept-external-links');
	assert.equal(offline.externalLinkSuggestions.length, 7);
	assert.ok(offline.notes.some((note) => note.includes('--verify-api https://docs.example.org')));
	const mismatch = await run('--verify-api', 'https://other.example.org');
	assert.deepEqual(
		mismatch.externalLinkSuggestions.map(({ pattern }) => pattern),
		['docs/install']
	);
	assert.equal(await exists(requests), false);
	const verify = ['--verify-api', 'https://docs.example.org'];
	const plan = await run(...verify, '--guide');
	assert.equal(plan.config.externalLinks, undefined);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	assert.deepEqual((await fs.readFile(requests, 'utf8')).trim().split('\n').sort(), [
		'https://docs.example.org/api/classes/Client.html manual omit',
		'https://docs.example.org/api/classes/Other.html manual omit',
		'https://docs.example.org/api/classes/client manual omit'
	]);
	assert.equal(plan.externalLinkSuggestions.filter((item) => item.verified).length, 3);
	const open = plan.repairSuggestions.find(({ from }) => from.endsWith('#open-'));
	const selected = await run(...verify, '--accept-repair', open.id);
	assert.deepEqual(selected.config.externalLinks, {
		'api/classes/Client.md#open-': 'https://docs.example.org/api/classes/client#open-'
	});
	const accepted = await run(...verify, '--accept-external-links', '--write');
	assert.deepEqual(accepted.config.externalLinks, {
		'api/classes/Client.md': 'https://docs.example.org/api/classes/client',
		'api/classes/Client.md#open-': 'https://docs.example.org/api/classes/client#open-',
		'api/classes/Client.md#close': 'https://docs.example.org/api/classes/client#close',
		'docs/install': 'https://another.example.org/docs/install'
	});
	assert.equal(accepted.errors.length, 3);
	assert.equal(accepted.written, 'markstatic.config.js');
});

test('API verification rejects unsafe redirects and unconfirmed responses', async (t) => {
	const { apiReview } = await import('../scripts/verify-api.mjs');
	const site = 'https://docs.example.org';
	for (const url of [
		'',
		'http://example.org',
		'https://user@docs.example.org',
		site + ':8443',
		site + '/api',
		site + '?query',
		site + '#hash'
	])
		assert.throws(() => apiReview(url), /single HTTPS origin/);
	const responses = {
		Cross: '//elsewhere.example.org/api/classes/Cross',
		Login: '/login',
		Query: '/api/classes/Query?token=private',
		Downgrade: 'http://docs.example.org/api/classes/Downgrade',
		Credentials: 'https://user@docs.example.org/api/classes/Credentials',
		Offline: () => {
			throw new Error('offline');
		},
		TooLarge: () => html('<title>TooLarge</title>' + 'a'.repeat(2 * 1024 * 1024)),
		SoftError: () => html('<title>SoftError | 404</title>'),
		NotHtml: () => new globalThis.Response('<title>NotHtml</title>'),
		NotFound: () => html('<title>NotFound</title>', 404),
		Good: () => html('<h1>Function <code>Good()</code></h1>')
	};
	const html = (body, status = 200) =>
		new globalThis.Response(body, { status, headers: { 'content-type': 'text/html' } });
	const urls = Object.keys(responses).map((symbol) => ({
		url: site + '/api/classes/' + symbol + '.html',
		example: { file: 'api/classes/' + symbol + '.md' },
		hostedApi: true
	}));
	const calls = [];
	t.mock.method(globalThis, 'fetch', async (url) => {
		calls.push(url.href);
		const result = responses[url.pathname.split('/').pop().split('.')[0]];
		if (typeof result === 'function') return result();
		return new globalThis.Response(null, { status: 302, headers: { location: result } });
	});
	const review = apiReview(site);
	const checked = await review(urls, new Set());
	assert.deepEqual(
		checked.map((item) => item.url),
		[site + '/api/classes/Good.html']
	);
	assert.deepEqual(await review(urls, new Set()), checked);
	assert.deepEqual(calls.sort(), urls.map((item) => item.url).sort());
	calls.length = 0;
	const notes = new Set();
	const many = Array.from({ length: 42 }, (_, i) => ({
		...urls.at(-1),
		url: site + '/v' + i + '/api/classes/Good.html'
	}));
	assert.equal((await apiReview(site)(many, notes)).length, 32);
	assert.equal(calls.length, 32);
	assert.ok([...notes].some((note) => note.includes('limited to 32')));
});

test('import previews companion sites, rechecks accepted mappings and never forwards by default', async (t) => {
	const { cwd, run, inspect } = await importFixture(t, {
		'package.json': '{"homepage":"https://docs.example.org/","type":"module"}',
		'docs/index.md': [
			'# Start',
			'[Tools](/tools) [Install](/tools/install?lang=de#setup) [API](/tools/api/)',
			'[More](/tools/api/#options) [Local](/tools/old) [Broken](other.md)'
		].join('\n\n'),
		'docs/current.md': '---\nredirect_from: /tools/old\n---\n# Current'
	});
	const plan = await inspect();
	assert.equal(plan.config.externalLinks, undefined);
	assert.equal(plan.errors.length, 5);
	assert.equal(plan.externalLinkSuggestions.length, 1);
	const [suggestion] = plan.externalLinkSuggestions;
	assert.equal(suggestion.pattern, 'tools/*');
	assert.equal(suggestion.url, 'https://docs.example.org/tools/');
	assert.equal(suggestion.occurrences, 4);
	assert.match(suggestion.evidence, /package\.json/);
	assert.deepEqual(suggestion.example, { source: 'index.md', file: 'tools' });
	const { stdout } = await run('import');
	assert.match(stdout, /tools\/\* → https:\/\/docs.example.org\/tools\/ \(4 links\)/);
	assert.match(stdout, /--accept-external-links/);
	const accepted = await inspect('--accept-external-links', '--dry-run');
	assert.deepEqual(accepted.config.externalLinks, { 'tools/*': 'https://docs.example.org/tools/' });
	assert.deepEqual(accepted.errors, ['index.md: link target not found: other.md']);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	const saved = await inspect('--write');
	assert.equal(saved.config.externalLinks, undefined);
	assert.deepEqual(saved.errors, plan.errors);
	assert.doesNotMatch(await fs.readFile(path.join(cwd, saved.written), 'utf8'), /externalLinks/);
	await assert.rejects(run('check'), /tools\/install/);
	await assert.rejects(
		run('import', '--accept-external-links', '--write'),
		/Refusing to overwrite/
	);
});

test('import infers an HTTPS directory from distinct published paths and keeps isolated matches exact', async (t) => {
	const { cwd, inspect, run } = await importFixture(t, {
		'package.json': '{"type":"commonjs","homepage":"https://project.example.org"}',
		'docs/index.md': [
			'# Index',
			'[Old](https://project.example.org/manual/api/model.html#old)',
			'[Other](https://project.example.org/manual/api/query.html)',
			'[Tour](https://standalone.example.org/v1/tour/index.html)',
			'[Hosted intro](https://example.org/books/intro/) [Intro](books/intro/)',
			'[API](api/model.html#one) [Tour](tour/index.html)'
		].join('\n\n'),
		'docs/guide/start.md': [
			'# Start',
			'[Model](../api/model.html#two) [Query](../api/query.html) [New](../api/update.html)',
			'[Tour](../tour/index.html)'
		].join('\n\n')
	});
	const saved = await inspect('--accept-external-links', '--write');
	assert.deepEqual(saved.config.externalLinks, {
		'api/*': 'https://project.example.org/manual/api/',
		'tour/index.html': 'https://standalone.example.org/v1/tour/index.html',
		'books/intro': 'https://example.org/books/intro/'
	});
	assert.deepEqual(
		saved.externalLinkSuggestions.map((s) => s.occurrences),
		[4, 2, 1]
	);
	assert.match(saved.externalLinkSuggestions[0].evidence, /2 matching HTTPS paths/);
	assert.deepEqual([...saved.errors, ...saved.warnings], []);
	assert.match(await fs.readFile(path.join(cwd, saved.written), 'utf8'), /^module.exports/);
	assert.match((await run('check')).stdout, /Checked 2/);
});

test('import declines ambiguous, unsafe or local groups and ignores unpublished link evidence', async (t) => {
	const { cwd, inspect } = await importFixture(t, {
		'package.json': '{"homepage":"https://docs.example.org","repository":"team/repo"}',
		'docs/index.md': [
			'# Start',
			'[One](/ambiguous/one) [Two](/ambiguous/two)',
			'[A](https://a.example.org/ambiguous/one) [B](https://b.example.org/ambiguous/two)',
			'[Local](local/intro.md#missing) [One](/local/one) [Two](/local/two)',
			'[Same](/same/page#a) [Again](/same/page#b)',
			'[Raw](/raw/one.md) [Other](/raw/two.mdx)',
			'[One](/unsafe/one) [Two](/unsafe/two) [Hidden](/unsafe/.private)',
			'[One](/escape/one) [Two](/escape/two) [Traversal](/other/%2e%2e/escape/three)',
			'[Link](/assets/one) [File](/assets/other.pdf) ![Image](/assets/two)',
			'[One](/linked/one) [Two](/linked/two)',
			'[Script](/examples/script.js) [One](/examples/one) [Two](/examples/two)',
			'[Missing](api/model.html) [Other](api/query.html)',
			'[Known](https://good.example.org/api/model.html)',
			'[Insecure](http://good.example.org/api/query.html)',
			'[Credentials](https://secret@good.example.org/api/query.html)',
			'![Not a page](https://good.example.org/api/query.html)',
			'```md\n[Sample](https://good.example.org/api/query.html)\n```'
		].join('\n\n'),
		'docs/local/intro.md': '# Introduction',
		'docs/draft.md':
			'---\ndraft: true\n---\n# Draft\n\n[Link](https://good.example.org/api/query.html)',
		'examples/script.js': 'throw new Error("never execute")',
		'elsewhere/index.md': '# Unrelated'
	});
	await fs.symlink(path.join(cwd, 'elsewhere'), path.join(cwd, 'docs/linked'), 'junction');
	const plan = await inspect('--accept-external-links');
	assert.deepEqual(plan.externalLinkSuggestions, []);
	assert.equal(plan.config.externalLinks, undefined);
	assert.deepEqual(plan.config.repositoryLinks, { 'examples/script.js': 'examples/script.js' });
	assert.doesNotMatch(JSON.stringify(plan), /secret/);
	assert.match(plan.errors.join(' '), /heading link target not found/);
});

test('import requires an unambiguous HTTPS site root for homepage suggestions', async (t) => {
	const { cwd, inspect } = await importFixture(t, {
		'docs/index.md': '# Start\n\n[One](/tools/one) [Two](/tools/two)'
	});
	for (const homepage of [
		'http://example.org',
		'https://secret@example.org',
		'https://github.com/team/repo'
	]) {
		await fs.writeFile(path.join(cwd, 'package.json'), JSON.stringify({ homepage }));
		assert.deepEqual((await inspect()).externalLinkSuggestions, []);
	}
	await fs.writeFile(path.join(cwd, 'package.json'), '{"homepage":"https://project.example.org"}');
	await fs.writeFile(
		path.join(cwd, 'docs/package.json'),
		'{"homepage":"https://other.example.org"}'
	);
	assert.deepEqual((await inspect()).externalLinkSuggestions, []);
});

test('explicit folders resolve competing layouts and MDX stays opt-in', async (t) => {
	const { cwd, run, inspect } = await importFixture(t, {
		'package.json':
			'{"type":"module","repository":{"url":"github:team/repo","directory":"modules/cli"}}',
		'src/content/docs/index.mdx': '# Start',
		'documentation/index.md': '# Manual',
		'documentation/extra.mdx': '# Extra',
		'documentation/.cache/private.mdx': '# Private',
		'documentation/node_modules/x/index.mdx': '# Dependency'
	});
	await assert.rejects(run('import'), /Multiple documentation directories/);
	await assert.rejects(run('check'), /Multiple documentation directories/);
	const plan = await inspect('documentation');
	assert.equal(plan.mdxFiles, 1);
	assert.equal(plan.pages, 1);
	assert.equal(plan.config.site.repositoryPath, 'modules/cli/documentation');
	assert.match(plan.notes.join(' '), /--static-mdx/);
	await assert.rejects(run('import', 'src/content/docs'), /--static-mdx/);
	const saved = await inspect('src/content/docs', '--static-mdx', '--write');
	assert.equal(saved.config.staticMdx, true);
	assert.equal(saved.written, 'markstatic.config.js');
	assert.match((await run('check')).stdout, /Checked 1/);
	assert.match(await fs.readFile(path.join(cwd, saved.written), 'utf8'), /^export default /);
});

test('lists component overrides and never overwrites an existing file', async (t) => {
	const cwd = await createFixture();
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	const { stdout } = await runCli(['override', '--list'], { cwd });
	for (const name of ['Header', 'Sidebar', 'SearchModal'])
		assert.ok(stdout.includes(name + '.svelte'));
	await assert.rejects(runCli(['override', '../unknown'], { cwd }), /Choose an override/);
	await runCli(['override', 'sidebar'], { cwd });
	const file = path.join(cwd, 'theme/components/Sidebar.svelte');
	assert.match(await fs.readFile(file, 'utf8'), /@render children/);
	await fs.writeFile(file, 'My sidebar');
	await assert.rejects(runCli(['override', 'sidebar'], { cwd }), /already exists/);
	assert.equal(await fs.readFile(file, 'utf8'), 'My sidebar');
});

test('migration accepts unmodified export styles and flags actual edits', async (t) => {
	const { cwd, run } = await importFixture(t, { 'docs/index.md': '# Manual' });
	await run('export', 'docs', '--out-dir', 'portable');
	const inspect = async () => (await run('migrate', 'portable', '--dry-run')).stdout;
	assert.doesNotMatch(await inspect(), /Review these customizations/);
	await fs.appendFile(path.join(cwd, 'portable/src/app.css'), '\nbody { --ms-link: #2456a6; }');
	await fs.writeFile(path.join(cwd, 'portable/src/lib/theme/custom.css'), 'body { color: red }');
	const edited = await inspect();
	assert.match(edited, /src\/app\.css/);
	assert.match(edited, /src\/lib\/theme\/custom\.css/);
});

test('migration inspection is read only and a failed install restores the standalone files', async (t) => {
	const cwd = await createFixture();
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	const root = path.join(cwd, 'standalone');
	await runCli([root, '--yes', '--no-install', '--no-git']);
	const read = (file) => fs.readFile(path.join(root, file), 'utf8');
	const original = await read('package.json');
	const lock = await read('pnpm-lock.yaml');
	await fs.writeFile(
		path.join(root, 'markstatic.config.js'),
		"throw new Error('Config executed during inspection')"
	);
	const { stdout } = await runCli(['migrate', root, '--dry-run']);
	assert.match(stdout, /Dry run/);
	assert.doesNotMatch(stdout, /Review these customizations/);
	assert.equal(await exists(path.join(root, '.mark-static-migration')), false);
	await fs.appendFile(path.join(root, 'vite.config.js'), '\n// Edited by user');
	await fs.unlink(path.join(root, 'src/routes/Header.svelte'));
	const plan = await runCli(['migrate', root]);
	assert.match(plan.stdout, /Header.svelte \(deleted\)/);
	assert.match(plan.stdout, /vite.config.js/);
	const pnpm = path.join(cwd, 'pnpm.cjs');
	await fs.writeFile(
		pnpm,
		`
		if (!process.argv.includes('--frozen-lockfile') && !process.argv.includes('--lockfile=false')) {
			require('node:fs').writeFileSync('pnpm-lock.yaml', 'partial');
			console.error('Test install failed');
			process.exitCode = 1;
		}
	`
	);
	const apply = () =>
		runCli(['migrate', root, '--apply', '--accept-customizations'], {
			env: { npm_execpath: pnpm }
		});
	await assert.rejects(apply(), /Test install failed/);
	assert.equal(await read('package.json'), original);
	assert.equal(await read('pnpm-lock.yaml'), lock);
	assert.equal(await exists(path.join(root, '.mark-static-migration')), false);
	await fs.unlink(path.join(root, 'pnpm-lock.yaml'));
	await assert.rejects(apply(), /Test install failed/);
	assert.equal(await exists(path.join(root, 'pnpm-lock.yaml')), false);
	assert.equal(await read('package.json'), original);
});

test('sets up individual providers without touching project files or conflicting workflows', async (t) => {
	const cwd = await createFixture();
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	const read = (file) => fs.readFile(path.join(cwd, file), 'utf8');
	const setup = (...args) => runCli(['setup', ...args], { cwd });
	const dir = "Team's handbook";
	await fs.mkdir(path.join(cwd, dir));
	const config = 'throw new Error("setup should never run the config")';
	await fs.writeFile(path.join(cwd, 'settings.mjs'), config);
	const before = await fs.readdir(cwd);
	const args = ['github-pages', dir, '--config', 'settings.mjs'];
	const { stdout } = await setup(...args, '--dry-run');
	assert.match(stdout, /Would create/);
	assert.match(stdout, /steps.pages.outputs.base_path/);
	assert.match(stdout, /actions\/deploy-pages@v5/);
	const { version } = JSON.parse(await fs.readFile(path.join(projectRoot, 'package.json'), 'utf8'));
	assert.ok(
		stdout.includes(
			`npx --yes mark-static@${version} build 'Team'\\''s handbook' --config settings.mjs`
		)
	);
	assert.deepEqual(await fs.readdir(cwd), before);
	await setup(...args);
	const workflow = await read('.github/workflows/deploy.yml');
	assert.ok(stdout.includes(workflow));
	assert.match((await setup(...args)).stdout, /Already configured/);
	await assert.rejects(setup(...args, '--base', '/change'), /Refusing to overwrite/);
	const conflict = await setup(...args, '--base', '/change', '--dry-run');
	assert.match(conflict.stdout, /Conflict at/);
	assert.match(conflict.stdout, /BASE_PATH: "\/change"/);
	await setup('netlify', dir, '--base', '/help', '--no-config');
	const toml = await read('netlify.toml');
	assert.match(toml, /publish = "build"/);
	assert.match(toml, /BASE_PATH='\/help'/);
	assert.match(toml, /--no-config/);
	await setup('vercel');
	const vercel = JSON.parse(await read('vercel.json'));
	assert.equal(vercel.framework, null);
	assert.equal(vercel.cleanUrls, true);
	assert.equal(vercel.outputDirectory, 'build');
	assert.equal(vercel.buildCommand, `npx --yes mark-static@${version} build`);
	assert.equal(await read('.github/workflows/deploy.yml'), workflow);
	assert.equal(await read('settings.mjs'), config);
	assert.equal(await exists(path.join(cwd, 'package.json')), false);
	assert.match((await setup('static')).stdout, /publish the build/);
});

test('deployment setup selects local tools and lockfiles without running unrelated app scripts', async (t) => {
	const cwd = await createFixture();
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	const pkg = {
		scripts: { build: 'run-unrelated-build' },
		devDependencies: { 'mark-static': '1.0.0' }
	};
	await fs.writeFile(path.join(cwd, 'package.json'), JSON.stringify(pkg));
	for (const [file, install, command] of [
		['package-lock.json', 'npm ci', 'npm exec --no -- mark-static build'],
		['pnpm-lock.yaml', 'pnpm install --frozen-lockfile', 'pnpm exec mark-static build'],
		['yarn.lock', 'yarn install --frozen-lockfile', 'yarn run mark-static build'],
		['bun.lock', 'bun install --frozen-lockfile', 'bun run mark-static build']
	]) {
		await fs.writeFile(path.join(cwd, file), '');
		const { stdout } = await runCli(
			['setup', 'github-pages', '--base', '/', '--no-config', '--dry-run'],
			{ cwd }
		);
		assert.ok(stdout.includes(install));
		assert.ok(stdout.includes(command + ' --no-config'));
		assert.match(stdout, /BASE_PATH: ""/);
		assert.doesNotMatch(stdout, /run-unrelated-build/);
		await fs.unlink(path.join(cwd, file));
	}
	await fs.writeFile(path.join(cwd, 'netlify.toml'), '# user configuration');
	await assert.rejects(runCli(['setup', 'netlify'], { cwd }), /Refusing to overwrite/);
	assert.equal(await fs.readFile(path.join(cwd, 'netlify.toml'), 'utf8'), '# user configuration');
	await fs.mkdir(path.join(cwd, 'other'));
	await fs.symlink(path.join(cwd, 'other'), path.join(cwd, '.github'), 'junction');
	await assert.rejects(runCli(['setup', 'github-pages'], { cwd }), /regular directory/);
	assert.deepEqual(await fs.readdir(path.join(cwd, 'other')), []);
	await assert.rejects(runCli(['setup', 'unknown'], { cwd }), /Choose a deployment target/);
	await assert.rejects(runCli(['setup', 'vercel', '..'], { cwd }), /inside the deployment project/);
	await assert.rejects(
		runCli(['setup', 'vercel', '--base', '/foo;echo'], { cwd }),
		/Expected a path/
	);
	assert.equal(await exists(path.join(cwd, 'vercel.json')), false);
});

test('standalone export preserves Markdown, referenced draft assets and settings without leaking other files', async (t) => {
	const cwd = await createFixture();
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	const write = (name, value) => fs.writeFile(path.join(cwd, name), value);
	const read = (name) => fs.readFile(path.join(cwd, 'exported', name), 'utf8');
	await fs.mkdir(path.join(cwd, 'notes/sub'), { recursive: true });
	await write('notes/README.md', '# Public\n\n![Picture](sub/image%20one.png)');
	await write('notes/sub/image one.png', 'asset');
	await write('notes/topic.md', '# Topic');
	await write('notes/extra.markdown', '# Extra article');
	await write(
		'notes/internal.markdown',
		'---\nprivate: true\ndraft: true\n---\n# OMIT_PRIVATE\n\n![Notes](restricted.jpg)'
	);
	await write('notes/unlisted.md', '---\nhidden: true\n---\n# OMIT_HIDDEN');
	await write('notes/pending.md', '---\npublished: false\n---\n# OMIT_PENDING');
	await write('notes/restricted.jpg', 'OMIT_IMAGE');
	await write(
		'notes/draft.md',
		'---\nslug: topic\ndraft: true\n---\n# Draft\n\n![Secret](private.jpg)'
	);
	await write('notes/private.jpg', 'private');
	await write('notes/other.txt', 'unrelated');
	await write('notes/.env', 'secret');
	await write('notes/.hidden.md', '# Invisible');
	await fs.symlink(path.join(cwd, 'notes'), path.join(cwd, 'notes/sub/link'), 'junction');
	await write(
		'site.mjs',
		`export default {
			site:{name:"Reader's Guide",language:'fr',basePath:'/demo'},
			content:{dir:'notes'},homepage:{useFirstPage:true},
			generatedDocs:{'internal.markdown':{append:'OMIT_GENERATED'}},
			sharedMarkdown:{'shared.md':{markdown:'OMIT_SNAPSHOT'}},
			fallbackTitles:{'unlisted.md':'OMIT_TITLE'}
		};`
	);
	await fs.mkdir(path.join(cwd, 'exported'));
	await runCli(
		[
			'export',
			'--out-dir',
			'exported',
			'--config',
			'site.mjs',
			'--theme',
			'forest',
			'--deploy',
			'netlify'
		],
		{ cwd }
	);
	assert.equal(await read('static/content/sub/image one.png'), 'asset');
	assert.equal(await read('static/content/private.jpg'), 'private');
	assert.match(await read('static/content/draft.md'), /Draft/);
	assert.match(await read('static/content/extra.markdown'), /Extra article/);
	assert.doesNotMatch(await read('src/lib/generated/content.js'), /Draft|Invisible|OMIT_/);
	for (const name of [
		'other.txt',
		'.env',
		'.hidden.md',
		'sub/link',
		'internal.markdown',
		'unlisted.md',
		'pending.md',
		'restricted.jpg'
	]) {
		assert.equal(await exists(path.join(cwd, 'exported/static/content', name)), false);
	}
	assert.match(await read('markstatic.config.js'), /Reader's Guide/);
	assert.doesNotMatch(await read('markstatic.config.js'), /OMIT_/);
	assert.match(await read('markstatic.config.js'), /static\/content/);
	assert.match(await read('markstatic.config.js'), /useFirstPage: true/);
	assert.match(await read('src/app.html'), /data-ms-theme="forest"/);
	assert.match(await read('netlify.toml'), /pnpm build/);
	assert.equal(await exists(path.join(cwd, 'exported/.github')), false);
	assert.equal(await fs.readFile(path.join(cwd, 'notes/.env'), 'utf8'), 'secret');
});

test('exports referenced external images and retains the original directory for source links', async (t) => {
	const cwd = await createFixture();
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	const write = (name, value) => fs.writeFile(path.join(cwd, name), value);
	const read = (name) => fs.readFile(path.join(cwd, 'exported', name), 'utf8');
	await fs.mkdir(path.join(cwd, 'notes/examples'), { recursive: true });
	await fs.mkdir(path.join(cwd, 'website/static/images'), { recursive: true });
	await write(
		'notes/README.md',
		'# Guide\n\n![Screen](/images/screen.png) [Example](examples/use.js)'
	);
	await write('notes/draft.md', '---\ndraft: true\n---\n# Draft\n\n![Draft](/images/draft.jpg)');
	await write('notes/examples/use.js', 'export default 1;');
	await write('notes/examples/unused.js', 'export default 0;');
	await write('website/static/images/screen.png', 'public');
	await write('website/static/images/draft.jpg', 'draft');
	await write('website/static/images/unused.png', 'unused');
	await write(
		'site.mjs',
		`export default {
		site: { repositoryUrl: 'https://github.com/acme/project' },
		content: { dir: 'notes' }, imageRoot: '../website/static'
	};`
	);
	const eject = (dest) => runCli(['eject', dest, '--config', 'site.mjs'], { cwd });
	await assert.rejects(eject('website/static/build'), /outside the source/);
	await eject('exported');
	assert.equal(await read('static/content/images/screen.png'), 'public');
	assert.equal(await read('static/content/images/draft.jpg'), 'draft');
	assert.equal(await read('static/content/examples/use.js'), 'export default 1;');
	for (const file of ['images/unused.png', 'examples/unused.js'])
		assert.equal(await exists(path.join(cwd, 'exported/static/content', file)), false);
	const config = await read('markstatic.config.js');
	assert.match(config, /repositoryPath: 'notes'/);
	assert.doesNotMatch(config, /imageRoot|website\/static/);
	await fs.rename(path.join(cwd, 'website'), path.join(cwd, 'archived'));
	const { stdout } = await runCli(['check'], { cwd: path.join(cwd, 'exported') });
	assert.match(stdout, /Checked 1 documentation pages/);
});

test('eject refuses overlapping and nonempty destinations and stages failures away from the source', async (t) => {
	const cwd = await createFixture();
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	await fs.mkdir(path.join(cwd, 'docs'));
	await fs.writeFile(path.join(cwd, 'docs/index.md'), '# Home\n\n[Bad](missing.md)');
	const eject = (...args) => runCli(['eject', ...args], { cwd });
	await assert.rejects(eject(), /eject <target>/);
	await assert.rejects(eject('.'), /not empty/);
	await assert.rejects(eject('docs/nested/export'), /outside the source/);
	await fs.symlink(path.join(cwd, 'docs'), path.join(cwd, 'linked'), 'junction');
	await assert.rejects(eject('linked/nested/export'), /outside the source/);
	await assert.rejects(eject('output', '--from', 'docs'), /link target not found/);
	assert.deepEqual((await fs.readdir(cwd)).sort(), ['docs', 'linked']);
	assert.deepEqual(await fs.readdir(path.join(cwd, 'docs')), ['index.md']);
});

test('import snapshots generated Markdown between matching lines and rechecks it after export', async (t) => {
	const marker = '<!-- AUTOGENERATED SETTINGS -->';
	const template =
		'# Command\r\n\r\nLocal edits\r\n\r\n## Settings\r\n\r\n' + marker + '\r\n\r\n## More\r\n';
	const { cwd, inspect, run } = await importFixture(t, {
		'docs/index.md': '# Manual\n\n[Mode](ref/cmd.md#mode)',
		'docs/ref/cmd.md': template,
		'published/ref/cmd.md':
			'# Old title\n\n## Settings\n\n### Mode\n\n[Home](../index.md)\n\n## More\n\nUnrelated changes'
	});
	assert.equal((await inspect()).errors.length, 1);
	const plan = await inspect('--generated-docs', 'published', '--write');
	assert.deepEqual(plan.errors, []);
	assert.deepEqual(plan.config.generatedDocs, {
		'ref/cmd.md': { blocks: { [marker]: '### Mode\n\n[Home](../index.md)' } }
	});
	assert.equal(plan.generatedRepairs.length, 1);
	assert.doesNotMatch(JSON.stringify(plan), /Old title|Unrelated changes/);
	await fs.rm(path.join(cwd, 'published'), { recursive: true });
	assert.match((await run('check')).stdout, /Checked 2/);
	await run('eject', 'exported');
	const manifest = await fs.readFile(
		path.join(cwd, 'exported/src/lib/generated/content.js'),
		'utf8'
	);
	assert.match(manifest, /Local edits/);
	assert.match(manifest, /"id": "mode"/);
	assert.equal(await fs.readFile(path.join(cwd, 'docs/ref/cmd.md'), 'utf8'), template);
	await fs.writeFile(path.join(cwd, 'docs/ref/cmd.md'), '# Changed\n\n~~~md\n' + marker + '\n~~~');
	await assert.rejects(run('check'), /invalid generated block/);
});

test('generated imports skip examples, symlinks, drafts and ambiguous boundaries and validate new links', async (t) => {
	const marker = '<!-- AUTO-GENERATED SETTINGS -->';
	const template = '# Settings\n\n' + marker + '\n\n## Next';
	const filled = template.replace(marker, '## Secret');
	const { cwd, inspect } = await importFixture(t, {
		'docs/index.md': '# Manual\n\n~~~md\n' + template + '\n~~~',
		'published/index.md': filled,
		'docs/ambiguous.md': template,
		'published/ambiguous.md': filled + '\n\n## Next',
		'docs/unready.md': template,
		'published/unready.md': '---\ndraft: true\n---\n' + filled,
		'docs/internal.markdown': template,
		'published/internal.markdown': '---\nprivate: true\n---\n' + filled,
		'docs/links.md': template,
		'published/links.md': template.replace(marker, '[Missing](missing.md)'),
		'docs/nested/item.md': template,
		'private/item.md': filled
	});
	await fs.symlink(path.join(cwd, 'private'), path.join(cwd, 'published/nested'), 'junction');
	const plan = await inspect('--generated-docs', 'published');
	assert.deepEqual(Object.keys(plan.config.generatedDocs), ['links.md']);
	assert.doesNotMatch(JSON.stringify(plan), /Secret/);
	assert.deepEqual(plan.errors, ['links.md: link target not found: missing.md']);
	assert.match(plan.notes.join(' '), /uniquely match/);
});

test('generated CLI definitions require matching flag, section, label and config owner', async (t) => {
	const option = (name, flag = name) =>
		'### diff.' +
		name +
		'\n\n- **CLI:** `--diff.' +
		flag +
		'`\n- **Config:** [diff.' +
		name +
		'](/config/diff#diff-' +
		name +
		')\n\nHelp for ' +
		name;
	const { inspect, run } = await importFixture(t, {
		'docs/guide/cli-generated.md': [
			'# Flags',
			option('active'),
			option('count'),
			option('bad', 'other'),
			option('twice'),
			option('twice')
		].join('\n\n'),
		'docs/config/diff.md': '# diff\n\n## count'
	});
	const plan = await inspect();
	assert.deepEqual(
		plan.generatedRepairs.map((item) => item.marker),
		['#diff-active']
	);
	assert.match(plan.config.generatedDocs['config/diff.md'].append, /Help for active/);
	assert.equal(plan.config.fragmentAliases['config/diff.md#diff-count'], '#count');
	assert.equal(plan.errors.length, 3);
	await run('import', '--write');
	await assert.rejects(run('check'), /diff-bad/);
});

test('import builds static component indexes from published pages and plain descriptions', async (t) => {
	const { cwd, inspect, run } = await importFixture(t, {
		'docs/index.md': '# Start\n\n[API](/api/#data-api) [Demo](/examples/#modal)',
		'docs/api/index.md':
			'---\ntitle: API\n---\n<script setup>\nthrow Error()\n</script>\n\n<ApiIndex />',
		'docs/api/data.md': '# Data API: Records',
		'docs/api/secret.md': '---\ndraft: true\n---\n# Data API: Private',
		'docs/examples/_index.md':
			'---\ntitle: Examples\n---\n<ClientOnly>\n  <ExampleRepl />\n</ClientOnly>',
		'docs/examples/src/modal/description.txt':
			'Open a dialog [see](bad.md) <script>alert(1)</script>',
		'outside/description.txt': 'TOP SECRET'
	});
	await fs.symlink(
		path.join(cwd, 'outside'),
		path.join(cwd, 'docs/examples/src/private'),
		'junction'
	);
	const plan = await inspect('--write');
	assert.deepEqual(plan.errors, []);
	assert.equal(plan.generatedRepairs.length, 2);
	assert.ok(plan.config.generatedDocs['examples/_index.md']);
	assert.doesNotMatch(JSON.stringify(plan), /Private|TOP SECRET|throw Error/);
	assert.match((await run('check')).stdout, /Checked 4/);
});

test('import prefers declared hash redirects and local archived headings to remote release suggestions', async (t) => {
	const { inspect, run } = await importFixture(t, {
		'docs/guide/features.md': [
			'# Features',
			'## New',
			'<script setup>\nconst hashRedirects = new Map([\n  ["#old", "#new"],\n])\nthrow Error("never execute")\n</script>'
		].join('\n\n'),
		'docs/guide/migration.md': '# Migration\n\n## Current',
		'docs/v3/guide/migration.md': '# Earlier\n\n## Local\n\n## Current',
		'docs/index.md':
			'# Docs\n\n[A](https://v1.tool.dev/guide/migration.html) [B](https://v2.tool.dev/guide/migration)',
		'docs/blog/announcing-tool3.md':
			'# Tool 3.0 is out\n\n[Old](/guide/features#old) [Same](/guide/migration#current) [Local](/guide/migration#local) [Moved](/guide/migration#old-flag)'
	});
	const preview = await inspect();
	assert.deepEqual(preview.config.fragmentAliases, {
		'guide/features.md#old': '#new',
		'guide/migration.md#local': 'v3/guide/migration.md#local'
	});
	assert.equal(preview.errors.length, 1);
	assert.equal(preview.config.externalLinks, undefined);
	assert.equal(preview.externalLinkSuggestions.length, 1);
	const plan = await inspect('--accept-external-links', '--write');
	assert.deepEqual(plan.config.externalLinks, {
		'guide/migration#old-flag': 'https://v3.tool.dev/guide/migration#old-flag'
	});
	assert.deepEqual(plan.errors, []);
	assert.match((await run('check')).stdout, /Checked 5/);
});

test('import declines conflicting releases, incomplete archive evidence and nonliteral redirects', async (t) => {
	const { inspect } = await importFixture(t, {
		'docs/guide/migration.md': [
			'# Migration',
			'## New',
			'## Other',
			'~~~html\n<script setup>\nconst hashRedirects = new Map([["#example","#new"]])\n</script>\n~~~',
			'<script setup>\nconst hashRedirects = new Map([["#bad","#new"],["#bad","#other"],["#gone","#missing"]])\n</script>'
		].join('\n\n'),
		'docs/blog/announcing-tool2.md':
			'# Tool 2.0\n\n[Old](/guide/migration#flag) [Query](/guide/migration?secret=1#test)',
		'docs/blog/announcing-tool3.md': '# Tool 3.0\n\n[Old](/guide/migration#flag)',
		'docs/blog/announcing-tool4.md': '# Tool 5.0\n\n[Other](/guide/migration#misnamed)',
		'docs/index.md':
			'# Start\n\n[A](https://v1.tool.dev/guide/migration) [B](https://v2.tool.dev/guide/migration) [X](guide/migration.md#example) [Y](guide/migration.md#bad) [Z](guide/migration.md#gone)\n\n[V1](https://tool.dev/docs/1.x/) [V2](https://other.dev/docs/2.x/) [V3](/docs/3.x/page.html#help)'
	});
	const plan = await inspect('--accept-external-links');
	assert.deepEqual(plan.externalLinkSuggestions, []);
	assert.deepEqual(plan.headingRepairs, []);
	assert.equal(plan.errors.length, 8);
});

test('import repairs headings on the canonical target of a cross-directory link', async (t) => {
	const source = '# Start\n\n[Retry](options?mode=all#retry-delay) [Render](@render)';
	const { cwd, inspect, run } = await importFixture(t, {
		'docs/guide/start.md': source,
		'docs/api/01-options.md': '# Options\n\n## Retry\n\n### Delay {#wait}',
		'docs/syntax/02-@render.md': '# Render'
	});
	const plan = await inspect('--write');
	assert.deepEqual(plan.config.fragmentAliases, { 'api/01-options.md#retry-delay': '#wait' });
	assert.deepEqual([...plan.errors, ...plan.warnings, ...plan.externalLinkSuggestions], []);
	assert.match((await run('check')).stdout, /Checked 3/);
	assert.equal(await fs.readFile(path.join(cwd, 'docs/guide/start.md'), 'utf8'), source);
});

test('standalone exports retain recovered images for both published pages and drafts', async (t) => {
	const home = '# Home\n\n![Screen](/old/images/guide.webp)';
	const draft =
		'---\ndraft: true\n---\n# Draft\n\n<img src="/old/images/draft.png" alt="Draft">\n\n![Local](/local.png)';
	const { cwd, run } = await importFixture(t, {
		'docs/index.md': home,
		'docs/draft.md': draft,
		'docs/images/guide.webp': 'screen',
		'docs/public/local.png': 'local',
		'docs/images/draft.png': 'draft',
		'docs/images/unused.png': 'unused'
	});
	await run('export', '--out-dir', 'exported');
	const content = path.join(cwd, 'exported/static/content');
	assert.equal(await fs.readFile(path.join(content, 'index.md'), 'utf8'), home);
	assert.equal(await fs.readFile(path.join(content, 'draft.md'), 'utf8'), draft);
	assert.equal(await fs.readFile(path.join(content, 'images/guide.webp'), 'utf8'), 'screen');
	assert.equal(await fs.readFile(path.join(content, 'local.png'), 'utf8'), 'local');
	assert.equal(await fs.readFile(path.join(content, 'images/draft.png'), 'utf8'), 'draft');
	assert.equal(await exists(path.join(content, 'images/unused.png')), false);
	assert.match(
		(await run('check', content, '--include-drafts', '--no-config')).stdout,
		/Checked 2/
	);
});

test('import, check and export recover local landing links and images without saved repairs', async (t) => {
	const home = '# Home\n\n<img src="../../logo.png" alt="Logo">';
	const topic =
		'# Start\n\n[Introduction](index.md)\n\n[CI][checks]\n\n[checks]: ci/index.md#setup';
	const { cwd, inspect, run } = await importFixture(t, {
		'docs/README.md': home,
		'docs/usage.md': topic,
		'docs/ci/README.md': '# Setup',
		'docs/logo.png': 'local',
		'docs/unused.png': 'private',
		'docs/draft/index.md': '---\ndraft: true\n---\n# Draft\n\n![Draft](../../draft.png)',
		'docs/draft/draft.png': 'draft'
	});
	const plan = await inspect('--write');
	assert.deepEqual([...plan.errors, ...plan.warnings, ...plan.unresolvedLinks], []);
	assert.deepEqual(plan.appliedRepairs, []);
	assert.equal(plan.config.linkRepairs, undefined);
	assert.equal(plan.config.imageRoot, undefined);
	assert.match((await run('check')).stdout, /Checked 3/);
	await run('export', '--out-dir', 'exported');
	const content = path.join(cwd, 'exported/static/content');
	assert.equal(await fs.readFile(path.join(content, 'README.md'), 'utf8'), home);
	assert.equal(await fs.readFile(path.join(content, 'usage.md'), 'utf8'), topic);
	assert.equal(await fs.readFile(path.join(content, 'logo.png'), 'utf8'), 'local');
	assert.equal(await fs.readFile(path.join(content, 'draft/draft.png'), 'utf8'), 'draft');
	assert.equal(await exists(path.join(content, 'unused.png')), false);
});

test('import resolves directory URLs locally before proposing hosted links or repository paths', async (t) => {
	const { inspect, run } = await importFixture(t, {
		'package.json': '{"repository":"acme/manual"}',
		'documentation/_index.md': [
			'# Manual',
			'[Guide](guide/index.html#setup) [API](/documentation/api/index/) [Page](/api/client/)',
			'[Hosted](https://example.org/api/client/) [Hosted guide](https://example.org/guide/index.html)'
		].join('\n\n'),
		'documentation/guide/README.md': '# Setup\n\n[Home](/documentation/#manual)',
		'documentation/api/_index.md': '# API\n\n[Home](/docs/)',
		'documentation/api/client.md': '# Client\n\n[Back](./index.html#api)'
	});
	const plan = await inspect('--write', '--accept-external-links');
	assert.deepEqual([...plan.errors, ...plan.warnings], []);
	assert.deepEqual(plan.externalLinkSuggestions, []);
	assert.equal(plan.config.repositoryLinks, undefined);
	assert.equal(plan.config.redirects, undefined);
	assert.match((await run('check')).stdout, /Checked 4/);
});

test('import checks versioned filenames and explicit index permalinks with fragments', async (t) => {
	const { inspect, run } = await importFixture(t, {
		'docs/index.md':
			'# Start\n\n[Browse](rules/#security) [Old](use/migrate-to-1.0.0?tab=all#changes)',
		'docs/use/migrate-to-1.0.0.md': '# Migrating\n\n## Changes',
		'docs/pages/rules.md': '---\npermalink: /rules/index.html\n---\n# Catalog\n\n## Security'
	});
	const plan = await inspect('--write');
	assert.deepEqual(plan.config.redirects, { '/rules': 'pages/rules.md' });
	assert.deepEqual(plan.errors, []);
	assert.match((await run('check')).stdout, /Checked 3/);
});

test('generated and historical links use exact mappings only with corroborated HTTPS destinations', async (t) => {
	const { inspect, run } = await importFixture(t, {
		'package.json':
			'{"name":"@tool/docs","homepage":"https://tool.dev","version":"4.2.0","repository":"team/tool"}',
		'README.md': '# Tool\n\n[Changelog](https://github.com/team/tool/releases)',
		'docs/index.md': [
			'# Manual',
			'[Start](https://tool.dev/docs/v2/guide/start) [Usage](https://tool.dev/docs/v2/guide/usage)',
			'[Local](https://tool.dev/guide/start.html) [Other](https://tool.dev/guide/usage.html)',
			'[Auth](/guide/options#auth) [Changelog](CHANGELOG.md)',
			'[One](https://tool.dev/docs/1.x/) [Two](https://tool.dev/docs/2.x/)',
			'[Earlier](/docs/3.x/api.html#parse) [parse](api/@tool/parser/interfaces/Settings.html#parse-)'
		].join('\n\n'),
		'docs/guide/start.md': '# Start',
		'docs/guide/usage.md': '# Usage',
		'docs/guide/options.md': '# Options\n\n<!-- AUTOGENERATED FLAGS -->'
	});
	const preview = await inspect();
	assert.equal(preview.errors.length, 4);
	assert.equal(preview.config.externalLinks, undefined);
	const plan = await inspect('--accept-external-links', '--write');
	assert.deepEqual(plan.config.externalLinks, {
		'guide/options#auth': 'https://tool.dev/docs/v4/guide/options#auth',
		'CHANGELOG.md': 'https://github.com/team/tool/releases',
		'docs/3.x/api.html#parse': 'https://tool.dev/docs/3.x/api.html#parse',
		'api/@tool/parser/interfaces/Settings.html#parse-':
			'https://tool.dev/api/@tool/parser/interfaces/Settings.html#parse-'
	});
	assert.match((await run('check')).stdout, /Checked 4/);
});

test('import reconstructs typed collection indexes and referenced reading lists from public metadata', async (t) => {
	const { inspect, run } = await importFixture(t, {
		'docs/index.md': '# Manual\n\n[Rules > Possible Problems](/rules/#possible-problems)',
		'docs/pages/rules.md':
			'---\ntitle: Rules\npermalink: /rules/index.html\n---\n{% from "other" import helper %}\n\n{%- for type, content in rules.types -%}\n\n{{ helper(content) }}\n\n{%- endfor -%}',
		'docs/rules/quotes.md':
			'---\ntitle: Quotes\nrule_type: problem\nfurther_reading:\n- https://docs.example.org/read\n---\n[Reference](#further-reading)',
		'docs/rules/old.md': '# Retired',
		'docs/rules/hidden.md': '---\ndraft: true\nrule_type: problem\n---\n# Hidden'
	});
	const plan = await inspect('--write');
	assert.deepEqual(plan.errors, []);
	const index = plan.config.generatedDocs['pages/rules.md'].collection.markdown;
	assert.match(index, /## Possible Problems/);
	assert.match(index, /\.\.\/rules\/quotes.md/);
	assert.match(index, /Retired/);
	assert.doesNotMatch(index, /Hidden|helper/);
	assert.match(
		plan.config.generatedDocs['rules/quotes.md'].append,
		/https:\/\/docs.example.org\/read/
	);
	assert.match((await run('check')).stdout, /Checked 4/);
});

test('import refuses mismatched releases and keeps sensitive URLs out of generated references', async (t) => {
	const { inspect, cwd } = await importFixture(t, {
		'package.json': '{"name":"@team/guide","version":"2.2.0"}',
		'docs/index.md':
			'---\nfurther_reading: ["https://private@example.org/x", "https://example.org/doc?secret=1"]\n---\n# Index\n\n[See](#further-reading)\n\n<!-- AUTOGENERATED SETTINGS -->\n\n## More',
		'published/package.json': '{"name":"@team/guide","version":"2.1.0"}',
		'published/index.md': '# Index\n\n## Settings\n\n## More'
	});
	await assert.rejects(
		inspect('--generated-docs', 'published', '--write'),
		/same release of @team\/guide/
	);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	const plan = await inspect();
	assert.doesNotMatch(JSON.stringify(plan), /private@|secret=/);
	assert.equal(plan.warnings.length, 1);
});

test('a trailing generation marker requires a matching file prefix and keeps links checked', async (t) => {
	const { inspect } = await importFixture(t, {
		'docs/index.md': '# Manual\n\n[Good](options.md#cache) [Bad](other.md#cache)',
		'docs/options.md': '# Options\n\n<!-- AUTOGENERATED: SETTINGS -->',
		'docs/other.md': '# Options\n\n<!-- AUTOGENERATED: SETTINGS -->',
		'release/options.md': '# Options\n\n## Cache\n\nKeep this.',
		'release/other.md': '# Unrelated\n\n## Cache\n\nSkip this.'
	});
	const plan = await inspect('--generated-docs', 'release');
	assert.deepEqual(
		plan.generatedRepairs.map((r) => r.source),
		['options.md']
	);
	assert.deepEqual(plan.errors, ['index.md: heading link target not found: other.md#cache']);
	assert.doesNotMatch(JSON.stringify(plan), /Skip this/);
});

test('PyMdown snippets are validated by the CLI and portable after export', async (t) => {
	const page = [
		'# Manual { #manual }',
		'',
		'~~~cpp',
		'--8<-- "examples/demo.cpp:focus"',
		'~~~',
		'',
		'--8<-- "examples/demo.output"'
	].join('\n');
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': page,
		'docs/examples/demo.cpp':
			'// --8<-- [start:focus]\nint selected = 1;\n// --8<-- [end:focus]\nint outside;',
		'docs/examples/unused.cpp': 'unused'
	});
	const plan = await inspect('--write');
	assert.deepEqual(plan.errors, []);
	assert.deepEqual(plan.contentIssues, [
		{
			source: 'index.md',
			kind: 'unavailable-include',
			target: 'examples/demo.output',
			occurrences: 1
		}
	]);
	await assert.rejects(run('check'), /missing or unsafe include: examples\/demo.output/);
	await assert.rejects(
		run('build', '--strict', '--out-dir', 'strict'),
		/missing or unsafe include: examples\/demo.output/
	);
	await fs.writeFile(path.join(cwd, 'docs/examples/demo.output'), 'portable result');
	await run('check');
	await run('eject', 'exported');
	const exported = path.join(cwd, 'exported');
	const read = (file) => fs.readFile(path.join(exported, file), 'utf8');
	assert.equal(await read('static/content/index.md'), page);
	assert.match(await read('static/content/examples/demo.cpp'), /int outside/);
	assert.equal(await exists(path.join(exported, 'static/content/examples/unused.cpp')), false);
	assert.match(await read('src/lib/generated/content.js'), /portable result/);
	assert.doesNotMatch(await read('src/lib/generated/content.js'), /int outside/);
	await fs.rename(path.join(cwd, 'docs'), path.join(cwd, 'original'));
	await runCli(['check'], { cwd: exported });
});

test('imports Typer companion sources and exports only referenced examples outside public assets', async (t) => {
	const cwd = await createFixture();
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	const write = (name, value) => fs.writeFile(path.join(cwd, name), value);
	await fs.mkdir(path.join(cwd, 'docs/tutorial'), { recursive: true });
	await fs.mkdir(path.join(cwd, 'docs_src'));
	await write('mkdocs.yml', 'site_name: Demo');
	const input = '# Example\n\n{* docs_src/app.py hl[1,3:4] *}\n\n{{#include sample.ts:2}}';
	await write('docs/tutorial/page.md', input);
	await write('docs/tutorial/sample.ts', 'unused\nconst portable = true;');
	await write('docs_src/app.py', 'import typer\n\ndef example():\n    print("Hello")');
	await write('docs_src/unused.py', 'private');
	const report = JSON.parse((await runCli(['import', '--json', '--write'], { cwd })).stdout);
	assert.deepEqual(report.config.includeRoots, { docs_src: '../docs_src' });
	assert.deepEqual([...report.errors, ...report.warnings], []);
	assert.equal(await fs.readFile(path.join(cwd, 'docs/tutorial/page.md'), 'utf8'), input);
	await assert.rejects(
		runCli(['check', '--no-config'], { cwd }),
		/Missing include directory docs_src/
	);
	await runCli(['check'], { cwd });
	await assert.rejects(runCli(['eject', 'docs_src/export'], { cwd }), /outside the source/);
	await runCli(['eject', 'exported'], { cwd });
	const exported = path.join(cwd, 'exported');
	const read = (name) => fs.readFile(path.join(exported, name), 'utf8');
	assert.equal(await read('static/content/tutorial/page.md'), input);
	assert.match(await read('static/content/tutorial/sample.ts'), /portable/);
	assert.match(await read('includes/0/app.py'), /def example/);
	assert.equal(await exists(path.join(exported, 'includes/0/unused.py')), false);
	assert.equal(await exists(path.join(exported, 'static/content/docs_src')), false);
	assert.match(await read('src/lib/generated/content.js'), /Hello/);
	await fs.rename(path.join(cwd, 'docs_src'), path.join(cwd, 'old'));
	await runCli(['check'], { cwd: exported });
});

test('unavailable API references appear in guided import and block strict publication', async (t) => {
	const { run, inspect } = await importFixture(t, {
		'docs/index.md':
			'# Manual\n\n::: package.Client\n    options:\n        members: [open]\n\n::: package.Client'
	});
	const plan = await inspect();
	assert.deepEqual(plan.errors, []);
	assert.deepEqual(plan.contentIssues, [
		{ source: 'index.md', kind: 'api-reference', target: 'package.Client', occurrences: 2 }
	]);
	assert.match(plan.issueGroups[0].action, /Python/);
	assert.match((await run('import', '--guide')).stdout, /2 unavailable API references/);
	await assert.rejects(run('check'), /unavailable API reference: package.Client/);
	await assert.rejects(run('build', '--strict'), /unavailable API reference: package.Client/);
});

test('an oversized Python source keeps its detected package and reports the limit after import', async (t) => {
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': '# ::: kit.Client',
		'pyproject.toml': '[project]',
		'src/kit/__init__.py': 'from .generated import Client',
		'src/kit/generated.py': 'class Client: pass\n#' + 'x'.repeat(2 * 1024 * 1024)
	});
	const plan = await inspect();
	assert.deepEqual(plan.config.pythonPackages, { kit: '../src/kit' });
	assert.deepEqual(plan.apiRepairs, []);
	assert.deepEqual(
		plan.contentIssues.find((i) => i.kind === 'api-limit'),
		{
			source: 'index.md',
			kind: 'api-limit',
			target: 'kit.generated',
			limit: '2 MiB per Python file',
			occurrences: 1
		}
	);
	assert.match(plan.issueGroups.find((i) => i.kind === 'api-limit').action, /--generated-docs/);
	assert.match((await run('import', '--write')).stdout, /1 Python API limit/);
	await assert.rejects(run('check'), /kit\.generated \(2 MiB per Python file\)/);
	await assert.rejects(run('build', '--strict'), /Python API limit exceeded/);
	await fs.writeFile(path.join(cwd, 'src/kit/generated.py'), 'class Client: pass');
	await run('check');
});

test('when wildcards conflict, import and strict builds flag unpublished guide references', async (t) => {
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': '# Guide\n\n[Read][kit.read] [Again][kit.read]',
		'docs/api.md': '# ::: kit',
		'pyproject.toml': '[project]',
		'src/kit/__init__.py': '"""Toolkit."""\nfrom .reader import *\nfrom .other import *',
		'src/kit/reader.py': 'def read(): pass',
		'src/kit/other.py': 'def read(): pass'
	});
	const plan = await inspect();
	assert.deepEqual(plan.errors, []);
	assert.deepEqual(plan.contentIssues, [
		{ source: 'index.md', kind: 'api-cross-reference', target: 'kit.read', occurrences: 2 }
	]);
	assert.match(plan.issueGroups[0].action, /declaration/);
	assert.match((await run('import', '--guide')).stdout, /2 unresolved API cross-references/);
	await assert.rejects(run('check'), /unresolved API cross-reference: kit.read/);
	await assert.rejects(run('build', '--strict'), /unresolved API cross-reference: kit.read/);
	await fs.writeFile(
		path.join(cwd, 'src/kit/other.py'),
		'from .reader import read\nformats = {"text": read}'
	);
	const repaired = await inspect();
	assert.deepEqual([...repaired.warnings, ...repaired.contentIssues], []);
	await run('check');
});

test('heading import reports unsupported API member options and omitted exports as partial', async (t) => {
	const { cwd, inspect, run } = await importFixture(t, {
		'docs/index.md':
			'# ::: kit\n    options:\n        show_submodules: true\n        inherited_members: all',
		'pyproject.toml': '[project]',
		'kit/__init__.py': '__all__ = ["Client", "missing"]\nclass Client: pass'
	});
	const plan = await inspect();
	assert.deepEqual(plan.config.pythonPackages, { kit: '../kit' });
	const unsupported = ['inherited_members'];
	assert.deepEqual(plan.apiRepairs, [
		{ source: 'index.md', target: 'kit', via: 'python', missing: ['kit.missing'], unsupported }
	]);
	assert.deepEqual(plan.contentIssues, [
		{ source: 'index.md', kind: 'api-reference', target: 'kit.missing', occurrences: 1 },
		...unsupported.map((option) => ({
			source: 'index.md',
			kind: 'api-option',
			target: 'kit',
			option,
			occurrences: 1
		}))
	]);
	assert.match(
		plan.issueGroups.find((item) => item.kind === 'api-option').action,
		/generated-docs/
	);
	assert.match((await run('import', '--guide')).stdout, /1 unsupported API option/);
	await fs.writeFile(path.join(cwd, 'kit/__init__.py'), 'class Client: pass');
	await assert.rejects(run('check'), /unsupported API option: inherited_members for kit/);
	await assert.rejects(run('build', '--strict'), /unsupported API option/);
	await fs.writeFile(
		path.join(cwd, 'docs/index.md'),
		'# ::: kit\n    options:\n        show_submodules: false\n        inherited_members: []'
	);
	await run('check');
});

test('generated API references match exact directives, retain local edits and never replace literal examples', async (t) => {
	const { cwd, inspect, run } = await importFixture(t, {
		'docs/index.md':
			'# Local\n\n[Client](api.md#client)\n\nBefore\n\n::: acme.open\n    options:\n        members: false\n\nAfter',
		'docs/api.md': '::: acme.Client',
		'published/index.md': '# Old\n\nBefore\n\n## Open\n\nOpens a file.\n\nAfter',
		'published/api.md': '# `acme.Client` {#client}\n\nClient documentation.'
	});
	const r = await inspect('--generated-docs', 'published', '--write');
	assert.deepEqual([...r.errors, ...r.warnings, ...r.contentIssues], []);
	assert.equal(r.generatedRepairs.length, 2);
	assert.equal(
		r.config.generatedDocs['api.md'].apiReferences['::: acme.Client'],
		'# `acme.Client` {#client}\n\nClient documentation.'
	);
	assert.doesNotMatch(JSON.stringify(r.config), /Old/);
	await fs.rm(path.join(cwd, 'published'), { recursive: true });
	await run('check');
	await fs.writeFile(
		path.join(cwd, 'docs/index.md'),
		'# Local\n\n::: acme.open\n    options:\n        members: true'
	);
	await assert.rejects(run('check'), /unavailable API reference: acme.open/);
	await fs.writeFile(
		path.join(cwd, 'docs/index.md'),
		'# Local\n\n~~~md\n::: acme.open\n    options:\n        members: false\n~~~'
	);
	await run('check');
});

test('generated API recovery respects the exact heading and refuses unexpanded heading directives', async (t) => {
	const { cwd, inspect, run } = await importFixture(t, {
		'docs/index.md': '# ::: acme\n    options:\n        members: false',
		'published/index.md': '# ::: acme\n    options:\n        members: false'
	});
	const raw = await inspect('--generated-docs', 'published');
	assert.deepEqual(raw.generatedRepairs, []);
	assert.deepEqual(raw.contentIssues, [
		{ source: 'index.md', kind: 'api-reference', target: 'acme', occurrences: 1 }
	]);
	await fs.writeFile(path.join(cwd, 'published/index.md'), '# acme\n\nPublic interface.');
	const plan = await inspect('--generated-docs', 'published', '--write');
	assert.deepEqual(plan.apiRepairs, [{ source: 'index.md', target: 'acme', via: 'generated' }]);
	await run('check');
	await fs.writeFile(
		path.join(cwd, 'docs/index.md'),
		'## ::: acme\n    options:\n        members: false'
	);
	await assert.rejects(run('check'), /unavailable API reference: acme/);
});

test('generated API recovery declines unexpanded, draft, mismatched and ambiguous counterparts', async (t) => {
	const { inspect } = await importFixture(t, {
		'docs/one.md': '::: foo.one',
		'published/one.md': '# foo.one\n\n::: foo.one',
		'docs/two.md': '::: foo.two',
		'published/two.md': '---\ndraft: true\n---\n# foo.two',
		'docs/three.md': '::: foo.three',
		'published/three.md': '# foo.other',
		'docs/four.md': '# Four\n\n::: foo.four\n\n::: foo.four',
		'published/four.md': '# Four\n\n## foo.four',
		'docs/five.md': '::: foo.five',
		'published/five.md': '~~~md\n# foo.five\n~~~',
		'docs/six.md': '# ::: foo.six',
		'published/six.md': '# foo.six\n\n<!-- stub -->\n\n<script>stripped()</script>',
		'docs/seven.md': '# Seven\n\n## ::: foo.seven',
		'published/seven.md': '# Seven\n\n## foo.seven\n\n### Heading only'
	});
	const r = await inspect('--generated-docs', 'published');
	assert.deepEqual(r.generatedRepairs, []);
	assert.equal(r.contentIssues.length, 7);
	assert.equal(r.config.generatedDocs, undefined);
});

test('imports multi-level Python re-exports from a matched workspace and keeps standalone lookups portable', async (t) => {
	const page = [
		'# Guide',
		'[Run][acme.public.Client.run]',
		'::: acme.Client\n    options:\n        inherited_members: true\n        members: [run, region, close]',
		'## ::: acme.Client.Options.timeout',
		'## ::: acme.Client.Options.__repr__'
	].join('\n\n');
	const { cwd, run, inspect } = await importFixture(t, {
		'copy/index.md': page,
		'project/docs/index.md': page,
		'project/pyproject.toml': '[project]',
		'project/src/sdk/pyproject.toml': '[project]',
		'project/src/sdk/acme/__init__.py': 'from .public import *\nfrom .options import *',
		'project/src/sdk/acme/public.py': 'from .client import Client',
		'project/src/sdk/acme/options.py': 'class Options: pass',
		'project/src/sdk/acme/_base.py':
			'class Base:\n    def close(self): """Close the connection."""',
		'project/src/sdk/acme/client.py': [
			'from ._base import Base',
			'__all__ = "Client",',
			'class Client(Base):',
			'    """API description."""',
			'    class Options:',
			'        timeout: int = 120',
			'        """Maximum wait in seconds."""',
			'        ignored: bool',
			'        def __repr__(self):',
			'            """Describe these options."""',
			'    def __init__(self):',
			'        self.region: str = "internal-value"',
			'        """Client deployment region."""',
			'    def run(self): pass'
		].join('\n'),
		'project/src/sdk/acme/unused.py': 'raise RuntimeError("unreferenced")',
		'project/unrelated/__init__.py': '"""Do not export."""'
	});
	const detached = await inspect('copy');
	assert.match(detached.notes.join(' '), /Python API references/);
	assert.equal(detached.apiRepairs.length, 0);
	assert.match((await run('check', 'project/docs')).stdout, /Checked 1/);
	await assert.rejects(run('check', 'project/docs', '--no-config'), /unavailable API reference/);
	const plan = await inspect('copy', '--repository', 'project', '--write');
	assert.deepEqual(plan.config.pythonPackages, { acme: '../project/src/sdk/acme' });
	assert.match(plan.notes.join(' '), /chains of named and wildcard imports/);
	assert.match(plan.notes.join(' '), /inherited_members: true/);
	assert.deepEqual(plan.apiRepairs, [
		{ source: 'index.md', target: 'acme.Client', via: 'python' },
		{ source: 'index.md', target: 'acme.Client.Options.timeout', via: 'python' },
		{ source: 'index.md', target: 'acme.Client.Options.__repr__', via: 'python' }
	]);
	assert.deepEqual([...plan.errors, ...plan.warnings, ...plan.contentIssues], []);
	assert.doesNotMatch(JSON.stringify(plan), /API description|unreferenced|internal-value/);
	await run('check');
	await assert.rejects(run('eject', 'project/src/sdk/acme/preview'), /outside the source/);
	await run('eject', 'exported');
	const exported = path.join(cwd, 'exported');
	const read = (file) => fs.readFile(path.join(exported, file), 'utf8');
	assert.equal(await read('static/content/index.md'), page);
	assert.deepEqual((await fs.readdir(path.join(exported, 'api-sources/acme'))).sort(), [
		'__init__.py',
		'_base.py',
		'client.py',
		'options.py',
		'public.py'
	]);
	const generated = await read('src/lib/generated/content.js');
	assert.match(generated, /API description/);
	assert.match(generated, /"id": "acme\.Client\.run"/);
	assert.doesNotMatch(generated, /acme\.public\.Client\.run/);
	assert.match(generated, /acme\.Client\.close/);
	assert.match(generated, /Close the connection/);
	assert.match(generated, /acme.Client.region/);
	assert.match(generated, /Client deployment region/);
	assert.match(generated, /acme\.Client\.Options\.timeout/);
	assert.match(generated, /Maximum wait in seconds/);
	assert.match(generated, /acme\.Client\.Options\.__repr__/);
	assert.match(generated, /Describe these options/);
	assert.doesNotMatch(generated, /internal-value|Options\.ignored/);
	assert.equal(await exists(path.join(exported, 'static/content/acme')), false);
	await fs.rename(path.join(cwd, 'project'), path.join(cwd, 'old'));
	await runCli(['check'], { cwd: exported });
});

test('Python import keeps namespace prefixes and finds packages in workspace projects', async (t) => {
	const page = '# ::: handlers.python\n\n## ::: vendor.sdk.client.Client\n\n## ::: core.run';
	const { cwd, run, inspect } = await importFixture(t, {
		'copy/index.md': page,
		'upstream/docs/index.md': page,
		'upstream/pyproject.toml': '[project]',
		'upstream/src/handlers/python/__init__.py': 'from .api import render\n__all__ = ["render"]',
		'upstream/src/handlers/python/api.py': 'def render(): pass',
		'upstream/src/vendor/sdk/client/__init__.py': 'class Client: pass',
		'upstream/packages/core-lib/pyproject.toml': '[project]',
		'upstream/packages/core-lib/src/core/__init__.py': 'def run(): pass',
		'upstream/packages/unused/pyproject.toml': '[project]',
		'upstream/packages/unused/extra/__init__.py': 'def other(): pass'
	});
	await run('check', 'upstream/docs');
	const plan = await inspect('copy', '--repository', 'upstream', '--write');
	assert.deepEqual(plan.config.pythonPackages, {
		handlers: '../upstream/src/handlers',
		vendor: '../upstream/src/vendor',
		core: '../upstream/packages/core-lib/src/core'
	});
	assert.deepEqual([...plan.errors, ...plan.warnings, ...plan.contentIssues], []);
	assert.deepEqual(
		plan.apiRepairs.map((r) => r.target),
		['handlers.python', 'vendor.sdk.client.Client', 'core.run']
	);
	await run('eject', 'exported');
	await fs.rename(path.join(cwd, 'upstream'), path.join(cwd, 'moved'));
	await runCli(['check'], { cwd: path.join(cwd, 'exported') });
});

test('Python cross-package import saves only required roots and ejects a portable reference', async (t) => {
	const page = '# ::: sdk\n\n[Read][core.model.Session.read] [Alias][bridge.Client.read]';
	const { cwd, run, inspect } = await importFixture(t, {
		'copy/index.md': page,
		'upstream/docs/index.md': page,
		'upstream/pyproject.toml': '[project]',
		'upstream/src/sdk/__init__.py': [
			'from bridge import *',
			'from _other import *',
			'from ignored import hidden',
			'__all__ = ["Client"]'
		].join('\n'),
		'upstream/bridge/__init__.py': 'from core.model import Session as Client',
		'upstream/src/_other/__init__.py': '__all__ = []',
		'upstream/packages/engine/pyproject.toml': '[project]',
		'upstream/packages/engine/src/core/__init__.py': 'raise RuntimeError("Never imported")',
		'upstream/packages/engine/src/core/model.py':
			'class Session:\n    def read(self): """Read data."""',
		'upstream/packages/engine/src/core/private.py': 'raise RuntimeError("Never copied")',
		'upstream/src/ignored/__init__.py': 'def hidden(): pass'
	});
	await run('check', 'upstream/docs');
	const plan = await inspect('copy', '--repository', 'upstream', '--write');
	assert.deepEqual(plan.config.pythonPackages, {
		sdk: '../upstream/src/sdk',
		bridge: '../upstream/bridge',
		core: '../upstream/packages/engine/src/core',
		_other: '../upstream/src/_other'
	});
	assert.deepEqual([...plan.errors, ...plan.warnings, ...plan.contentIssues], []);
	await run('check');
	await run('eject', 'exported');
	const exported = path.join(cwd, 'exported');
	assert.deepEqual((await fs.readdir(path.join(exported, 'api-sources'))).sort(), [
		'_other',
		'bridge',
		'core',
		'sdk'
	]);
	assert.deepEqual(await fs.readdir(path.join(exported, 'api-sources/core')), ['model.py']);
	assert.equal(await exists(path.join(exported, 'static/content/core')), false);
	const generated = await fs.readFile(path.join(exported, 'src/lib/generated/content.js'), 'utf8');
	assert.match(generated, /sdk\.Client\.read/);
	assert.match(generated, /Read data/);
	await fs.rename(path.join(cwd, 'upstream'), path.join(cwd, 'moved'));
	await runCli(['check'], { cwd: exported });
});

test('Python cross-package imports retain the chain to an oversized module', async (t) => {
	const { run, inspect } = await importFixture(t, {
		'docs/index.md': '# ::: sdk.Client',
		'pyproject.toml': '[project]',
		'src/sdk/__init__.py': 'from bridge import Client',
		'src/bridge/__init__.py': 'from core.generated import Client',
		'src/core/__init__.py': '',
		'src/core/generated.py': 'class Client: pass\n#' + 'x'.repeat(2 * 1024 * 1024)
	});
	const plan = await inspect('--write');
	assert.deepEqual(plan.config.pythonPackages, {
		sdk: '../src/sdk',
		bridge: '../src/bridge',
		core: '../src/core'
	});
	assert.equal(plan.contentIssues.find((i) => i.kind === 'api-limit').target, 'core.generated');
	await assert.rejects(run('check'), /core\.generated \(2 MiB per Python file\)/);
});

test('Python cross-package imports keep competing optional implementations ambiguous after saving', async (t) => {
	const { cwd, run, inspect } = await importFixture(t, {
		'docs/index.md': '# ::: sdk',
		'pyproject.toml': '[project]',
		'src/sdk/__init__.py':
			'def local(): pass\ntry: from backend import run\nexcept ImportError:\n    def run(): """Unexpected fallback."""',
		'src/backend/__init__.py': 'def run(): """Unexpected primary."""'
	});
	const plan = await inspect('--write');
	assert.deepEqual(plan.config.pythonPackages, { sdk: '../src/sdk', backend: '../src/backend' });
	await run('eject', 'exported');
	const exported = path.join(cwd, 'exported');
	assert.deepEqual(await fs.readdir(path.join(exported, 'api-sources/backend')), ['.gitkeep']);
	const generated = await fs.readFile(path.join(exported, 'src/lib/generated/content.js'), 'utf8');
	assert.match(generated, /sdk\.local/);
	assert.doesNotMatch(generated, /sdk\.run|Unexpected/);
});

test('Python namespace detection skips ambiguous, unmarked and nested checkout sources', async (t) => {
	const { cwd, inspect } = await importFixture(t, {
		'docs/index.md': [
			'shared.api',
			'other.api',
			'linked.api',
			'unsafe.api',
			'secret.api',
			'hidden.api'
		]
			.map((s) => '## ::: ' + s)
			.join('\n\n'),
		'pyproject.toml': '',
		'src/shared/api/__init__.py': 'class A: pass',
		'packages/lib/pyproject.toml': '',
		'packages/lib/src/shared/api/__init__.py': 'class B: pass',
		'packages/unmarked/src/other/api/__init__.py': 'class C: pass',
		'src/unsafe/api/.git/config': '',
		'src/unsafe/api/__init__.py': 'class D: pass',
		'src/secret/api.py': 'class E: pass',
		'src/hidden/valid/__init__.py': 'class F: pass',
		'src/hidden/api/.git': '',
		'src/hidden/api/__init__.py': 'class G: pass'
	});
	await fs.symlink(path.join(cwd, 'src/shared'), path.join(cwd, 'src/linked'), 'junction');
	const plan = await inspect();
	assert.equal(plan.config.pythonPackages, undefined);
	assert.deepEqual(plan.apiRepairs, []);
	assert.equal(plan.contentIssues.length, 6);
});

test('Python API import avoids ambiguous and symlinked packages and respects local source', async (t) => {
	const { cwd, inspect } = await importFixture(t, {
		'docs/index.md': '# Manual\n\n::: lib.Client\n\n::: linked.Client\n\n::: own.Client',
		'pyproject.toml': '',
		'lib/__init__.py': 'class Client: pass',
		'src/lib/__init__.py': 'class Client: pass',
		'own/__init__.py': 'class Client: pass',
		'docs/own/__init__.py': 'class Client: pass'
	});
	await fs.symlink(path.join(cwd, 'own'), path.join(cwd, 'linked'), 'junction');
	const plan = await inspect();
	assert.equal(plan.config.pythonPackages, undefined);
	assert.deepEqual(plan.apiRepairs, [{ source: 'index.md', target: 'own.Client', via: 'python' }]);
	assert.deepEqual(
		plan.contentIssues.map((x) => x.target),
		['lib.Client', 'linked.Client']
	);
});

test('Python API import identifies incomplete references and accepts a matching generated override', async (t) => {
	const { inspect, run } = await importFixture(t, {
		'docs/index.md':
			'# Manual\n\n::: pkg.Service\n    options:\n        members: [call, inherited]',
		'generated/index.md': '# Manual\n\n## pkg.Service\n\nFull service reference.',
		'mkdocs.yml': 'site_name: Test',
		'pkg/__init__.py': 'class Service:\n    def call(self): pass'
	});
	const plan = await inspect();
	assert.deepEqual(plan.apiRepairs[0].missing, ['pkg.Service.inherited']);
	assert.equal(plan.contentIssues[0].target, 'pkg.Service.inherited');
	await assert.rejects(run('check'), /pkg.Service.inherited/);
	const fixed = await inspect('--generated-docs', 'generated', '--write');
	assert.equal(fixed.config.pythonPackages, undefined);
	assert.deepEqual(fixed.apiRepairs, [
		{ source: 'index.md', target: 'pkg.Service', via: 'generated' }
	]);
	assert.deepEqual(fixed.warnings, []);
	await run('check');
});
