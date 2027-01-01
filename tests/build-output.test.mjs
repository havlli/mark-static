import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { countInput, defaultDirectory } from '../scripts/detect-import.mjs';
import { writePublicExports } from '../src/lib/server/public-exports.js';

const cli = path.resolve(import.meta.dirname, '../scripts/create-site.mjs');
const execute = promisify(execFile);

async function fixture(t, files) {
	const cwd = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'mark-static-build-test-')));
	t.after(() => fs.rm(cwd, { recursive: true, force: true }));
	const file = (name) => path.join(cwd, name);
	for (const [name, text] of Object.entries(files)) {
		await fs.mkdir(path.dirname(file(name)), { recursive: true });
		await fs.writeFile(file(name), text);
	}
	const env = { ...process.env, TMPDIR: cwd };
	for (const name of ['BASE_PATH', 'MARK_STATIC_SITE_URL', 'INCLUDE_DRAFTS', 'NETLIFY_AUTH_TOKEN'])
		delete env[name];
	const read = (name) => fs.readFile(file(name), 'utf8');
	const run = (...args) => execute(process.execPath, [cli, ...args], { cwd, env });
	return { cwd, env, file, read, run };
}

test('failed builds end with one scoped, local review command that preserves saved output', async (t) => {
	const source = "-Team's notes.md";
	const { cwd, env, read, run } = await fixture(t, {
		[source]: '# Selected manual\n\n[Missing](lost.md)',
		'other.md': '# Other manual',
		'custom settings.mjs': 'export default { site: { basePath: "/book" } }',
		'site/.mark-static-build': 'mark-static\n/',
		'site/index.html': 'Last production',
		'build-review/index.html': 'User files'
	});
	const settings = ['--config=custom settings.mjs', '--theme=mono', '--name=My book'];
	let command;
	await assert.rejects(
		run('build', ...settings, '--strict', '--out-dir=site', '--', source),
		(error) => {
			assert.match(error.stderr, /link target not found/);
			command = error.stderr.trim().split('\n').at(-1).trim();
			assert.equal(
				command,
				"npx mark-static build './-Team'\\''s notes.md' --review --serve --name='My book' --theme=mono --config='custom settings.mjs' --base=/book"
			);
			return true;
		}
	);
	// Run exactly the suggested flags against this checkout without calling npm.
	const child = spawn(
		'sh',
		['-c', 'exec "$0" "$1" ' + command.slice('npx mark-static '.length), process.execPath, cli],
		{
			cwd,
			env,
			stdio: ['ignore', 'pipe', 'pipe']
		}
	);
	const exited = once(child, 'exit');
	let logs = '';
	const stop = () => {
		if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM');
		return exited;
	};
	try {
		const link = await new Promise((resolve, reject) => {
			const timeout = globalThis.setTimeout(() => reject(new Error(logs)), 90000);
			exited.then(() => {
				globalThis.clearTimeout(timeout);
				reject(new Error(logs));
			});
			child.stderr.on('data', (data) => (logs += data));
			child.stdout.on('data', (data) => {
				logs += data;
				const report = logs.match(/http:\/\/127\.0\.0\.1:\d+\/book\/mark-static-review\.html/);
				if (report) resolve(report[0]);
			});
		});
		const request = (name) => globalThis.fetch(new globalThis.URL(name, link));
		const report = await request('');
		assert.equal(report.status, 200);
		assert.equal(report.headers.get('cache-control'), 'no-store');
		assert.match(await report.text(), /lost\.md/);
		const page = await (await request('./')).text();
		assert.match(page, /Selected manual/);
		assert.match(page, /noindex, nofollow/);
		assert.doesNotMatch(page, /Other manual|rel="canonical"/);
		for (const name of ['sitemap.xml', 'llms.txt', 'mark-static-markdown/index.md'])
			assert.equal((await request(name)).status, 404);
	} finally {
		await stop();
	}
	assert.equal(await read('site/index.html'), 'Last production');
	assert.equal(await read('build-review/index.html'), 'User files');
	assert.deepEqual(
		(await fs.readdir(cwd)).filter((name) => name.startsWith('mark-static-app-')),
		[]
	);
});

