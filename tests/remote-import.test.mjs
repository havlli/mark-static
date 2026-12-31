import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { compileDocs } from '../scripts/compile-docs.mjs';
import { scaffold } from '../scripts/create-site.mjs';
import { remoteImport } from '../scripts/remote-import.mjs';
import { importCommand } from '../src/website/import-command.js';

const site = 'https://docs.example.org/manual/';
const repo = 'https://github.com/acme/project';
const api = 'https://api.github.com/repos/acme/project';
const commit = 'a'.repeat(40);
const raw = 'https://raw.githubusercontent.com/acme/project/' + commit + '/';
const png = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBAAIXHYsAAAAASUVORK5CYII=',
	'base64'
);
const addresses = [{ address: '93.184.216.34', family: 4 }];
const redirect = (location) => ({ status: 302, headers: { location } });
const tree = (entries) => ({
	body: JSON.stringify({ tree: entries, truncated: false }),
	type: 'application/json'
});
const blob = (path, body, mode = '100644') => ({
	path,
	size: Buffer.byteLength(body),
	type: 'blob',
	mode
});

// Exercise the lookup used by the socket, redirects and streamed response limits
// without opening a network connection or using an authenticated Git client.
async function fixture(t, routes = {}, resolve = async () => addresses) {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mark-static-remote-'));
	t.after(() => fs.rm(dir, { recursive: true, force: true }));
	const out = path.join(dir, 'new project');
	const requests = [];
	const output = [];
	t.mock.method(console, 'log', (line) => output.push(line));
	t.mock.method(dns, 'lookup', resolve);
	t.mock.method(https, 'get', (url, options, respond) => {
		const req = new EventEmitter();
		assert.equal(options.agent, false);
		assert.equal(options.rejectUnauthorized, true);
		assert.ok(options.signal);
		assert.deepEqual(Object.keys(options.headers).sort(), [
			'Accept',
			'Accept-Encoding',
			'User-Agent'
		]);
		options.lookup(url.hostname, { all: true }, (error, addresses) => {
			if (error) return req.emit('error', error);
			requests.push({ url: url.href, headers: options.headers, addresses });
			const route = routes[url.href];
			const {
				status = 200,
				body = '',
				type = 'text/html',
				headers = {}
			} = typeof route === 'string' ? { body: route } : (route ?? { status: 404 });
			const stream = Readable.from([Buffer.from(body)]);
			respond(
				Object.assign(stream, { statusCode: status, headers: { 'content-type': type, ...headers } })
			);
		});
		return req;
	});
	return {
		out,
		requests,
		output,
		run: (source, ...flags) => remoteImport([source, '--out-dir', out, ...flags]),
		report: async () =>
			JSON.parse(await fs.readFile(path.join(out, 'mark-static-import.json'), 'utf8')),
		read: (file) => fs.readFile(path.join(out, 'docs', file), 'utf8')
	};
}

test('homepage prepares a literal import and preview command without fetching a URL', async (t) => {
	const { out, requests, report } = await fixture(t, { [site]: '<main><h1>Manual</h1></main>' });
	assert.deepEqual(importCommand('   '), {});
	for (const source of [repo, repo + '/tree/main/docs', site]) {
		const { command, github } = importCommand('  ' + source + '  ');
		assert.equal(
			command,
			'npx mark-static import ' +
				source +
				' --out-dir manual && cd ./manual && npx mark-static dev ./docs'
		);
		assert.equal(github, source !== site);
	}
	for (const source of [
		'http://docs.example.org/',
		'https://localhost/',
		'https://docs.lan/',
		'https://user:password@docs.example.org/',
		repo + '/blob/main/README.md',
		repo + '/tree/main/CON',
		repo + '/tree/main/.hidden',
		repo + '/tree/v1..2/docs',
		site + '?key=private',
		site + '#here',
		site + '$(cmd)',
		site + ';cmd',
		site + ' && cmd',
		site + '\ncmd',
		site + '%0acmd',
		site + '\\folder',
		site + '../escape'
	]) {
		const result = importCommand(source);
		assert.equal(result.command, undefined, source);
		assert.ok(result.error);
	}
	assert.equal(requests.length, 0);
	const args = importCommand(site).command.split(' && ')[0].split(' ').slice(2);
	args[args.length - 1] = out;
	await scaffold(args);
	assert.equal(requests.length, 1);
	assert.equal((await report()).pages[0].file, 'docs/index.md');
});

