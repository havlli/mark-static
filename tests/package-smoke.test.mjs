import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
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

function checkSelectedSection(page, href) {
	assert.equal(page.match(/role="tab"/g)?.length, 2);
	const selected = page.match(/role="tab"[^>]+aria-selected="true"[^>]+aria-controls="([^"]+)"/);
	assert.ok(selected);
	const panel = page.split('id="' + selected[1] + '"')[1].split('</nav>')[0];
	assert.doesNotMatch(panel.split('>')[0], /hidden/);
	assert.ok(panel.includes('href="' + href + '" aria-current="page"'));
}

async function checkReadingStyles(output, html, base) {
	const links = [...html.matchAll(/<link href="([^"]+\.css)" rel="stylesheet"/g)];
	const styles = await Promise.all(
		links.map(([, url]) => {
			assert.ok(url.startsWith(base + '/_app/'), url);
			return fs.readFile(path.join(output, url.slice(base.length)), 'utf8');
		})
	);
	const css = styles.join('\n');
	const fonts = [...css.matchAll(/data:font\/woff2;base64,([A-Za-z0-9+/=]+)/g)];
	assert.equal(fonts.length, 1);
	assert.deepEqual(
		Buffer.from(fonts[0][1], 'base64'),
		await fs.readFile(path.join(projectRoot, 'src/lib/fonts/geist.woff2'))
	);
	assert.match(
		await fs.readFile(path.join(output, 'css/geist-LICENSE.txt'), 'utf8'),
		/SIL Open Font License/
	);
	assert.match(css, /--ms-font:.*?Geist/);
	assert.match(css, /--ms-link:var\(--ms-accent\)/);
	assert.match(css, /color:var\(--ms-link\);text-decoration:underline/);
	assert.match(css, /color:var\(--ms-link-visited\)/);
	assert.match(css, /aria-current[^{}]*\{color:var\(--ms-active-text\)/);
	assert.match(css, /\.hljs-keyword/);
	assert.match(css, /\.ms-copy-code/);
	assert.match(css, /\.ms-heading-anchor/);
	assert.doesNotMatch(html, /github(?:-dark)?\.min\.css/);
	assert.doesNotMatch(css, /Instrument Serif|\.masthead/);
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
	assert.equal(await exists(path.join(packageDir, 'src/website')), false);
	await fs.symlink(
		path.join(projectRoot, 'node_modules'),
		path.join(packageDir, 'node_modules'),
		nodeModulesLinkType
	);
	const cli = path.join(packageDir, 'scripts/create-site.mjs');
	await t.test('previews a fresh folder and serves the saved site after building', async () => {
		const cwd = path.join(fixture, 'first preview');
		await fs.mkdir(path.join(cwd, 'documentation'), { recursive: true });
		const page = path.join(cwd, 'documentation/index.md');
		await fs.writeFile(page, '# First guide');
		await withServer(cli, cwd, ['preview'], async (request, waitFor, logs) => {
			assert.equal((await request('/')).status, 200);
			assert.match(logs(), /live preview/i);
			await fs.writeFile(page, '# Updated guide');
			await waitFor('/', 'id="updated-guide"');
			await fs.writeFile(page, '# Work in progress\n\n[Moved](v1/guide.md)');
			await fs.writeFile(path.join(cwd, 'documentation/guide.md'), '# New guide');
			await waitFor('/', 'Review issues and suggested repairs');
			const report = await waitFor('/mark-static-review.html', 'Suggested destination');
			assert.match(report, /Download selection/);
			assert.equal((await request('/mark-static-review.js')).status, 200);
			await fs.writeFile(page, '# Updated guide');
			await waitFor('/', 'id="updated-guide"');
			assert.equal((await request('/mark-static-review.html')).status, 404);
		});
		const { stdout } = await runNode([cli, 'build', '--base', '/guide'], { cwd });
		assert.doesNotMatch(stdout, /npm run preview/);
		assert.match(stdout, /npx mark-static preview/);
		await fs.rename(path.join(cwd, 'documentation'), path.join(cwd, 'archived'));
		await withServer(cli, cwd, ['preview'], async (request) => {
			assert.match(await (await request('/guide/')).text(), /id="updated-guide"/);
		});
	});
	await t.test(
		'preserves project menus through live edits, import and standalone export',
		async () => {
			const cwd = path.join(fixture, 'project menu');
			const docs = path.join(cwd, 'docs');
			await fs.mkdir(docs, { recursive: true });
			const menu = path.join(cwd, 'mkdocs.yml');
			const contents = [
				'site_name: Manual',
				'extra: {token: PRIVATE_VALUE}',
				'nav: [{Welcome: [index.md]}, {Tools: [{Install: setup.md}, api.md]}]'
			].join('\n');
			for (const [file, title] of [
				['index', 'Home'],
				['setup', 'Setup'],
				['api', 'API']
			])
				await fs.writeFile(path.join(docs, file + '.md'), '# ' + title);
			const next = (file) => 'rel="next" href="/content/' + file + '"';
			await withServer(cli, cwd, ['preview', 'docs'], async (request, waitFor) => {
				assert.ok((await (await request('/')).text()).includes(next('api')));
				await fs.writeFile(menu, contents);
				const updated = await waitFor('/', next('setup'));
				assert.match(updated, /<bdi\b[^>]*>Install<\/bdi>/);
				await fs.writeFile(menu, 'nav: [index.md, api.md, setup.md]');
				await waitFor('/', next('api'));
				await fs.writeFile(menu, contents);
				await waitFor('/', next('setup'));
				await fs.unlink(menu);
				await waitFor('/', next('api'));
			});
			await fs.writeFile(menu, contents);
			await runNode([cli, 'eject', 'exported', '--from', 'docs'], { cwd });
			const exported = path.join(cwd, 'exported');
			assert.doesNotMatch(
				await fs.readFile(path.join(exported, 'markstatic.config.js'), 'utf8'),
				/PRIVATE_VALUE/
			);
			assert.equal(await exists(path.join(exported, 'static/content/SUMMARY.md')), false);
			const { stdout } = await runNode([cli, 'import', 'docs', '--write', '--json'], { cwd });
			const settings = JSON.parse(stdout).config.navigation;
			assert.deepEqual(
				settings.items.flatMap((group) => group.children.map((i) => i.file)),
				['index.md', 'setup.md', 'api.md']
			);
			assert.doesNotMatch(stdout, /PRIVATE_VALUE/);
			assert.equal(await fs.readFile(menu, 'utf8'), contents);
			await fs.unlink(menu);
			await fs.symlink(
				path.join(projectRoot, 'node_modules'),
				path.join(exported, 'node_modules'),
				nodeModulesLinkType
			);
			await runNode(['scripts/check-generated.mjs'], { cwd: exported });
			const generated = await fs.readFile(
				path.join(exported, 'src/lib/generated/content.js'),
				'utf8'
			);
			assert.ok(generated.includes('"title": "Install"'));
			await runNode([cli, 'build', '--strict', '--base', '/manual'], { cwd });
			const built = await fs.readFile(path.join(cwd, 'build/index.html'), 'utf8');
			assert.ok(built.includes('rel="next" href="/manual/content/setup"'));
			assert.ok(built.includes('<bdi>Install</bdi>'));
			const setup = await fs.readFile(path.join(cwd, 'build/content/setup.html'), 'utf8');
			checkSelectedSection(setup, '/manual/content/setup');
		}
	);
	await t.test('keeps book and sidebar labels in deployed article navigation', async () => {
		const cwd = path.join(fixture, 'chapter-order');
		const docs = path.join(cwd, 'docs');
		await fs.mkdir(docs, { recursive: true });
		const files = {
			'SUMMARY.md': '# Contents\n\n- [Start](intro.md)\n  - [Install](setup.md)',
			'intro.md': '# Introduction',
			'setup.md': '---\nslug: install-cli\n---\n# Installing the CLI',
			'api.md': '---\nsidebar_position: 5\n---\n# API',
			'deploy.md': '---\nsidebar_position: 1.5\nsidebar_label: Ship\n---\n# Deployment'
		};
		for (const [file, text] of Object.entries(files))
			await fs.writeFile(path.join(docs, file), text);
		await runNode([cli, 'build', 'docs', '--strict', '--base', '/book'], { cwd });
		const read = (file) => fs.readFile(path.join(cwd, 'build/content', file + '.html'), 'utf8');
		const install = await read('install-cli');
		assert.match(install, /rel="prev" href="\/book\/content\/intro"/);
		assert.match(install, /rel="next" href="\/book\/content\/deploy"/);
		assert.match(install, /<bdi>Ship<\/bdi>/);
		const deploy = await read('deploy');
		assert.match(deploy, /<title>Deployment \|/);
		assert.match(deploy, /rel="prev" href="\/book\/content\/install-cli"/);
		assert.match(deploy, /<bdi>Install<\/bdi>/);
		assert.doesNotMatch(await read('api'), /rel="next"/);
		assert.doesNotMatch(await read('summary'), /rel="(?:next|prev)"/);
		for (const [file, text] of Object.entries(files))
			assert.equal(await fs.readFile(path.join(docs, file), 'utf8'), text);
	});
	await t.test('renders the selected chapter and section on a grouped deep link', async () => {
		const cwd = path.join(fixture, 'grouped');
		for (const section of ['guides', 'reference']) {
			const directory = path.join(cwd, 'docs', section);
			await fs.mkdir(directory, { recursive: true });
			await fs.writeFile(
				path.join(directory, 'intro.md'),
				'# ' + section + '\n\n## Start {#Net.v1:大小}\n\n[Jump](#Net.v1%3A大小)'
			);
		}
		await runNode(
			[
				cli,
				'build',
				'docs',
				'--name',
				'Handbook',
				'--theme',
				'forest',
				'--background',
				'aurora',
				'--base',
				'/book'
			],
			{ cwd }
		);
		const output = path.join(cwd, 'build');
		const page = await fs.readFile(path.join(output, 'content/reference/intro.html'), 'utf8');
		assert.match(page, /data-ms-theme="forest"/);
		assert.match(page, /data-ms-background="aurora"/);
		assert.match(page, /href="\/book\/">Handbook<\/a>/);
		assert.match(page, /aria-keyshortcuts="Control\+K Meta\+K"/);
		checkSelectedSection(page, '/book/content/reference/intro');
		assert.equal(page.match(/aria-current="location"/g)?.length, 1);
		// The outline, permalink and authored link must reach the same ID.
		assert.equal(page.match(/href="#Net\.v1:%E5%A4%A7%E5%B0%8F"/g)?.length, 3);
		await checkReadingStyles(output, page, '/book');
	});
	await t.test(
		'repairs unconfigured docs in live preview and strict production builds',
		async () => {
			const cwd = path.join(fixture, 'automatic repairs');
			const home =
				'# Manual\n\n[client.send()](api.md?mode=x#send) [Old](/previous) ![Chart](/chart.png) [Demo](/example/demo.html)';
			const api =
				'---\nredirect_from: /previous\n---\nClient\n\n## client.send(body: string) {#send-body}';
			const files = {
				'.git/config': '[remote "origin"]\nurl = https://github.com/acme/manual.git',
				'docs/index.md': home,
				'docs/api.md': api,
				'website/static/chart.png': 'chart',
				'website/static/unused.png': 'unreferenced',
				'example/demo.html': 'example'
			};
			for (const [file, text] of Object.entries(files)) {
				await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
				await fs.writeFile(path.join(cwd, file), text);
			}
			const page = path.join(cwd, 'docs/api.md');
			const chart = path.join(cwd, 'website/static/chart.png');
			const demo = 'https://github.com/acme/manual/blob/HEAD/example/demo.html';
			await withServer(cli, cwd, ['preview', 'docs'], async (request, waitFor, logs) => {
				const start = await (await request('/')).text();
				assert.ok(start.includes('href="/content/api?mode=x#send-body"'), logs());
				assert.ok(start.includes(demo));
				assert.doesNotMatch(start, /data-ms-unresolved|Unresolved links and images/);
				assert.match(logs(), /Automatic repairs/);
				assert.match(
					await (await request('/previous')).text(),
					/rel="canonical" href="\/content\/api"/
				);
				assert.equal(await (await request('/content/chart.png')).text(), 'chart');
				await fs.writeFile(chart, 'edited');
				await waitFor('/content/chart.png', 'edited');
				await fs.unlink(chart);
				await waitFor('/', 'Missing image');
				await fs.writeFile(chart, 'chart');
				await waitFor('/', 'src="/content/chart.png"');
				await fs.writeFile(page, '# API');
				await waitFor('/', 'data-ms-unresolved="link"');
				await fs.writeFile(page, api);
				const fixed = await waitFor('/', 'href="/content/api?mode=x#send-body"');
				assert.doesNotMatch(fixed, /data-ms-unresolved/);
			});
			const { stdout } = await runNode([cli, 'build', 'docs', '--strict', '--base', '/manual'], {
				cwd
			});
			assert.match(stdout, /Automatic repairs/);
			const output = path.join(cwd, 'build');
			const read = (file) => fs.readFile(path.join(output, file), 'utf8');
			const built = await read('index.html');
			assert.ok(built.includes('href="/manual/content/api?mode=x#send-body"'));
			assert.ok(built.includes('href="/manual/content/api">Old'));
			assert.ok(built.includes(demo));
			assert.ok(!built.includes(cwd));
			assert.match(await read('previous.html'), /rel="canonical" href="\/manual\/content\/api"/);
			assert.equal(await read('content/chart.png'), 'chart');
			assert.equal(await exists(path.join(output, 'content/unused.png')), false);
			assert.equal(await exists(path.join(output, 'example/demo.html')), false);
			const search = (await fs.readdir(output)).find((file) =>
				file.startsWith('mark-static-search-')
			);
			assert.match(await read(search), /send-body/);
			assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
			for (const [file, text] of Object.entries(files))
				assert.equal(await fs.readFile(path.join(cwd, file), 'utf8'), text);
			await fs.appendFile(page, '\n\n[Missing](lost.md)');
			await assert.rejects(
				runNode([cli, 'build', 'docs'], { cwd }),
				/link target not found: lost.md/
			);
			assert.equal(await read('index.html'), built);
		}
	);
	await t.test(
		'recovers companion files for a detached copy in preview and a strict build',
		async () => {
			const cwd = path.join(fixture, 'detached');
			const upstream = path.join(cwd, 'upstream');
			const home =
				'# Manual\n\n[Project](../README.md) ![Chart](/chart.png)\n\n[Command](/commands/docs/explore.md#usage)\n\n{{#include ../examples/demo.js}}\n\n~~~python\n--8<-- "python/demo.py:run"\n~~~';
			const files = {
				'upstream/.git/config': '[remote "origin"]\nurl = git@github.com:acme/manual.git',
				'upstream/README.md': '# Project',
				'upstream/docs/index.md': home,
				'upstream/docs/reference.md': '# Reference',
				'upstream/docs/guide.md': '# Upstream',
				'upstream/docs/framework/react/start.md': '# Start\n\n[Try](./examples/basic)',
				'upstream/docs/framework/react/shared.md': '# Shared React\n\nOriginal text',
				'upstream/examples/react/basic/run.js': 'privateReactExample',
				'upstream/examples/vue/basic/run.js': 'privateVueExample',
				'upstream/commands/docs/explore.md': '# Explore\n\n## Usage\n\nSeparate manual body',
				'upstream/website/static/chart.png': 'chart',
				'upstream/website/static/unused.png': 'unused',
				'upstream/examples/demo.js': 'console.log("firstExample")',
				'upstream/examples/private.js': 'private',
				'upstream/docs/src/python/demo.py':
					'privateStart\n# --8<-- [start:run]\nprint("initialCode")\n# --8<-- [end:run]',
				'copy/index.md': home,
				'copy/reference.md': '# Reference',
				'copy/framework/react/start.md': '# Start\n\n[Try](./examples/basic)',
				'copy/framework/vue/guide.md':
					'---\ntitle: Vue guide\nref: docs/framework/react/shared.md\nreplace: { React: Vue }\n---\n',
				'copy/guide.md': '# Local edits'
			};
			for (const [file, text] of Object.entries(files)) {
				await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
				await fs.writeFile(path.join(cwd, file), text);
			}
			const config = path.join(upstream, 'markstatic.config.js');
			await fs.writeFile(config, 'throw new Error("never execute")');
			const link = 'https://github.com/acme/manual/blob/HEAD/README.md';
			const command = 'https://github.com/acme/manual/blob/HEAD/commands/docs/explore.md#usage';
			const example = 'https://github.com/acme/manual/tree/HEAD/examples/react/basic';
			await withServer(
				cli,
				cwd,
				['preview', 'copy', '--repository', 'upstream'],
				async (request, waitFor, logs) => {
					const start = await (await request('/')).text();
					assert.ok(start.includes(link), logs());
					assert.ok(start.includes(command), logs());
					assert.doesNotMatch(start, /Separate manual body/);
					assert.match(start, /firstExample/);
					assert.match(start, /initialCode/);
					assert.doesNotMatch(start, /privateStart|data-ms-snippet/);
					await fs.writeFile(
						path.join(upstream, 'docs/src/python/demo.py'),
						'# --8<-- [start:run]\nprint("updatedCode")\n# --8<-- [end:run]'
					);
					await waitFor('/', 'updatedCode');
					assert.doesNotMatch(start, /data-ms-unresolved/);
					assert.match(logs(), /Using repository files from upstream\/docs/);
					assert.equal(await (await request('/content/chart.png')).text(), 'chart');
					assert.match(await (await request('/content/guide')).text(), /Local edits/);
					const route = '/content/framework/react/start';
					const folder = path.join(upstream, 'examples/react/basic');
					assert.ok((await (await request(route)).text()).includes(example));
					await fs.rename(folder, folder + '-old');
					await waitFor(route, 'data-ms-unresolved="link"');
					await fs.rename(folder + '-old', folder);
					await waitFor(route, example);
					const guide = '/content/framework/vue/guide';
					await waitFor(guide, 'Shared Vue');
					await fs.writeFile(
						path.join(upstream, 'docs/framework/react/shared.md'),
						'# Updated React\n\nRevised text'
					);
					await waitFor(guide, 'Updated Vue');
					await fs.writeFile(
						path.join(upstream, 'examples/demo.js'),
						'console.log("secondExample")'
					);
					await waitFor('/', 'secondExample');
					await fs.writeFile(path.join(upstream, 'website/static/chart.png'), 'updated');
					await waitFor('/content/chart.png', 'updated');
					await fs.appendFile(path.join(cwd, 'copy/guide.md'), '\n\nNew paragraph');
					await waitFor('/content/guide', 'New paragraph');
				}
			);
			await fs.unlink(config);
			const { stdout } = await runNode([cli, 'build', '../copy', '--strict', '--base', '/manual'], {
				cwd: upstream
			});
			assert.match(stdout, /Using repository files from docs/);
			const output = path.join(upstream, 'build');
			const read = (file) => fs.readFile(path.join(output, file), 'utf8');
			const built = await read('index.html');
			assert.ok(built.includes(link));
			assert.ok(built.includes(command));
			assert.doesNotMatch(built, /Separate manual body/);
			assert.match(built, /secondExample/);
			assert.match(built, /updatedCode/);
			assert.doesNotMatch(built, /initialCode|data-ms-snippet|Include unavailable/);
			assert.match(built, /src="\/manual\/content\/chart.png"/);
			assert.ok(!built.includes(cwd));
			assert.match(await read('content/guide.html'), /New paragraph/);
			const guide = await read('content/framework/vue/guide.html');
			assert.match(guide, /Updated Vue/);
			assert.doesNotMatch(guide, /Original text|Updated React/);
			const article = await read('content/framework/react/start.html');
			assert.ok(article.includes(example));
			assert.doesNotMatch(article, /privateReactExample|privateVueExample|examples\/vue/);
			assert.equal(await read('content/chart.png'), 'updated');
			const published = await fs.readdir(output, { recursive: true });
			assert.ok(!published.some((file) => file.endsWith('.py')));
			assert.ok(
				!published.some((file) => /unused\.png|private\.js|demo\.js|run\.js|explore\./.test(file))
			);
			assert.equal(await exists(config), false);
			assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
			assert.equal(await fs.readFile(path.join(upstream, 'docs/guide.md'), 'utf8'), '# Upstream');
		}
	);
	await t.test(
		'builds portable route and asset paths from mixed-case source directories',
		async () => {
			const cwd = path.join(fixture, 'mixed-case');
			const docs = path.join(cwd, 'docs');
			await fs.mkdir(path.join(docs, 'Guides/Deploy'), { recursive: true });
			await fs.writeFile(path.join(docs, 'index.md'), '# Manual\n\n[Install](guides/install.MD)');
			await fs.writeFile(
				path.join(docs, 'Guides/Install.md'),
				'# Install\n\n![Logo](Logo.svg) ![Same](./logo.SVG)\n\n[Deploy](Deploy/content.md)'
			);
			await fs.writeFile(path.join(docs, 'Guides/Logo.svg'), '<svg/>');
			await fs.writeFile(
				path.join(docs, 'Guides/Deploy/content.md'),
				'# Deploy\n\n![Diagram](flow%20chart.png?v=2#light)'
			);
			await fs.writeFile(path.join(docs, 'Guides/Deploy/Flow Chart.png'), 'diagram');
			await runNode([cli, 'build', 'docs', '--strict', '--base', '/book'], { cwd });

			// Reading a path can succeed with the wrong casing on the build machine.
			// Check the exact names a case-sensitive host will receive.
			const output = path.join(cwd, 'build');
			const files = new Set(
				(await fs.readdir(output, { recursive: true })).map((file) =>
					file.split(path.sep).join('/')
				)
			);
			for (const file of [
				'content/guides/install.html',
				'content/guides/install/__data.json',
				'content/guides/Logo.svg',
				'content/guides/deploy.html',
				'content/guides/deploy/__data.json',
				'content/guides/deploy/Flow Chart.png'
			])
				assert.ok(files.has(file), file);
			const read = (file) => fs.readFile(path.join(output, file), 'utf8');
			assert.match(await read('index.html'), /href="\/book\/content\/guides\/install"/);
			const install = await read('content/guides/install.html');
			assert.equal(install.match(/src="\/book\/content\/guides\/Logo.svg"/g)?.length, 2);
			assert.equal(files.has('content/guides/logo.SVG'), false);
			assert.match(install, /href="\/book\/content\/guides\/deploy"/);
			assert.match(
				await read('content/guides/deploy.html'),
				/src="\/book\/content\/guides\/deploy\/Flow%20Chart.png\?v=2#light"/
			);
		}
	);
	await t.test('refreshes MyST captions and labels from a Sphinx project document', async () => {
		const cwd = path.join(fixture, 'sphinx');
		const docs = path.join(cwd, 'docs');
		await fs.mkdir(docs, { recursive: true });
		await fs.writeFile(path.join(cwd, 'pyproject.toml'), '');
		await fs.writeFile(path.join(docs, 'conf.py'), 'raise RuntimeError("never run")');
		const authors = path.join(cwd, 'AUTHORS.md');
		const chapter = '# Authors\n\n(labels/team)=\n(team:contact)=\n## Maintainers';
		await fs.writeFile(authors, chapter);
		await fs.writeFile(path.join(docs, 'authors.md'), '```{include} ../AUTHORS.md\n```');
		await fs.writeFile(
			path.join(docs, 'index.md'),
			'# Project\n\n:::{note}\nRead {doc}`authors` and {ref}`labels/team`.\n:::\n\n' +
				':::{list-table} Contacts\n* - [](authors.md)\n  - [](team:contact)\n:::'
		);
		await withServer(cli, cwd, ['preview', 'docs'], async (request, waitFor) => {
			const link = 'href="/content/authors#labels/team">';
			const tableLink = 'href="/content/authors#team:contact">';
			const first = await waitFor('/', link + 'Maintainers</a>');
			assert.ok(first.includes('<caption>Contacts</caption>'));
			assert.ok(first.includes('<td><a href="/content/authors">Authors</a></td>'));
			assert.ok(first.includes(tableLink + 'Maintainers</a></td>'));
			await fs.writeFile(authors, '# Authors\n\n## Core team');
			const missing = await waitFor('/', 'Unresolved MyST reference');
			assert.ok(!missing.includes(link));
			assert.ok(!missing.includes(tableLink));
			await fs.writeFile(authors, chapter.replace('Maintainers', 'Core team'));
			const restored = await waitFor('/', link + 'Core team</a>');
			assert.ok(restored.includes(tableLink + 'Core team</a></td>'));
			assert.doesNotMatch(restored, /Unresolved MyST reference/);
			assert.match(await (await request('/content/authors')).text(), /id="labels\/team"/);
		});
	});
	await t.test('builds and refreshes only referenced repository documents and images', async () => {
		const cwd = path.join(fixture, 'repository');
		await fs.mkdir(path.join(cwd, 'docs'), { recursive: true });
		await fs.writeFile(path.join(cwd, 'mkdocs.yml'), 'site_name: Test');
		await fs.writeFile(path.join(cwd, 'docs/index.md'), '--8<-- "README.md"');
		const readme = path.join(cwd, 'README.md');
		const demo = path.join(cwd, 'demo.svg');
		const image = '<svg xmlns="http://www.w3.org/2000/svg"><title>Animation</title></svg>';
		await fs.writeFile(readme, '# Overview\n\n![Demo](demo.svg) ![Diagram](diagram.png)');
		await fs.writeFile(demo, image);
		await fs.writeFile(path.join(cwd, 'diagram.png'), 'diagram');
		await fs.writeFile(path.join(cwd, 'unused.png'), 'not published');
		await runNode([cli, 'build', '--base', '/book', '--strict'], { cwd });
		const home = await fs.readFile(path.join(cwd, 'build/index.html'), 'utf8');
		assert.match(home, /src="\/book\/content\/diagram.png"/);
		assert.match(home, /src="data:image\/svg\+xml;base64,/);
		assert.doesNotMatch(home, /data-ms-image|--8&lt;--/);
		assert.deepEqual(await fs.readdir(path.join(cwd, 'build/content')), ['diagram.png']);
		await withServer(cli, cwd, ['dev'], async (request, waitFor) => {
			await waitFor('/', 'Overview');
			assert.equal((await request('/content/demo.svg')).status, 404);
			await fs.appendFile(readme, '\n\nUpdated repository snippet');
			await waitFor('/', 'Updated repository snippet');
			const changed = image.replace('Animation', 'Updated');
			await fs.writeFile(demo, changed);
			await waitFor('/', Buffer.from(changed).toString('base64'));
		});
	});
	await t.test('refreshes Python re-export chains, submodules and inherited members', async () => {
		const cwd = path.join(fixture, 'namespace');
		const pkg = path.join(cwd, 'src/handlers/python');
		await fs.mkdir(pkg, { recursive: true });
		await fs.mkdir(path.join(cwd, 'docs'));
		await fs.writeFile(path.join(cwd, 'pyproject.toml'), '[project]');
		await fs.writeFile(
			path.join(cwd, 'docs/index.md'),
			'# ::: handlers.python\n    options:\n        show_submodules: true\n        inherited_members: true'
		);
		await fs.writeFile(
			path.join(pkg, '__init__.py'),
			'"""Python adapter."""\nfrom ._api import *\nfrom ._other import *'
		);
		await fs.writeFile(path.join(pkg, '_api.py'), 'from ._impl import open_handler as connect');
		const impl = path.join(pkg, '_impl.py');
		await fs.writeFile(
			impl,
			'#' + 'x'.repeat(1024 * 1024) + '\ndef open_handler(): """Connect to a handler."""'
		);
		await fs.writeFile(path.join(pkg, '_other.py'), 'from ._extra import *');
		const other = path.join(pkg, '_extra.py');
		await fs.writeFile(
			other,
			'from ._impl import open_handler as connect\nregistry = {"open": connect}\nclass Adapter: """Adapter configuration."""'
		);
		await fs.writeFile(path.join(pkg, '_secret.py'), 'class Secret: pass');
		const utilities = path.join(pkg, 'utilities');
		await fs.mkdir(utilities);
		await fs.writeFile(
			path.join(utilities, '__init__.py'),
			'from ._names import load as fetch\nfrom _storage import archive\ntry: from ._backend import save as store\nexcept ImportError as error: store = get_placeholder_class(error)\nif TYPE_CHECKING or not install_lazy_importer():\n    from ._loader import read as load'
		);
		const storage = path.join(cwd, 'src/_storage');
		await fs.mkdir(storage);
		await fs.writeFile(path.join(storage, '__init__.py'), 'from .records import save as archive');
		const records = path.join(storage, 'records.py');
		await fs.writeFile(records, 'def save(): """Archive a record."""');
		await fs.writeFile(path.join(utilities, '_names.py'), 'def load(): """Fetch a record."""');
		const loader = path.join(utilities, '_loader.py');
		const lazySource =
			'if TYPE_CHECKING:\n    def read(): ...\nelse:\n    def read(): """Load a record."""';
		await fs.writeFile(loader, lazySource);
		const backend = path.join(utilities, '_backend.py');
		await fs.writeFile(backend, 'def save(): """Store a record."""');
		const bundle = path.join(pkg, 'bundle');
		await fs.mkdir(bundle);
		await fs.writeFile(
			path.join(bundle, '__init__.py'),
			'from ._impl import *\n__all__ = list(_impl.__all__) + ["local"]\ndef local(): pass'
		);
		const exportsFile = path.join(bundle, '_impl.py');
		await fs.writeFile(exportsFile, '__all__ = ["read"]\ndef read(): """Read a record."""');
		const base = path.join(pkg, '_base.py');
		await fs.writeFile(base, 'class Base:\n    def close(self): """Close the connection."""');
		const client = path.join(pkg, 'client.py');
		const source = [
			'from ._base import Base',
			'class Client(Base):',
			'    class Options:',
			'        timeout: int = 120',
			'        """Maximum wait in seconds."""',
			'        def __repr__(self):',
			'            """Describe these options."""',
			'            return "internal-value"',
			'        def __bool__(self): return True',
			'    def __init__(self):',
			'        self.region = "internal-value"',
			'        """Preferred service region."""'
		].join('\n');
		await fs.writeFile(client, source);
		await fs.writeFile(
			path.join(cwd, 'docs/guide.md'),
			'# Guide\n\n[Connect][handlers.python.connect] [Bridge][handlers.python._api.connect] [Region][handlers.python.client.Client.region] [Wait][handlers.python.client.Client.Options.timeout] [Describe][handlers.python.client.Client.Options.__repr__] [Close][handlers.python.client.Client.close] [Store][handlers.python.utilities._backend.save] [Load][handlers.python.utilities._loader.read] [Archive][_storage.archive] [Source][_storage.records.save]'
		);
		const plan = JSON.parse((await runNode([cli, 'import', '--write', '--json'], { cwd })).stdout);
		assert.deepEqual(plan.config.pythonPackages, {
			handlers: '../src/handlers',
			_storage: '../src/_storage'
		});
		assert.deepEqual([...plan.errors, ...plan.warnings], []);
		await runNode([cli, 'build', '--strict'], { cwd });
		const home = await fs.readFile(path.join(cwd, 'build/index.html'), 'utf8');
		assert.match(home, /id="handlers\.python\.connect"/);
		assert.match(home, /id="handlers\.python\.Adapter"/);
		assert.match(home, /id="handlers\.python\.utilities\.fetch"/);
		assert.match(home, /id="handlers\.python\.utilities\.store"/);
		assert.match(home, /id="handlers\.python\.utilities\.load"/);
		assert.match(home, /id="handlers\.python\.utilities\.archive"/);
		assert.match(home, /id="handlers\.python\.bundle\.read"/);
		assert.match(home, /id="handlers\.python\.bundle\.local"/);
		assert.match(home, /id="handlers\.python\.client\.Client"/);
		assert.match(home, /id="handlers\.python\.client\.Client\.close"/);
		assert.match(home, /id="handlers\.python\.client\.Client\.region"/);
		assert.match(home, /id="handlers\.python\.client\.Client\.Options\.timeout"/);
		assert.match(home, /id="handlers\.python\.client\.Client\.Options\.__repr__"/);
		assert.doesNotMatch(home, /Secret|show_submodules|internal-value|__bool__/);
		const link = 'href="/#handlers.python.client.Client.region"';
		const nested = 'href="/#handlers.python.client.Client.Options.timeout"';
		const special = 'href="/#handlers.python.client.Client.Options.__repr__"';
		const guide = await fs.readFile(path.join(cwd, 'build/content/guide.html'), 'utf8');
		const connect = 'href="/#handlers.python.connect"';
		const close = 'href="/#handlers.python.client.Client.close"';
		assert.equal(guide.split(connect).length - 1, 2);
		assert.ok(guide.includes(close));
		assert.ok(guide.includes(link));
		assert.ok(guide.includes(nested));
		assert.ok(guide.includes(special));
		assert.ok(guide.includes('href="/#handlers.python.utilities.store"'));
		assert.ok(guide.includes('href="/#handlers.python.utilities.load"'));
		const archive = 'href="/#handlers.python.utilities.archive"';
		assert.equal(guide.split(archive).length - 1, 2);
		const index = (await fs.readdir(path.join(cwd, 'build'))).find((f) =>
			f.startsWith('mark-static-search')
		);
		const search = await fs.readFile(path.join(cwd, 'build', index), 'utf8');
		assert.match(search, /Connect to a handler/);
		assert.match(search, /Adapter configuration/);
		assert.match(search, /Fetch a record/);
		assert.match(search, /Store a record/);
		assert.match(search, /Load a record/);
		assert.match(search, /Archive a record/);
		assert.match(search, /Read a record/);
		assert.match(search, /Close the connection/);
		assert.match(search, /Preferred service region/);
		assert.match(search, /Maximum wait in seconds/);
		assert.match(search, /Describe these options/);
		assert.doesNotMatch(search, /internal-value|__bool__/);
		assert.equal(
			(await fs.readdir(path.join(cwd, 'build'), { recursive: true })).some((file) =>
				file.endsWith('.py')
			),
			false
		);
		await withServer(cli, cwd, ['dev'], async (request, waitFor) => {
			await waitFor('/content/guide', link);
			await waitFor('/content/guide', nested);
			await waitFor('/content/guide', special);
			await waitFor('/content/guide', connect);
			await waitFor('/content/guide', close);
			await waitFor('/content/guide', archive);
			await fs.writeFile(records, 'def save(): """Archive records offline."""');
			const updatedRecords = await waitFor('/', 'Archive records offline');
			assert.doesNotMatch(updatedRecords, /Archive a record\./);
			await fs.writeFile(backend, 'def save(): """Store records offline."""');
			const updatedBackend = await waitFor('/', 'Store records offline');
			assert.doesNotMatch(updatedBackend, /Store a record\./);
			await fs.writeFile(loader, lazySource.replace('Load a record', 'Load a cached record'));
			const updatedLoader = await waitFor('/', 'Load a cached record');
			assert.doesNotMatch(updatedLoader, /Load a record\./);
			await fs.writeFile(exportsFile, '__all__ = ["write"]\ndef write(): pass');
			const updatedBundle = await waitFor('/', 'handlers.python.bundle.write');
			assert.doesNotMatch(updatedBundle, /handlers\.python\.bundle\.read/);
			await fs.writeFile(impl, '#' + 'x'.repeat(2 * 1024 * 1024));
			const oversized = await waitFor('/', 'Python API limit exceeded');
			assert.match(oversized, /handlers\.python\._impl/);
			assert.match(oversized, /2 MiB per Python file/);
			assert.doesNotMatch(oversized, /Connect to a handler/);
			await fs.writeFile(impl, 'def open_handler(): """Open a new handler."""');
			const updatedHandler = await waitFor('/', 'Open a new handler');
			assert.doesNotMatch(updatedHandler, /Python API limit exceeded/);
			await fs.writeFile(base, 'class Base:\n    def reset(self): """Reset the connection."""');
			await waitFor('/', 'Reset the connection');
			const missing = await waitFor(
				'/content/guide',
				'[Close][handlers.python.client.Client.close]'
			);
			assert.match(missing, /Unresolved API cross-reference/);
			assert.match(missing, /1 on this page · 1 in total/);
			await fs.writeFile(base, 'class Base:\n    def close(self): pass');
			const restored = await waitFor('/content/guide', close);
			assert.doesNotMatch(restored, /Unresolved API cross-reference/);
			await fs.writeFile(other, 'def connect(): pass');
			await waitFor('/content/guide', '[Connect][handlers.python.connect]');
			await waitFor('/content/guide', '[Bridge][handlers.python._api.connect]');
			await fs.writeFile(other, '__all__ = []\ndef connect(): pass');
			await waitFor('/content/guide', connect);
			await fs.writeFile(
				client,
				source
					.replace('Preferred', 'Updated')
					.replace('timeout', 'delay')
					.replace('"""Describe these options."""', '')
			);
			await waitFor('/', 'Updated service region');
			await waitFor('/', 'handlers.python.client.Client.Options.delay');
			const changed = await waitFor(
				'/content/guide',
				'[Wait][handlers.python.client.Client.Options.timeout]'
			);
			assert.ok(changed.includes(link));
			assert.ok(!changed.includes(nested));
			assert.ok(!changed.includes(special));
			const extra = path.join(pkg, 'extra.py');
			await fs.writeFile(extra, 'def fetch(): pass');
			await waitFor('/', 'handlers.python.extra.fetch');
			await fs.unlink(extra);
			await fs.writeFile(client, 'class Updated: pass');
			const updated = await waitFor('/', 'handlers.python.client.Updated');
			assert.doesNotMatch(updated, /handlers\.python\.extra|Updated service region/);
			await waitFor('/content/guide', '[Region][handlers.python.client.Client.region]');
			assert.equal((await request('/content/client.py')).status, 404);
		});
	});
	await t.test('previews unresolved links live and keeps the previous build separate', async () => {
		await exerciseSourcePreview(cli, fixture);
	});
	await t.test(
		'shares a review build with marked targets, search and a complete report',
		async () => {
			await exerciseReviewBuild(cli, fixture);
		}
	);
	await t.test(
		'replays project recovery and local repairs from one packaged review report',
		async () => {
			const cwd = path.join(fixture, 'project recovery');
			const docs = path.join(cwd, 'docs');
			await fs.mkdir(path.join(docs, 'latest'), { recursive: true });
			const index = [
				'# Manual',
				'[Mode](ref.md#further-reading) [API](api/classes/Client.md#open-) [Guide](guide.mdx)',
				'[A](https://docs.example.org/a.html) [B](https://docs.example.org/b.html)',
				'[Install](old/install.md) ![Logo](/logo.png)',
				'[Setup](/previous/docs/setup?tab=one#start) [API](/previous/docs/methods)'
			].join('\n\n');
			for (const [file, text] of Object.entries({
				'index.md': index,
				'latest/setup.md': '# Setup\n\n## Start',
				'latest/methods.md': '# Methods',
				'typedoc.json': '{}',
				'a.md': '# A',
				'b.md': '# B',
				'guide.mdx': '# Guide\n\nMDX_BODY_MARKER',
				'hidden.mdx': '---\ndraft: true\n---\n# Hidden',
				'install.md': '# Install',
				'ref.md': '---\nfurther_reading: [https://example.com/start]\n---\n# Reference'
			}))
				await fs.writeFile(path.join(docs, file), text);
			const run = (...args) => runNode([cli, ...args], { cwd });
			const report = () =>
				fs.readFile(path.join(cwd, 'build-review/mark-static-review.html'), 'utf8');
			await run('build', 'docs', '--review', '--base', '/book');
			const before = await report();
			assert.match(before, /recover site images/);
			assert.match(before, /build .\/docs --review --repository/);
			const repo = path.join(cwd, 'private-checkout');
			// Framework metadata comes from the chosen checkout.
			await fs.cp(docs, path.join(repo, 'docs'), { recursive: true });
			await fs.mkdir(path.join(repo, 'public'));
			await fs.writeFile(path.join(repo, 'public/logo.png'), 'image');
			const args = ['docs', '--repository', 'private-checkout'];
			await run('build', ...args, '--review', '--base', '/book');
			const html = await report();
			assert.match(html, /Repository recovery/);
			assert.match(html, /1 image/);
			assert.match(html, /4 project options · 3 local repair options/);
			assert.match(html, /Replace a URL prefix/);
			assert.match(html, /href="\/book\/content\/latest\/setup\?tab=one#start"/);
			assert.match(html, /Hosted API reference/);
			assert.match(html, /Unverified HTTPS destination/);
			assert.match(html, /href="https:\/\/docs.example.org\/api\/classes\/Client.html#open-"/);
			assert.match(html, /Reconstruct generated sections/);
			assert.match(html, /Include MDX as static Markdown/);
			assert.match(html, /JSX components will not run/);
			assert.doesNotMatch(html, /hidden\.mdx|MDX_BODY_MARKER|private-checkout|project recovery/);
			const ids = Array.from(html.matchAll(/name="repair" value="([^"]+)"/g), (match) => match[1]);
			const recovery = ids.filter((id) => id.includes('-'));
			const repairs = ids.filter((id) => !id.includes('-'));
			assert.equal(recovery.length, 4);
			for (const id of recovery) assert.ok(html.includes('href="#proposal-' + id + '"'));
			assert.equal(repairs.length, 3);
			const covered = new Set(html.match(/data-covers="([^"]+)"/)[1].split(' '));
			assert.equal(covered.size, 2);
			await fs.writeFile(
				path.join(cwd, 'review.json'),
				JSON.stringify({ version: 2, repairs: repairs.filter((id) => !covered.has(id)), recovery })
			);
			await run('import', ...args, '--review-file', 'review.json', '--write');
			await run('build', '--base', '/book', '--strict');
			const output = await fs.readFile(path.join(cwd, 'build/index.html'), 'utf8');
			assert.match(output, /href="\/book\/content\/latest\/setup\?tab=one#start"/);
			assert.match(output, /href="\/book\/content\/latest\/methods"/);
			assert.match(output, /href="\/book\/content\/guide"/);
			assert.match(output, /href="\/book\/content\/ref#further-reading"/);
			assert.match(output, /href="https:\/\/docs.example.org\/api\/classes\/Client.html#open-"/);
			assert.match(output, /href="\/book\/content\/install"/);
			assert.doesNotMatch(output, /Guided recovery|mark-static-review/);
			assert.equal(await fs.readFile(path.join(docs, 'index.md'), 'utf8'), index);
		}
	);
	await t.test(
		'repairs grouped website links, images and downloads from a packaged report under a different base',
		async () => {
			const cwd = path.join(fixture, 'trusted website');
			const docs = path.join(cwd, 'docs');
			await fs.mkdir(docs, { recursive: true });
			const index =
				'# Manual\n\n[Feed](/blog/feed.xml) [Again](/blog/feed.xml)\n\n![Logo](/logo.svg) [Download](/logo.svg) [Book](/book.pdf)';
			await fs.writeFile(path.join(docs, 'index.md'), index);
			await fs.writeFile(
				path.join(docs, 'other.md'),
				'# Other\n\n[Feed](/blog/feed.xml) [API](api/sdk/index.md#sdk.Widget) [Legacy](../class/Client.html#old)\n\n![Demo](images/demo.gif)'
			);
			const run = (...args) => runNode([cli, ...args], { cwd });
			const base = 'https://docs.example.org/guide/';
			await run('build', 'docs', '--review', '--base', '/review', '--website', base);
			const read = (file) => fs.readFile(path.join(cwd, 'build-review', file), 'utf8');
			const report = await read('mark-static-review.html');
			assert.match(report, /8 website repair options/);
			assert.match(report, /6 website destinations/);
			assert.match(report, /<option value="\/">Root files only · 2 paths/);
			assert.match(report, /Approve matching paths/);
			assert.match(report, /Exclude path/);
			assert.match(await read('mark-static-review.js'), /website-folder/);
			assert.match(report, /href="#review-steps"[^>]+>Check selection/);
			assert.match(report, /Verify online before saving/);
			assert.match(report, /Copy verification command/);
			assert.match(report, /Copy offline command/);
			assert.match(report, /A failed check blocks the entire write/);
			assert.match(await read('mark-static-review.js'), /--verify-website/);
			assert.match(report, /value="images\/demo.gif" data-asset="image"/);
			assert.match(report, /value="book.pdf" data-asset="pdf"/);
			assert.doesNotMatch(report, /<img\b/i);
			assert.doesNotMatch(report, /local repair option|project option/);
			assert.match(report, /id="website-base"[^>]+value="https:\/\/docs.example.org\/guide\/"/);
			assert.match(report, /Select all 2 sources/);
			assert.match(report, /value="api\/sdk\/#sdk.Widget"/);
			assert.match(report, /Enter a replacement path/);
			assert.match(await read('mark-static-review.js'), /review-website\.js/);
			assert.match(await read('review-website.js'), /websitePath/);
			const links = Array.from(
				report.matchAll(
					/name="website" value="([a-f0-9]{20})".*?· <code><bdi>([^<]+)<\/bdi><\/code>/g
				),
				([, id, target]) => {
					assert.ok(report.includes('href="#website-' + id + '"'));
					if (target === '/logo.svg') return { id, path: 'media/logo.webp' };
					return target.includes('Client.html') ? { id, path: 'reference/client#new' } : { id };
				}
			);
			assert.equal(links.length, 8);
			await fs.writeFile(
				path.join(cwd, 'review.json'),
				JSON.stringify({ version: 3, repairs: [], recovery: [], website: { base, links } })
			);
			await run('import', 'docs', '--review-file', 'review.json', '--website', base, '--write');
			await run('build', '--strict', '--base', '/book');
			const built = (file) => fs.readFile(path.join(cwd, 'build', file), 'utf8');
			assert.equal(
				(await built('index.html')).split('href="' + base + 'blog/feed.xml"').length - 1,
				2
			);
			const other = await built('content/other.html');
			assert.ok(other.includes('src="' + base + 'images/demo.gif"'));
			const home = await built('index.html');
			for (const attr of ['src', 'href'])
				assert.ok(home.includes(attr + '="' + base + 'media/logo.webp"'));
			assert.ok(home.includes('href="' + base + 'book.pdf"'));
			for (const url of ['api/sdk/#sdk.Widget', 'blog/feed.xml', 'reference/client#new'])
				assert.ok(other.includes('href="' + base + url + '"'));
			assert.equal(await exists(path.join(cwd, 'build/review-website.js')), false);
			assert.equal(await fs.readFile(path.join(docs, 'index.md'), 'utf8'), index);
		}
	);
	await t.test(
		'builds imported component anchors and homepage fragments under a base path',
		async () => {
			const cwd = path.join(fixture, 'component anchors');
			const docs = path.join(cwd, 'docs');
			await fs.mkdir(path.join(docs, 'api'), { recursive: true });
			const intro = '---\nslug: /\n---\n# Introduction\n\n## Limits\n\n[Size](api/options.md#size)';
			const options = [
				"import Reference from '@site/components/reference';",
				'# Options',
				'| Key | Details |\n| --- | --- |\n| <Reference id="size">Size</Reference> | [Limits](../?mode=all#limits) |'
			].join('\n\n');
			await fs.writeFile(path.join(docs, 'intro.md'), intro);
			await fs.writeFile(path.join(docs, 'api/options.md'), options);
			await runNode([cli, 'check', 'docs'], { cwd });
			await runNode([cli, 'build', 'docs', '--strict', '--base', '/book'], { cwd });
			const read = (file) => fs.readFile(path.join(cwd, 'build', file), 'utf8');
			assert.match(await read('index.html'), /class="ms-start"/);
			assert.match(await read('content/intro.html'), /href="\/book\/content\/api\/options#size"/);
			const api = await read('content/api/options.html');
			assert.match(api, /<span id="size">Size<\/span>/);
			assert.match(api, /href="\/book\/content\/intro\?mode=all#limits"/);
			assert.doesNotMatch(api, /import Reference|<Reference|data-ms-unresolved/);
			assert.equal(await fs.readFile(path.join(docs, 'intro.md'), 'utf8'), intro);
			assert.equal(await fs.readFile(path.join(docs, 'api/options.md'), 'utf8'), options);
		}
	);
	await t.test('builds automatic homepages with edition and deployment paths', async () => {
		const cwd = path.join(fixture, 'automatic home');
		const content = path.join(cwd, 'docs');
		await fs.mkdir(path.join(content, 'de'), { recursive: true });
		await fs.writeFile(
			path.join(cwd, 'markstatic.config.js'),
			"export default { site: { name: 'Manual' }, locales: ['en', 'de'] };"
		);
		await fs.writeFile(
			path.join(content, 'api.md'),
			'# API\n\nThe reference.\n\n| Example |\n| --- |\n| Prefix(\\`http://example.org\\`) |\n\n### ::: sdk.Client\n    options:\n        heading_level: 2'
		);
		await fs.writeFile(
			path.join(content, 'sdk.py'),
			'class Client:\n    """See [run][sdk.Client.run]."""\n    def run(self): pass'
		);
		await fs.writeFile(
			path.join(content, 'intro.md'),
			'---\nslug: begin\ndescription: "Read <b>this</b> first."\n---\n# Getting Started\n\n[Start here][sdk.Client.run]'
		);
		await fs.writeFile(
			path.join(content, 'de/index.md'),
			'---\ntitle: Handbuch\n---\n<script setup>throw Error("UNSAFE")</script>\n\n<Home />'
		);
		await fs.writeFile(path.join(content, 'de/start.md'), '# Erste Schritte\n\nStarten Sie hier.');
		await runNode([cli, 'check'], { cwd });
		await runNode([cli, 'build', '--base', '/book', '--strict'], { cwd });
		const read = (file) => fs.readFile(path.join(cwd, 'build', file), 'utf8');
		assert.match(
			await read('content/begin.html'),
			/href="\/book\/content\/api#sdk.Client.run">Start here<\/a>/
		);
		const api = await read('content/api.html');
		assert.match(api, /href="#sdk.Client.run">run<\/a>/);
		assert.match(api, /<h3 id="sdk.Client">/);
		assert.match(api, /<h4 id="sdk.Client.run">/);
		assert.doesNotMatch(api, /data-ms-api|::: sdk.Client|heading_level/);
		assert.match(
			await read('content/api.html'),
			/Prefix\(`<a href="http:\/\/example.org"[^>]*>http:\/\/example.org<\/a>`\)/
		);
		const root = await read('index.html');
		assert.match(root, /<title>Manual<\/title>/);
		assert.match(root, /class="ms-start" href="\/book\/content\/begin"/);
		assert.match(root, /Read &lt;b.*this.*first\./);
		assert.match(root, /class="ms-topic" href="\/book\/content\/api"/);
		assert.doesNotMatch(root, /Hier starten|<b>this/);
		const de = await read('content/de.html');
		assert.match(de, /Hier starten/);
		assert.match(de, /class="ms-start" href="\/book\/content\/de\/start"/);
		assert.doesNotMatch(de, /UNSAFE|<Home|class="ms-topic"/);
		assert.match(await read('content/de/start.html'), /<p>Starten Sie hier\.<\/p>/);
		assert.deepEqual((await fs.readdir(content)).sort(), ['api.md', 'de', 'intro.md', 'sdk.py']);
	});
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
		await runPnpm(['build'], {
			cwd: targetDir,
			env: { BASE_PATH: basePath, MARK_STATIC_SITE_URL: 'https://docs.example.org/' }
		});
		const index = await fs.readFile(path.join(targetDir, 'build/llms.txt'), 'utf8');
		assert.ok(
			index.includes(
				'https://docs.example.org' + basePath + '/mark-static-markdown/content/welcome.md'
			)
		);
		assert.doesNotMatch(index, /Hidden draft/);
		const sitemap = await fs.readFile(path.join(targetDir, 'build/sitemap.xml'), 'utf8');
		assert.ok(sitemap.includes('https://docs.example.org' + basePath + '/content/welcome'));
		assert.doesNotMatch(sitemap, /draft/);
		assert.equal(
			await exists(path.join(targetDir, 'build/mark-static-markdown/content/draft.md')),
			false
		);

		const home = await fs.readFile(path.join(targetDir, 'build/index.html'), 'utf8');
		assert.equal(await exists(path.join(targetDir, 'build/content/draft.md')), false);
		assert.equal(await exists(path.join(targetDir, 'build/content/01.Welcome.md')), false);
		const guide = await fs.readFile(
			path.join(targetDir, 'build/content/guides/authoring-content.html'),
			'utf8'
		);
		assert.ok(home.includes(`href="${basePath}/content/welcome"`));
		assert.match(guide, /data-ms-theme="mono"/);
		assert.match(guide, /data-ms-background="none"/);
		await checkReadingStyles(path.join(targetDir, 'build'), guide, basePath);
		assert.ok(guide.includes(`href="${basePath}/content/guides/authoring-content"`));
		assert.match(guide, /aria-current="page"/);
		assert.match(guide, /href="#authoring-content"/);
		assert.match(guide, /<nav [^>]*aria-label="On this page"/);
		assert.equal(guide.match(/aria-current="location"/g)?.length, 1);
		assert.doesNotMatch(guide, /masthead|Search docs|class="library /);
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
	assert.equal(generatedPackage.scripts['publishing:check'], undefined);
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
				'staticMdx: true,',
				"versions: ['stable', { id: 'v1', label: '1.x' }],",
				"fallbackTitles: {'v1/en/more.md': 'Old details'},",
				"redirects: {'/legacy': 'en/more.md', '/legacy#v1': 'v1/en/index.md#edition-en-v1'},",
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
			'export default { transformMarkdown(md, {file, locale, version, options}) {',
			' if (file === "v1/en/index.md") console.log("Transforming edition homepage");',
			' return md.replace("EDITION", format(options.label, locale, version));',
			'} };'
		].join('\n'),
		'plugins/.env': 'PRIVATE',
		'docs/en/index.md': '# EDITION\n\n[Details](more.md)',
		'docs/en/more.md': '---\ntranslationKey: reference\n---\n# Details\n\n## Page',
		'docs/ar/مرجع.mdx': '---\ntranslationKey: reference\n---\n# EDITION',
		'docs/v1/index.md': '# EDITION',
		'docs/v1/en/index.md': '# EDITION\n\n![Chart](chart.png)',
		'docs/v1/en/chart.png': 'old chart',
		'docs/v1/en/more.md': '---\ntranslationKey: reference\n---\n- Legacy options'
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
	const { stdout } = await run('build', '--out-dir', 'site');
	assert.equal(stdout.match(/Transforming edition homepage/g)?.length, 1, stdout);
	await verifyEditions(path.join(cwd, 'site'));
}

async function verifyEditions(output) {
	const read = (file) => fs.readFile(path.join(output, file), 'utf8');
	const legacy = await read('legacy.html');
	assert.equal(legacy, await read('legacy/index.html'));
	assert.match(legacy, /rel="canonical" href="\/custom\/content\/en\/more"/);
	assert.match(legacy, /"v1","\/custom\/content\/v1\/en#edition-en-v1"/);
	const indexes = (await fs.readdir(output)).filter((file) =>
		file.startsWith('mark-static-search-')
	);
	assert.equal(indexes.length, 5);
	const groups = await Promise.all(indexes.map(async (file) => JSON.parse(await read(file))));
	const archivedEnglish = groups.find((group) =>
		group.some(([route]) => route === '/content/v1/en')
	);
	assert.deepEqual(
		archivedEnglish.map(([route]) => route),
		['/content/v1/en', '/content/v1/en/more']
	);
	assert.match(JSON.stringify(archivedEnglish), /Edition en v1/);
	assert.doesNotMatch(JSON.stringify(archivedEnglish), /Getting started|Edition en stable/);
	const page = await read('content/en/more.html');
	assert.match(page, /<html lang="en" dir="ltr">/);
	assert.match(page, /hreflang="de" href="\/custom\/content\/reference"/);
	assert.match(page, /href="\/custom\/content\/v1\/en\/more"/);
	assert.match(page, /Pages 2/);
	assert.equal(page.match(/ id="page"/g)?.length, 1);
	assert.match(page, /<h2 id="page">Page/);
	const mainId = page.match(/<main id="([^"]+)"/)?.[1];
	assert.ok(mainId && page.includes('href="#' + mainId + '"'));
	assert.doesNotMatch(page, /Getting started|Old details/);
	const arabic = await read('content/ar/مرجع.html');
	assert.match(arabic, /<html lang="ar" dir="rtl">/);
	assert.match(arabic, /aria-label="اللغة"/);
	assert.match(arabic, /href="\/custom\/content\/v1"/);
	assert.match(await read('content/reference.html'), /Auf dieser Seite/);
	const archived = await read('content/v1/en.html');
	assert.match(await read('content/v1/en/more.html'), /<title>Old details \| Our Manual<\/title>/);
	assert.match(archived, /<h1 id="edition-en-v1">Edition en v1/);
	assert.match(archived, /src="\/custom\/content\/v1\/en\/chart.png"/);
	assert.equal(await read('content/v1/en/chart.png'), 'old chart');
	for (const file of await fs.readdir(output, { recursive: true })) {
		if (/\.mdx?$/i.test(file)) assert.match(file, /^mark-static-markdown[/\\].+\.md$/);
		if (/\.(html|js|json|md|txt|xml)$/.test(file))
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
	const { stdout } = await runPnpm(['build'], { cwd });
	assert.equal(stdout.match(/Transforming edition homepage/g)?.length, 1, stdout);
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
	assert.match(await read('static/content/ar/مرجع.mdx'), /EDITION/);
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
	await fs.mkdir(path.join(docs, 'public'));
	await fs.mkdir(path.join(docs, 'reference'));
	const files = {
		'index.md':
			'# Manual\n\n[Getting started](./guides/getting-started.md#setup)\n\n![Logo](/logo.png)',
		'public/logo.png': 'logo',
		'guides/getting-started.md': [
			'# Getting started',
			'',
			'## Install tools {#setup}',
			'',
			'::: code-group',
			'```sh [npm]',
			'npm install',
			'```',
			'```sh [pnpm]',
			'pnpm install',
			'```',
			':::',
			'',
			'::: tabs',
			'== Options',
			':::tip',
			'[Options](/docs/reference#options)',
			':::',
			'== Diagram',
			'![Diagram](./diagram.png)',
			'<img src="/old/site/guides/screen%201.webp?v=2#light" alt="Screen">',
			':::'
		].join('\n'),
		'reference.md':
			'---\nslug: reference\n---\n# Reference\n\n<a id="options"></a>\n\n## Options\n\nUse `uniqueSearchOption`.\n\n![Screen](./reference/screenshot.png)\n\n[Home](./index.md)',
		'reference/screenshot.png': 'screenshot',
		'reference/unused.png': 'unused',
		'guides/diagram.png': 'diagram',
		'guides/screen 1.webp': 'screen',
		'draft.md': '---\ndraft: true\n---\n# HIDDEN_DRAFT_MARKER\n\n![Hidden](private.png)',
		'private.png': 'PRIVATE_IMAGE_MARKER'
	};
	for (const [file, text] of Object.entries(files)) await fs.writeFile(path.join(docs, file), text);
	const plan = JSON.parse((await runNode([cli, 'import', '--json'], { cwd })).stdout);
	assert.equal(plan.config.imageRoot, 'public');
	assert.equal(plan.imageRepairs[0].to, 'guides/screen 1.webp');
	assert.equal(plan.pages, 3);
	assert.deepEqual([...plan.errors, ...plan.warnings], []);
	const output = path.join(cwd, 'site');
	const build = () =>
		runNode([cli, 'build', 'docs', '--base', '/manual', '--out-dir', 'site'], { cwd });
	await build();
	const read = (file) => fs.readFile(path.join(output, file), 'utf8');
	const home = await read('index.html');
	assert.match(home, /<h1 id="manual">Manual<\/h1>/);
	assert.match(home, /rel="next" href="\/manual\/content\/guides\/getting-started"/);
	assert.doesNotMatch(home, /rel="prev"/);
	assert.match(home, /data-ms-theme="default"/);
	assert.match(home, /data-ms-background="none"/);
	await checkReadingStyles(output, home, '/manual');
	assert.match(home, /href="\/manual\/mark-static-icons\/css\/all\.min\.css"/);
	const icons = await read('mark-static-icons/css/all.min.css');
	assert.match(icons, /fa-solid/);
	for (const [, font] of icons.matchAll(/url\(\.\.\/webfonts\/([\w.-]+)\)/g))
		assert.ok(await exists(path.join(output, 'mark-static-icons/webfonts', font)), font);
	assert.match(home, /src="\/manual\/content\/logo.png"/);
	assert.equal(await read('content/logo.png'), 'logo');
	assert.match(home, /href="\/manual\/content\/guides\/getting-started#setup"/);
	const guide = await read('content/guides/getting-started.html');
	assert.match(guide, /<h2 id="setup">Install tools<\/h2>/);
	assert.match(
		guide,
		/<\/h2><a class="ms-heading-anchor" href="#setup" aria-label="Link to Install tools"/
	);
	assert.match(guide, /<nav [^>]*aria-label="Article navigation"/);
	assert.match(guide, /rel="prev" href="\/manual\/"/);
	assert.match(guide, /rel="next" href="\/manual\/content\/reference"/);
	assert.match(guide, /data-ms-notice="tip"/);
	assert.match(guide, /data-ms-panel="pnpm"/);
	assert.equal(guide.match(/<button type="button" class="ms-copy-code" hidden/g)?.length, 2);
	assert.match(guide, /pnpm install\n<\/code><\/pre><button [^>]+aria-label="Copy code"/);
	assert.match(guide, /data-ms-panel="Diagram"/);
	assert.match(guide, /href="\/manual\/content\/reference#options"/);
	assert.match(guide, /src="\/manual\/content\/guides\/diagram.png"/);
	assert.equal(await read('content/guides/diagram.png'), 'diagram');
	assert.match(guide, /src="\/manual\/content\/guides\/screen%201\.webp\?v=2#light"/);
	assert.equal(await read('content/guides/screen 1.webp'), 'screen');
	assert.equal(await exists(path.join(output, 'content/old')), false);
	const referencePage = await read('content/reference.html');
	assert.match(referencePage, /src="\/manual\/content\/reference\/screenshot\.png"/);
	assert.equal(await read('content/reference/screenshot.png'), 'screenshot');
	assert.equal(await exists(path.join(output, 'content/reference/unused.png')), false);
	assert.match(referencePage, /href="\/manual\/">Home/);
	assert.equal(referencePage.match(/\bid="options"/g)?.length, 1);
	assert.match(referencePage, /<h2 id="options">Options<\/h2>/);
	assert.match(referencePage, /rel="prev" href="\/manual\/content\/guides\/getting-started"/);
	assert.doesNotMatch(referencePage, /rel="next"/);
	const indexes = (await fs.readdir(output)).filter((file) =>
		file.startsWith('mark-static-search-')
	);
	assert.equal(indexes.length, 1);
	const sections = new Map(JSON.parse(await read(indexes[0])));
	assert.doesNotMatch(JSON.stringify([...sections]), /Link to Install tools|Copy code/);
	assert.equal(
		sections.get('/content/reference').find((part) => part.text.includes('uniqueSearchOption')).id,
		'options'
	);
	for (const file of await fs.readdir(output, { recursive: true })) {
		if (file.endsWith('.md')) assert.match(file, /^mark-static-markdown[/\\]/);
		assert.doesNotMatch(file, /private\.png|draft\.(?:html|md)/);
		if (file.endsWith('.js')) assert.doesNotMatch(await read(file), /uniqueSearchOption/);
		if (/\.(html|js|json|css|md|txt|xml)$/.test(file))
			assert.doesNotMatch(
				await read(file),
				/HIDDEN_DRAFT_MARKER|PRIVATE_IMAGE_MARKER|data-ms-unresolved|Unresolved links and images|mark-static-review\.html|Review build|noindex, nofollow/
			);
	}
	const reference = path.join(docs, 'reference.md');
	await fs.writeFile(reference, files['reference.md'] + '\n\n[Broken](https://example.org:bad/)');
	const invalidUrl = /reference\.md: Invalid link URL: https:\/\/example\.org:bad\//;
	await assert.rejects(runNode([cli, 'check'], { cwd }), invalidUrl);
	await assert.rejects(build(), invalidUrl);
	assert.equal(await read('index.html'), home);
	await fs.writeFile(reference, '# Reference\n\n## Renamed');
	await assert.rejects(build(), /heading link target not found/);
	assert.equal(await read('index.html'), home);
	const incomplete = files['reference.md'] + '\n\n{{ render_example() }}';
	await fs.writeFile(reference, incomplete);
	const review = /reference\.md: unexpanded template call: render_example\(\)/;
	const report = JSON.parse((await runNode([cli, 'import', '--json'], { cwd })).stdout);
	assert.deepEqual(report.contentIssues, [
		{ source: 'reference.md', kind: 'template-call', target: 'render_example', occurrences: 1 }
	]);
	await assert.rejects(runNode([cli, 'check'], { cwd }), review);
	await assert.rejects(runNode([cli, 'build', '--strict'], { cwd }), review);
	await fs.writeFile(reference, incomplete + '\n\n[Stale](#old) [Outside](../README.md)');
	await assert.rejects(runNode([cli, 'check'], { cwd }), /#old/);
	await assert.rejects(runNode([cli, 'build', '--strict'], { cwd }), /#old/);
	const { stderr } = await build();
	assert.match(stderr, review);
	assert.match(stderr, /Warning: reference.md:.*#old/);
	assert.match(stderr, /Warning: reference.md:.*README.md/);
	const imported = await read('content/reference.html');
	assert.match(imported, /\{\{ render_example\(\) \}\}/);
	assert.doesNotMatch(imported, /Content and link issues|unexpanded template call/i);
	assert.match(imported, /<span>Stale<\/span> <span>Outside<\/span>/);
	assert.doesNotMatch(imported, /Unresolved links and images|data-ms-unresolved/);
	assert.doesNotMatch(imported, /href="(#old|\.\.\/README.md)"/);
	await fs.writeFile(reference, files['reference.md']);
	assert.deepEqual((await fs.readdir(cwd)).sort(), ['docs', 'site']);
	await fs.writeFile(
		path.join(cwd, 'markstatic.config.js'),
		`export default {
		site: {name: 'Our Manual', basePath: '/custom', language: 'de', repositoryUrl: 'https://github.com/acme/manual'},
		imageRoot: 'public',
		repositoryLinks: {example: 'example/', 'example/demo.html': 'example/demo.html'},
		externalLinks: {'CHANGELOG.md': 'https://example.org/releases'},
		fallbackImageAlts: {'README.md': {'https://example.org/logo.svg': 'Sponsor'}},
		fragmentAliases: {'README.md#previous': '#just-one-page'},
		redirects: {'/old-home': '/'},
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
	await fs.mkdir(path.join(single, 'public'), { recursive: true });
	await fs.writeFile(
		path.join(single, 'README.md'),
		'<h1 id="just-one-page">Just one page</h1>\n\n[Jump](#previous) [Folder](/example) [Demo](/example/demo.html)\n\n[Changes](CHANGELOG.md) ![](https://example.org/logo.svg)\n\n## One\n\n### Example\n\n## Two\n\n### Example'
	);
	await runNode([cli, 'check', 'single'], { cwd });
	await runNode(
		[
			cli,
			'build',
			'single',
			'--strict',
			'--out-dir',
			'site',
			'--theme',
			'forest',
			'--name',
			'Branded'
		],
		{ cwd }
	);
	const singlePage = await read('index.html');
	assert.match(await read('old-home.html'), /rel="canonical" href="\/custom\/"/);
	assert.match(singlePage, /<title>Just one page \| Branded<\/title>/);
	assert.match(singlePage, /id="example-1"/);
	assert.match(singlePage, /href="#just-one-page">Jump/);
	assert.match(singlePage, /href="https:\/\/example.org\/releases"/);
	assert.match(singlePage, /alt="Sponsor"/);
	assert.match(singlePage, /href="https:\/\/github.com\/acme\/manual\/tree\/HEAD\/example">Folder/);
	assert.match(
		singlePage,
		/href="https:\/\/github.com\/acme\/manual\/blob\/HEAD\/example\/demo.html">Demo/
	);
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

async function withServer(cli, cwd, args, verify) {
	const child = spawn(process.execPath, [cli, ...args, '--port', '0', '--host', '127.0.0.1'], {
		cwd,
		env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
	});
	let logs = '';
	child.stdout.on('data', (chunk) => (logs += chunk));
	child.stderr.on('data', (chunk) => (logs += chunk));
	const exit = once(child, 'exit');
	try {
		const deadline = Date.now() + 60000;
		while (!logs.includes('http://127.0.0.1:') && child.exitCode === null && Date.now() < deadline)
			await delay(100);
		const base = logs.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
		assert.ok(base, logs);
		const request = (route) =>
			globalThis.fetch(base + route, { signal: globalThis.AbortSignal.timeout(20000) });
		async function waitFor(route, expected) {
			for (let attempt = 0; attempt < 50; attempt++) {
				await delay(200);
				const html = await (await request(route)).text();
				if (html.includes(expected)) return html;
			}
			assert.fail(`Missing ${expected} at ${route}\n${logs}`);
		}

		await verify(request, waitFor, () => logs);
	} finally {
		child.kill('SIGTERM');
		await exit;
	}
}

async function exerciseDevServer(cli, cwd, reference, header) {
	const original = await fs.readFile(reference, 'utf8');
	const component = await fs.readFile(header, 'utf8');
	const diagram = path.join(cwd, 'docs/guides/diagram.png');

	try {
		await withServer(cli, cwd, ['dev'], async (request, waitFor) => {
			const home = await (await request('/')).text();
			assert.match(home, /<h1 id="manual">Manual/);
			assert.match(home, /Portal for Our Manual/);
			assert.match(home, /data-ms-theme="mono"/);
			assert.match(home, /href="\/mark-static-icons\/css\/all\.min\.css"/);
			assert.match(home, /\.page-content h2/);
			const icons = await (await request('/mark-static-icons/css/all.min.css')).text();
			assert.match(icons, /\.fa-solid/);
			const font = icons.match(/url\(\.\.\/webfonts\/(fa-solid-[\w.-]+)\)/)?.[1];
			assert.ok(font);
			assert.equal((await request('/mark-static-icons/webfonts/' + font)).status, 200);
			assert.match(await (await request('/old-home/?query=1')).text(), /rel="canonical" href="\/"/);
			assert.equal((await request('/content/draft.md')).status, 404);
			assert.equal((await request('/content/reference.md')).status, 404);
			assert.equal(await (await request('/content/reference/screenshot.png')).text(), 'screenshot');
			assert.equal((await request('/content/reference/unused.png')).status, 404);
			assert.equal(await (await request('/content/guides/diagram.png')).text(), 'diagram');
			assert.equal(await (await request('/content/guides/screen%201.webp')).text(), 'screen');
			await fs.appendFile(reference, '\n\nReloaded document');
			await waitFor('/content/reference', 'Reloaded document');
			await fs.writeFile(diagram, 'new image');
			await waitFor('/content/guides/diagram.png', 'new image');
			await fs.writeFile(header, component.replace('Portal for', 'Edited header for'));
			await waitFor('/', 'Edited header for Our Manual');
			await fs.writeFile(reference, '# Reference');
			const broken = await waitFor('/content/guides/getting-started', 'data-ms-unresolved="link"');
			assert.match(broken, /heading link target not found/);
			assert.doesNotMatch(broken, /href="\/content\/reference#options"/);
			await fs.writeFile(reference, original);
			const restored = await waitFor(
				'/content/guides/getting-started',
				'href="/content/reference#options"'
			);
			assert.doesNotMatch(restored, /data-ms-unresolved="|Unresolved links and images/);
		});
	} finally {
		await fs.writeFile(reference, original);
		await fs.writeFile(header, component);
		await fs.writeFile(diagram, 'diagram');
	}
}

async function exerciseReviewBuild(cli, fixture) {
	const cwd = path.join(fixture, 'static review');
	const docs = path.join(cwd, 'docs');
	await fs.mkdir(docs, { recursive: true });
	await fs.mkdir(path.join(cwd, 'build'));
	await fs.writeFile(path.join(cwd, 'build/index.html'), 'Last good build');
	await fs.writeFile(path.join(cwd, 'build/.mark-static-build'), 'mark-static\n');
	const lost = Array.from({ length: 22 }, (_, i) => '[Link](lost-' + i + '.md)');
	const home = [
		'# Manual',
		'[**One**](lost-0.md) [Guide](guide.md#start) [Missing section](guide.md#gone)',
		'![Example](absent.png) ![Chart](/chart.png) [Draft](draft.md)',
		'[Installation](guide.md#instalation) [Guide](old/guide.md) [Again](old/guide.md)',
		'![Original](img/diagram.png) ![Moved](lost/diagram.png)',
		'[Old](/old-guide) [Malformed](https://bad.example:port/)',
		'<a href="missing&quot;&gt;&lt;script&gt;bad&lt;/script&gt;">Unsafe</a>',
		lost.join(' ')
	].join('\n\n');
	const guide =
		'---\nredirect_from: /old-guide\n---\n# Guide\n\n## Start\n\nSearchableMarker [Here](#old)\n\n## Installation {#first}\n\n{{ draw() }}\n\n--8<-- "empty.py"\n\n<div>\n--8<-- "raw.py"\n</div>';
	await fs.writeFile(path.join(docs, 'empty.py'), '');
	await fs.writeFile(path.join(docs, 'index.md'), home);
	await fs.writeFile(path.join(docs, 'guide.md'), guide);
	await fs.writeFile(path.join(docs, 'draft.md'), '---\ndraft: true\n---\n# HIDDEN_DRAFT_MARKER');
	await fs.mkdir(path.join(docs, 'public'));
	await fs.writeFile(path.join(docs, 'public/chart.png'), 'chart');
	await fs.mkdir(path.join(docs, 'img'));
	await fs.writeFile(path.join(docs, 'img/diagram.png'), 'diagram');
	const run = (...args) => runNode([cli, 'build', 'docs', ...args], { cwd });
	await assert.rejects(run(), /link target not found/);
	const { stdout, stderr } = await run('--review', '--base', '/book');
	assert.match(stdout, /Built review site.*build-review/);
	assert.match(stdout, /mark-static-review\.html/);
	assert.match(stderr, /Review build · \d+ errors/);
	const out = path.join(cwd, 'build-review');
	const read = (file) => fs.readFile(path.join(out, file), 'utf8');
	const page = await read('index.html');
	const report = await read('mark-static-review.html');
	assert.match(page, /Review build/);
	assert.match(page, /name="robots" content="noindex, nofollow"/);
	assert.match(page, /href="\/book\/mark-static-review\.html"/);
	assert.match(page, /Showing 20 of \d+ targets/);
	assert.match(page, /id="ms-unresolved-1" data-ms-unresolved="link"/);
	assert.match(page, /<strong>One<\/strong>/);
	assert.match(page, /Missing image.*Example/);
	assert.match(page, /href="\/book\/content\/guide#start"/);
	assert.match(page, /src="\/book\/content\/chart.png"/);
	assert.doesNotMatch(
		page,
		/href="(?:lost-|https:\/\/bad)|src="absent|href="[^"]*#gone"|HIDDEN_DRAFT_MARKER/
	);
	assert.match(report, /href="\/book\/#ms-unresolved-1"/);
	assert.match(report, /lost-0\.md.*× 2/);
	assert.match(report, /lost-21\.md/);
	assert.match(report, /href="\/book\/content\/guide#ms-unresolved-1"/);
	assert.match(report, /Unexpanded template call draw/);
	assert.match(report, /Empty or altered code snippet empty\.py/);
	assert.match(report, /Unexpanded snippet directive raw\.py/);
	assert.match(report, /Move the snippet to a Markdown block/);
	assert.match(report, /&lt;script&gt;/);
	const script = '<script type="module" src="./mark-static-review.js"></script>';
	assert.ok(report.includes(script));
	assert.doesNotMatch(
		report.replace(script, ''),
		/<script|HIDDEN_DRAFT_MARKER|static review\/docs/
	);
	assert.match(report, /id="website-base"[^>]+value=""/);
	assert.match(report, /Try the trusted website/);
	assert.match(report, /4 local repair options · 1 page-only option/);
	assert.match(report, /Use page without section/);
	assert.match(report, /Include repair for all 2 occurrences/);
	assert.match(report, /href="\/book\/content\/guide#first"/);
	assert.match(report, /Suggested destination.*href="\/book\/content\/guide"/);
	assert.match(report, /href="\/book\/content\/img\/diagram.png"/);
	assert.match(report, /--repair-link [a-f0-9]{12}=destination/);
	assert.match(report, /Correct the URL/);
	assert.match(report, /Expand templates before importing/);
	assert.match(report, /--review-file mark-static-repairs.json --dry-run/);
	assert.doesNotMatch(page, /mark-static-repairs|mark-static-review\.js|--repair-link/);
	const ids = Array.from(
		report.matchAll(/name="repair" value="([a-f0-9]{20})"/g),
		(match) => match[1]
	);
	assert.equal(ids.length, 4);
	const selection = { version: 1, repairs: ids };
	await fs.writeFile(path.join(cwd, 'repairs.json'), JSON.stringify(selection));
	const preview = await runNode(
		[cli, 'import', 'docs', '--review-file', 'repairs.json', '--dry-run', '--json'],
		{ cwd }
	);
	const plan = JSON.parse(preview.stdout);
	assert.equal(plan.appliedRepairs.length, 4);
	assert.equal(plan.beforeRepairs.errors - plan.errors.length, 5);
	assert.equal(await exists(path.join(cwd, 'markstatic.config.js')), false);
	assert.doesNotMatch(
		await read('mark-static-review.js'),
		/lost-21|HIDDEN_DRAFT_MARKER|static review\/docs/
	);
	assert.equal(await exists(path.join(out, 'content/draft.html')), false);
	assert.match(await read('old-guide.html'), /\/book\/content\/guide/);
	const index = (await fs.readdir(out)).find((file) => file.startsWith('mark-static-search-'));
	const search = await read(index);
	assert.match(search, /SearchableMarker/);
	assert.doesNotMatch(search, /lost-21|HIDDEN_DRAFT_MARKER|Missing image|ms-unresolved/);
	assert.equal(await fs.readFile(path.join(docs, 'index.md'), 'utf8'), home);
	await fs.writeFile(path.join(docs, 'index.md'), home + '\n\n{{#include index.md}}');
	await assert.rejects(run('--review'), /circular include/);
	assert.equal(await read('index.html'), page);
	assert.equal(await read('mark-static-review.html'), report);
	assert.equal(await fs.readFile(path.join(cwd, 'build/index.html'), 'utf8'), 'Last good build');

	// Serve the snapshot without sources or a working project config.
	await fs.rename(docs, path.join(cwd, 'moved'));
	await fs.writeFile(path.join(cwd, 'markstatic.config.js'), 'throw Error("must skip config")');
	await withServer(cli, cwd, ['preview', '--review'], async (request) => {
		assert.equal(await (await request('/book/')).text(), page);
		assert.equal(await (await request('/book/mark-static-review.html')).text(), report);
		assert.equal(
			await (await request('/book/mark-static-review.js')).text(),
			await read('mark-static-review.js')
		);
		assert.equal(await (await request('/book/' + index)).text(), search);
		assert.equal(await (await request('/book/content/chart.png')).text(), 'chart');
		assert.match(await (await request('/book/content/guide')).text(), /Review build/);
		assert.equal((await request('/book/content/draft.md')).status, 404);
	});
	await fs.rename(path.join(cwd, 'moved'), docs);
	await fs.writeFile(path.join(cwd, 'markstatic.config.js'), 'export default { strict: true };');
	await fs.writeFile(
		path.join(docs, 'index.md'),
		'# Ready\n\n[Next](guide.md) ![](public/chart.png)'
	);
	await fs.writeFile(path.join(docs, 'guide.md'), '# Next');
	await assert.rejects(run(), /image is missing alt text/);
	await run('--review', '--out-dir', 'build-review');
	assert.match(await read('mark-static-review.html'), /No link or content issues/);
	assert.doesNotMatch(await read('mark-static-review.html'), /<script|Download selection/);
	assert.equal(await exists(path.join(out, 'mark-static-review.js')), false);
	assert.match(await read('mark-static-review.html'), /image is missing alt text/);
	assert.match(await read('mark-static-review.html'), /Describe the image in Markdown/);
	assert.match(await read('index.html'), /Review build/);
	assert.doesNotMatch(await read('index.html'), /data-ms-unresolved="|lost-0/);
	assert.equal(await exists(path.join(out, 'old-guide.html')), false);
}

async function exerciseSourcePreview(cli, fixture) {
	const cwd = path.join(fixture, 'source preview');
	const folder = path.join(cwd, 'handbook');
	await fs.mkdir(folder, { recursive: true });
	await fs.mkdir(path.join(cwd, 'build'));
	await fs.writeFile(path.join(cwd, 'build/index.html'), 'Last good build');
	await fs.writeFile(path.join(cwd, 'markstatic.config.js'), 'throw Error("must skip config")');
	const home =
		'# Home\n\n[One](missing.md) [Two](missing.md) ![Diagram](absent.png) [More](more.md)';
	await fs.writeFile(path.join(folder, 'index.md'), home);
	const more = path.join(folder, 'more.md');
	await fs.writeFile(more, '# More\n\n[Old](#gone) [Back](index.md)');
	await withServer(
		cli,
		cwd,
		['preview', 'handbook', '--no-config'],
		async (request, waitFor, logs) => {
			const page = await (await request('/')).text();
			assert.match(page, /Unresolved links and images/);
			assert.match(page, /3 on this page · 4 in total/);
			assert.match(page, /href="#ms-unresolved-1"/);
			assert.match(page, /id="ms-unresolved-1"/);
			assert.match(page, /× 2/);
			assert.match(page, /Missing image.*Diagram/);
			assert.doesNotMatch(page, /href="missing.md"|src="absent.png"|source preview\/handbook/);
			assert.match(page, /mark-static import --guide/);
			assert.match(logs(), /Live preview · 3 errors · 1 warning/);
			const other = await (await request('/content/more')).text();
			assert.match(other, /1 on this page · 4 in total/);
			assert.match(other, /heading link target not found/);
			assert.doesNotMatch(other, /href="#gone"|absent.png/);
			await fs.writeFile(path.join(folder, 'missing.md'), '# Found');
			await fs.writeFile(path.join(folder, 'absent.png'), 'diagram');
			await fs.writeFile(more, '# More\n\n[Old](#gone) [Back](index.md)\n\n## Gone');
			const fixed = await waitFor('/content/more', 'href="#gone"');
			assert.doesNotMatch(fixed, /Unresolved links and images/);
			const updated = await (await request('/')).text();
			assert.doesNotMatch(updated, /Unresolved links and images|data-ms-unresolved="/);
			assert.match(updated, /href="\/content\/missing"/);
			assert.match(updated, /src="\/content\/absent.png"/);
			assert.equal(await (await request('/content/absent.png')).text(), 'diagram');
			assert.match(logs(), /All link and content issues resolved/);
			await fs.writeFile(
				more,
				'# More\n\n{{ draw() }} {{ draw() }}\n\n{{#include missing.rs}}\n\n[Old](#gone)'
			);
			const review = await waitFor('/content/more', 'Unexpanded template call');
			assert.match(review, /Content and link issues/);
			assert.match(review, /4 on this page · 4 in total/);
			assert.match(review, /Unavailable include/);
			assert.match(review, /× 2/);
			assert.match(review, /href="#ms-unresolved-1"/);
			const outside = await (await request('/')).text();
			assert.match(outside, /0 on this page · 4 in total/);
			assert.doesNotMatch(outside, /missing\.rs|Unexpanded template call/);
			await fs.writeFile(more, '---\ntitle: Empty\n---\n<Demo />');
			const blank = await waitFor('/content/more', 'Empty article after rendering');
			assert.match(blank, /1 on this page · 1 in total/);
			assert.doesNotMatch(blank, /missing\.rs|Unexpanded template call/);
			await fs.writeFile(path.join(folder, 'sdk.py'), 'class Client: pass');
			await fs.writeFile(
				more,
				'# ::: sdk\n    options:\n        show_submodules: true\n        inherited_members: all\n\n## ::: sdk.missing'
			);
			const partial = await waitFor('/content/more', 'Unsupported API option');
			assert.match(partial, /2 on this page · 2 in total/);
			assert.doesNotMatch(partial, /show_submodules/);
			assert.match(partial, /inherited_members/);
			assert.match(partial, /Unavailable API reference/);
			assert.match(partial, /<h2 id="sdk.Client">/);
			assert.doesNotMatch(partial, /::: sdk/);
			const links = Array.from({ length: 24 }, (_, i) => `[Item](lost-${i}.md)`);
			await fs.writeFile(more, '# More\n\n' + links.join(' '));
			const large = await waitFor('/content/more', '24 on this page');
			assert.doesNotMatch(large, /Content and link issues|Empty article after rendering/);
			assert.match(large, /Showing 20 of 24 targets/);
			assert.equal(large.match(/data-ms-unresolved="link"/g)?.length, 24);
			assert.match(logs(), /19 more/);
			assert.doesNotMatch(logs(), /lost-23\.md/);
			const index = path.join(folder, 'index.md');
			await fs.writeFile(index, '---\ntitle: Demo\n---\n<Home />');
			const overview = await waitFor('/', 'class="ms-start"');
			assert.match(overview, /24 in total/);
			await fs.writeFile(more, '# Quick Start\n\nUpdated guide');
			const next = await waitFor('/', 'class="ms-start" href="/content/more"');
			assert.doesNotMatch(next, /Unresolved links and images/);
			await fs.writeFile(index, home);
			const restored = await waitFor('/', 'id="home"');
			assert.doesNotMatch(restored, /class="ms-start"/);
		}
	);
	assert.equal(await fs.readFile(path.join(folder, 'index.md'), 'utf8'), home);
	// A bare preview always serves the existing output, even with bad sources.
	await fs.mkdir(path.join(cwd, 'docs'));
	await fs.writeFile(path.join(cwd, 'docs/index.md'), '# Edited\n\n[Bad](lost.md)');
	await withServer(cli, cwd, ['preview', '--no-config'], async (request) => {
		assert.equal(await (await request('/')).text(), 'Last good build');
	});
}