test('review suggestions keep checkout scope and omit deployment credentials and unsafe flags', async (t) => {
	const { env, run } = await fixture(t, {
		'workspace/manual/index.md': '# Guide\n\n[Unavailable](missing.md)',
		'workspace/.git/config': '',
		'copy/index.md': '# Guide\n\n[Unavailable](missing.md)',
		'docs/index.md': '# Test\n\n[Unavailable](missing.md)'
	});
	await assert.rejects(
		run('build', 'copy', '--repository', 'workspace', '--repository-path', 'manual'),
		(error) => {
			assert.match(
				error.stderr,
				/build copy --review --serve --repository=workspace --repository-path=manual/
			);
			return true;
		}
	);
	env.NETLIFY_AUTH_TOKEN = 'DO_NOT_ECHO';
	await assert.rejects(run('publish', '--no-config', '--dry-run', 'docs'), (error) => {
		assert.match(error.stderr, /build docs --review --serve --no-config --base=\//);
		assert.doesNotMatch(error.stderr, /DO_NOT_ECHO|mark-static-publish-|--out-dir|--dry-run/);
		return true;
	});
	await assert.rejects(run('build', '--serve'), /with build --review/);
	await assert.rejects(run('build', '--serve', '--review', '--out-dir', 'site'), /omit --out-dir/);
	await assert.rejects(
		run('build', '--serve', '--review', '--strict'),
		/Choose --review or --strict/
	);
	await assert.rejects(run('build', '--site-url=https://user:DO_NOT_ECHO@example.org'), (error) => {
		assert.match(error.stderr, /public HTTPS site URL/);
		assert.doesNotMatch(error.stderr, /DO_NOT_ECHO/);
		return true;
	});
});

test('public exports use the validated article, final routes and deployed base only', async (t) => {
	const { read, run, file } = await fixture(t, {
		'markstatic.config.js': 'export default { site: { basePath: "" } };',
		'docs/index.md': [
			'---\nsecret: SECRET_FRONTMATTER\n---',
			'# Manual',
			'<!-- SECRET_COMMENT -->\n<script>SECRET_SCRIPT</script>',
			'[Read this](guide.md#start) ![Data](chart.png?version=SECRET_ASSET_QUERY)',
			'[External](https://docs.example.net/getting-started) [Signed](https://example.net/?token=SECRET_QUERY)',
			'~~~js\nconst x = "```";\n\n\nconsole.log(x);\n~~~',
			'1. One\n2. **Two**',
			'A note[^note].\n\n[^note]: More detail.',
			'| Key | Value |\n| --- | --- |\n| Code | `hello` |'
		].join('\n\n'),
		'docs/guide.md':
			'---\nslug: 東京\nredirect_from: /old\n---\n# Guide\n\n## Start\n\n[Home](index.md)',
		'docs/chart.png': 'Public image',
		'docs/private.md': '---\nprivate: true\n---\n# SECRET_PRIVATE',
		'docs/unpublished.md': '---\npublished: false\n---\n# SECRET_UNPUBLISHED',
		'docs/hidden.md': '---\nhidden: true\n---\n# SECRET_HIDDEN',
		'docs/_drafts/a.md': '# SECRET_DRAFT',
		'docs/AGENTS.md': '# SECRET_INSTRUCTIONS',
		'docs/.dotfile.md': '# SECRET_DOTFILE',
		'docs/old-site/.mark-static-build': 'mark-static\n/',
		'docs/old-site/mark-static-markdown/index.md': '# SECRET_STALE'
	});
	assert.equal(countInput(file('docs')).pages, 6);
	await run('build', 'docs', '--name=Test docs', '--site-url=https://docs.example.org/manual/');
	const xml = await read('build/sitemap.xml');
	const index = await read('build/llms.txt');
	const home = await read('build/mark-static-markdown/index.md');
	const article = await read('build/mark-static-markdown/content/東京.md');
	const base = 'https://docs.example.org/manual/';
	const slug = encodeURIComponent('東京');
	assert.deepEqual(
		[...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1]),
		[base, base + 'content/' + slug]
	);
	assert.match(index, /^# Test docs\n/);
	assert.ok(index.includes('[Guide](' + base + 'mark-static-markdown/content/' + slug + '.md)'));
	assert.ok(index.includes('[Manual](' + base + 'mark-static-markdown/index.md)'));
	assert.ok(
		(await read('build/content/東京.html')).includes(
			'rel="canonical" href="' + base + 'content/' + slug + '"'
		)
	);
	assert.ok(home.includes('[Read this](' + base + 'content/' + slug + '#start)'));
	assert.ok(home.includes('![Data](' + base + 'content/chart.png)'));
	assert.ok(home.includes('[External](https://docs.example.net/getting-started)'));
	assert.ok(home.includes('````js\nconst x = "```";\n\n\nconsole.log(x);\n````'));
	assert.ok(home.includes('1. One\n2. **Two**'));
	assert.ok(home.includes('A note[^1].'));
	assert.ok(home.includes('[^1]: More detail.'));
	assert.doesNotMatch(home, /↩|doc-noteref|#fnref/);
	assert.ok(home.includes('| Key | Value |\n| --- | --- |\n| Code | `hello` |'));
	assert.equal(article, '# Guide\n\n## Start\n\n[Home](' + base + ')\n');
	for (const item of [xml, index, home, article])
		assert.doesNotMatch(
			item,
			/SECRET|mark-static-app-|ms-heading|ms-copy|redirect_from|old-site|guide\.md|private\.md/
		);
});

test('draft-inclusive builds do not advertise content or export Markdown', async (t) => {
	const { env, run, file, read } = await fixture(t, {
		'docs/index.md': '# Manual',
		'docs/later.md': '---\ndraft: true\n---\n# Preview only'
	});
	env.MARK_STATIC_SITE_URL = 'https://docs.example.org/';
	await run('build', '--include-drafts');
	assert.match(await read('build/content/later.html'), /Preview only/);
	assert.doesNotMatch(await read('build/index.html'), /rel="canonical"/);
	for (const name of ['sitemap.xml', 'llms.txt', 'mark-static-markdown'])
		await assert.rejects(fs.stat(file('build/' + name)), { code: 'ENOENT' });
});

test('a generated docs directory cannot replace its own source on a later build', async (t) => {
	const { cwd, file, run } = await fixture(t, {
		'README.md': '# Current source',
		'docs/.mark-static-build': 'mark-static\n/',
		'docs/mark-static-markdown/index.md': '# Old article'
	});
	assert.equal(defaultDirectory(cwd), file('README.md'));
	assert.equal(countInput(file('docs')).pages, 0);
	await assert.rejects(run('check', 'docs'), /No Markdown content pages/);
});

test('without an origin, links are root-relative and existing site files take precedence', async (t) => {
	const { cwd, file, read } = await fixture(t, {});
	const articles = {
		manifest: { pages: [{ route: '/', title: 'Home' }], editions: [{}] },
		html: new Map([['/', '<h1>Home</h1><p><a href="/docs/#home">Self</a></p>']])
	};
	const site = { name: 'Manual' };
	await writePublicExports(cwd, articles, site, '/docs');
	assert.match(await read('llms.txt'), /\[Home\]\(\/docs\/mark-static-markdown\/index\.md\)/);
	assert.match(await read('mark-static-markdown/index.md'), /\[Self\]\(\/docs\/#home\)/);
	await assert.rejects(fs.stat(file('sitemap.xml')), { code: 'ENOENT' });
	await fs.writeFile(file('llms.txt'), 'Custom index');
	await fs.writeFile(file('sitemap.xml'), 'Custom sitemap');
	await fs.writeFile(file('mark-static-markdown/index.md'), 'Custom page');
	await writePublicExports(cwd, articles, site, '/docs', 'https://example.org');
	assert.equal(await read('llms.txt'), 'Custom index');
	assert.equal(await read('sitemap.xml'), 'Custom sitemap');
	assert.equal(await read('mark-static-markdown/index.md'), 'Custom page');
});