test('imports static articles, heading IDs, local images and relative links that compile together', async (t) => {
	const { out, run, read, requests, output, report } = await fixture(t, {
		[site.slice(0, -1)]: redirect('/manual/'),
		[site]: `<html><body>
			<nav><a href="api/start.html">Navigation</a></nav>
			<form><a href="logout">Sign out</a></form>
			<template><a href="never">Template</a></template>
			<main><h1 id="top">Getting started</h1>
				<p>See <a href="api/start.html#custom-id">API</a> and <a href="https://elsewhere.org/help">Help</a>.</p>
				<img src="logo.png" alt="Logo"><script>throw new Error('injected')</script>
				<div hidden><img src="tracker.png"><a href="hidden">Other</a></div>
				<p><a href="javascript:alert(1)">Unsafe</a></p>
				<pre><code class="language-js">a &lt; b\n\x60\x60\x60\nc</code></pre>
			</main><footer>Copyright</footer></body></html>`,
		[site + 'api/start.html']: `<title>API reference</title><article>
			<h2 id="custom-id">Use it<a href="#custom-id">¶</a></h2>
			<p><a href="../#top">Home</a> <a href="#custom-id">Here</a></p>
			<ul><li><strong>First</strong></li><li>Second</li></ul>
			<img src="../logo.png" alt="Logo">
		</article>`,
		[site + 'logo.png']: { type: 'image/png', body: png }
	});
	await run(site.slice(0, -1), '--json');
	assert.deepEqual(
		requests.map((r) => r.url),
		[site.slice(0, -1), site, site + 'api/start.html', site + 'logo.png']
	);
	assert.deepEqual(requests[0].addresses, addresses);
	const result = await report();
	assert.deepEqual(JSON.parse(output.join('')), result);
	assert.equal(result.scope, site);
	assert.deepEqual(
		result.pages.map((p) => p.file),
		['docs/index.md', 'docs/api/start.md']
	);
	assert.equal(result.images.length, 1);
	assert.deepEqual(await fs.readFile(path.join(out, result.images[0].file)), png);
	const home = await read('index.md');
	assert.match(home, /# Getting started \{#top\}/);
	assert.ok(home.includes('[API](api/start.md#custom-id)'));
	assert.ok(home.includes('![Logo](images/1-logo.png)'));
	assert.ok(home.includes('[Help](https://elsewhere.org/help)'));
	assert.ok(home.includes('\x60\x60\x60\x60js\na < b\n\x60\x60\x60\nc\n\x60\x60\x60\x60'));
	assert.doesNotMatch(home, /injected|Navigation|Copyright|javascript|<script/);
	const guide = await read('api/start.md');
	assert.match(guide, /# API reference\n\n## Use it \{#custom-id\}/);
	assert.ok(guide.includes('[Home](../index.md#top) [Here](#custom-id)'));
	assert.ok(guide.includes('![Logo](../images/1-logo.png)'));
	assert.ok(guide.includes('- **First**\n- Second'));
	const built = await compileDocs({ rootDir: out, contentDir: 'docs', includeDrafts: false });
	assert.equal(built.manifest.pages.length, 2);
	assert.deepEqual(built.errors, []);
	assert.equal(built.unresolved.size, 0);
});

test('keeps failed and excess pages online, rejects cross-scope resources, and reports losses', async (t) => {
	const { run, read, requests, output, report } = await fixture(t, {
		[site]: `<main><h1>Home</h1>
			<a href="missing">Missing</a><a href="next">Next</a><a href="last">Last</a>
			<a href="/manuals/private">Other</a><a href="https://user:secret@example.com/">Private</a>
			<a href="token?access_token=secret">Query</a><a href="https://elsewhere.org/help">External</a>
			<img src="bad.png" alt="Bad"><img src="active.svg"><img src="/outside.png">
			<img src="https://elsewhere.org/pixel.png"><img src="logo.png?key=secret">
			</main>`,
		[site + 'next']: redirect('/manuals/next'),
		[site + 'bad.png']: { type: 'image/png', body: '<script>fake</script>' }
	});
	await run(site, '--max-pages', '3');
	assert.deepEqual(
		requests.map((r) => r.url),
		[site, site + 'missing', site + 'next', site + 'bad.png', site + 'active.svg']
	);
	const home = await read('index.md');
	assert.ok(home.includes('[Missing](' + site + 'missing)'));
	assert.ok(home.includes('[Last](' + site + 'last)'));
	assert.doesNotMatch(home, /secret|!\[|\.png/);
	const result = await report();
	assert.equal(result.images.length, 0);
	assert.doesNotMatch(JSON.stringify(result), /secret/);
	const reasons = result.skipped.map((item) => item.reason).join(' ');
	assert.match(reasons, /HTTP 404/);
	assert.match(reasons, /Page limit/);
	assert.match(reasons, /outside the allowed HTTPS scope/);
	assert.match(reasons, /signature/);
	assert.match(output.join('\n'), /mark-static-import.json/);
	assert.match(output.join('\n'), /npx mark-static dev \.\/docs/);
});

test('pins a GitHub tree to a commit and excludes executables, symlinks, instructions and traversal', async (t) => {
	const markdown = '# Guide\n\n![Demo](demo.png)';
	const { out, run, read, requests, report } = await fixture(t, {
		[api + '/commits/HEAD']: commit,
		[api + '/git/trees/' + commit + '?recursive=1']: tree([
			blob('README.md', 'root'),
			blob('docs/README.md', markdown),
			blob('docs/demo.png', png),
			blob('docs/markstatic.config.js', 'danger()'),
			blob('docs/package.json', '{}'),
			blob('docs/run.md', 'x', '100755'),
			blob('docs/link.md', '../secret', '120000'),
			blob('docs/../escape.md', 'x'),
			blob('docs/node_modules/pkg/README.md', 'x'),
			blob('docs/.hidden/a.md', 'x'),
			blob('docs/GEMINI.md', 'x'),
			blob('docs/AGENTS.md', 'x'),
			blob('docs/figure.svg', 'x'),
			blob('docs/app.mdx', 'x'),
			blob('docs/test\\x.md', 'x'),
			{ ...blob('docs/too-big.md', 'x'), size: 3 * 1024 * 1024 }
		]),
		[raw + 'docs/README.md']: markdown,
		[raw + 'docs/demo.png']: { type: 'image/png', body: png },
		[raw + 'docs/figure.svg']: { type: 'text/plain', body: 'x' }
	});
	await run(repo);
	assert.equal(requests[0].headers.Accept, 'application/vnd.github.sha');
	assert.deepEqual(
		requests.slice(2).map((r) => r.url),
		[raw + 'docs/README.md', raw + 'docs/demo.png', raw + 'docs/figure.svg']
	);
	assert.deepEqual((await fs.readdir(out)).sort(), ['docs', 'mark-static-import.json']);
	assert.deepEqual((await fs.readdir(path.join(out, 'docs'))).sort(), ['README.md', 'demo.png']);
	assert.equal(await read('README.md'), markdown);
	const result = await report();
	assert.equal(result.commit, commit);
	assert.equal(result.scope, 'docs');
	assert.equal(result.pages.length, 1);
	assert.equal(result.images.length, 1);
	assert.ok(result.skippedCount >= 8);
});

for (const [source, flags, ref] of [
	[repo + '/tree/main/packages/docs', [], 'main'],
	[repo, ['--ref', 'feature/manual', '--path', 'packages/docs'], 'feature%2Fmanual']
])
	test('imports a single GitHub subtree with ref ' + ref, async (t) => {
		const packages = 'b'.repeat(40);
		const docs = 'c'.repeat(40);
		const { run, read, report } = await fixture(t, {
			[api + '/commits/' + ref]: commit,
			[api + '/git/trees/' + commit]: tree([{ type: 'tree', path: 'packages', sha: packages }]),
			[api + '/git/trees/' + packages]: tree([{ type: 'tree', path: 'docs', sha: docs }]),
			[api + '/git/trees/' + docs + '?recursive=1']: tree([blob('intro/start.md', '# Welcome')]),
			[raw + 'packages/docs/intro/start.md']: '# Welcome'
		});
		await run(source, ...flags);
		assert.equal((await report()).scope, 'packages/docs');
		assert.equal(await read('intro/start.md'), '# Welcome');
	});

test('rejects unsafe URLs, conflicting flags and existing destinations before lookup', async (t) => {
	const { run, out, requests } = await fixture(t);
	for (const url of [
		'http://docs.example.org/',
		'https://localhost/',
		'https://127.1/',
		'https://[::1]/',
		'https://foo.local/',
		'https://docs.internal/',
		'https://user:pass@example.org/',
		'https://docs.example.org:8080/',
		site + '../other',
		site + '%2e%2e/',
		site + '?token=secret',
		site + '#secret'
	])
		await assert.rejects(run(url), /public HTTPS/);
	for (const flags of [
		[repo, '--path', '../docs'],
		[repo, '--ref', 'a/../../main'],
		[repo, '--path', 'C:\\temp'],
		[repo + '/tree/main/docs', '--ref', 'main'],
		[repo, '--max-pages', '2'],
		[site, '--ref', 'main'],
		[site, '--max-pages', '101'],
		[site, '--max-pages', '0'],
		[site, '--token', 'secret']
	])
		await assert.rejects(run(...flags));
	await assert.rejects(remoteImport([site]), /--out-dir/);
	await fs.mkdir(out);
	await fs.writeFile(path.join(out, 'keep'), 'unchanged');
	await assert.rejects(run(site), /already exists/);
	assert.equal(await fs.readFile(path.join(out, 'keep'), 'utf8'), 'unchanged');
	const link = path.join(path.dirname(out), 'link');
	await fs.symlink(out, link, 'dir');
	await assert.rejects(remoteImport([site, '--out-dir', link]), /already exists/);
	assert.equal(requests.length, 0);
});

test('blocks private or mixed DNS answers on the initial request and after redirects', async (t) => {
	let answers;
	const { run, requests, out } = await fixture(t, { [site]: redirect('next') }, async () =>
		answers.shift()
	);
	for (const address of [
		'127.0.0.1',
		'169.254.169.254',
		'10.1.2.3',
		'192.168.1.1',
		'100.64.0.1',
		'::1',
		'::ffff:127.0.0.1',
		'fd00::1',
		'fe80::1',
		'2002:7f00:1::'
	]) {
		answers = [[...addresses, { address, family: address.includes(':') ? 6 : 4 }]];
		await assert.rejects(run(site), /private or reserved/);
	}
	assert.equal(requests.length, 0);
	answers = [addresses, [{ address: '127.0.0.1', family: 4 }]];
	await assert.rejects(run(site), /private or reserved/);
	assert.deepEqual(
		requests.map((r) => r.url),
		[site]
	);
	await assert.rejects(fs.stat(out), { code: 'ENOENT' });
});

test('caps redirects, bytes, nested HTML and incomplete or dynamic sites without creating a project', async (t) => {
	const routes = {};
	const { run, out, requests } = await fixture(t, routes);
	for (const [response, expected] of [
		[redirect('https://other.example.org/manual/'), /outside/],
		[redirect('https://user:secret@docs.example.org/manual/'), /outside/],
		[redirect('http://docs.example.org/manual/'), /outside/],
		[redirect('next?token=secret'), /outside/],
		[redirect(site), /Too many redirects/],
		[{ body: 'ok', headers: { 'content-length': '1000000000' } }, /size limit/],
		[{ body: 'ok', headers: { 'content-length': '20' } }, /incomplete/],
		['a'.repeat(2 * 1024 * 1024 + 1), /size limit/],
		['<div>'.repeat(120), /too complex/],
		[{ body: '{}', type: 'application/json' }, /Expected HTML/],
		['<body><main></main><script>boot()</script></body>', /No static article/]
	]) {
		routes[site] = response;
		await assert.rejects(run(site), expected);
	}
	assert.ok(requests.every((r) => r.url === site));
	await assert.rejects(fs.stat(out), { code: 'ENOENT' });
});

test('recovers README projects and reports unavailable images without copying unrelated trees', async (t) => {
	const root = '# Home\n\n![Logo](images/logo.png)';
	const { run, read, requests, report } = await fixture(t, {
		[api + '/commits/HEAD']: commit,
		[api + '/git/trees/' + commit + '?recursive=1']: tree([
			blob('README.md', root),
			blob('images/logo.png', png),
			blob('images/broken.jpg', 'missing'),
			blob('samples/README.md', 'Example'),
			blob('src/unrelated.png', png)
		]),
		[raw + 'README.md']: root,
		[raw + 'images/logo.png']: { type: 'image/png', body: png }
	});
	await run(repo);
	assert.equal(await read('README.md'), root);
	assert.deepEqual(
		requests.slice(2).map((item) => item.url),
		[raw + 'README.md', raw + 'images/logo.png', raw + 'images/broken.jpg']
	);
	const result = await report();
	assert.equal(result.scope, '.');
	assert.equal(result.images.length, 1);
	assert.deepEqual(result.skipped, [{ source: 'images/broken.jpg', reason: 'HTTP 404' }]);
});

test('rejects ambiguous, truncated, oversized or colliding GitHub trees before writing', async (t) => {
	const url = api + '/git/trees/' + commit + '?recursive=1';
	const routes = {
		[api + '/commits/HEAD']: commit,
		[raw + 'docs/file.md']: '# File',
		[raw + 'docs/FILE.md']: '# File',
		[raw + 'docs/FILE.md/index.md']: '# Sub'
	};
	const { run, out } = await fixture(t, routes);
	for (const [response, expected] of [
		[
			tree([blob('documentation/start.md', 'x'), blob('website/docs/api.md', 'x')]),
			/Multiple documentation folders/
		],
		[{ body: JSON.stringify({ tree: [], truncated: true }) }, /Incomplete GitHub tree/],
		[tree(Array.from({ length: 251 }, (_, i) => blob('docs/g' + i + '.md', 'x'))), /250 files/],
		[tree([blob('docs/file.md', '# File'), blob('docs/FILE.md', '# File')]), /duplicate output/],
		[
			tree([blob('docs/file.md', '# File'), blob('docs/FILE.md/index.md', '# Sub')]),
			/Conflicting file and directory/
		],
		[tree([blob('docs/file.md', 'wrong size')]), /size mismatch/],
		[tree([blob('docs/only.mdx', 'js')]), /No Markdown/]
	]) {
		routes[url] = response;
		await assert.rejects(run(repo), expected);
		await assert.rejects(fs.stat(out), { code: 'ENOENT' });
	}
});

test('refuses a directory created while remote data was downloading', async (t) => {
	let out;
	const fixtureData = await fixture(t, { [site]: '<h1>Home</h1>' }, async () => {
		await fs.mkdir(path.join(out, 'docs'), { recursive: true });
		await fs.writeFile(path.join(out, 'docs/index.md'), 'User text');
		return addresses;
	});
	out = fixtureData.out;
	await assert.rejects(fixtureData.run(site), { code: 'EEXIST' });
	assert.equal(await fixtureData.read('index.md'), 'User text');
});

test('URL-first CLI dispatch bounds discovery even when every linked page and image fails', async (t) => {
	const links = Array.from(
		{ length: 150 },
		(_, i) => '<a href="page-' + i + '">Next</a><img src="pic-' + i + '.png">'
	).join('');
	const { out, requests, report } = await fixture(t, { [site]: '<h1>Home</h1>' + links });
	await scaffold(['import', site, '--out-dir', out]);
	assert.equal(requests.filter((item) => item.url.endsWith('.png')).length, 100);
	assert.equal(requests.length, 125);
	const result = await report();
	assert.equal(result.pages.length, 1);
	assert.equal(result.maxPages, 25);
	assert.equal(result.skippedCount, 300);
	assert.ok(result.skipped.some((item) => item.reason === 'Image limit'));
});

test('keeps only static SVG geometry and preserves original paths and missing heading links', async (t) => {
	const { run, out, read, report } = await fixture(t, {
		[site]: '<main><h1>Home</h1><a href="Old_Name/#dynamic">Interactive</a></main>',
		[site + 'Old_Name/']: '<article><h1>Page</h1><img src="../chart.svg" alt="Chart"></article>',
		[site + 'chart.svg']: {
			type: 'image/svg+xml',
			body: '<svg onload="bad()"><script>bad()</script><rect width="7"/><image href="https://elsewhere.org/pixel"/></svg>'
		}
	});
	await run(site);
	assert.match(await read('old-name.md'), /permalink: "\/Old_Name\/"/);
	assert.ok((await read('index.md')).includes('[Interactive](' + site + 'Old_Name/#dynamic)'));
	const image = await read('images/1-chart.svg');
	assert.match(image, /<rect width="7"/);
	assert.doesNotMatch(image, /onload|bad|script|elsewhere/);
	assert.match((await report()).skipped[0].reason, /Heading unavailable/);
	const built = await compileDocs({ rootDir: out, contentDir: 'docs', includeDrafts: false });
	assert.deepEqual([...built.errors, ...built.warnings], []);
});
