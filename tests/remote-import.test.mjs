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
import { marked } from 'marked';
import { compileDocs } from '../scripts/compile-docs.mjs';
import { scaffold } from '../scripts/create-site.mjs';
import { planImport } from '../scripts/import.mjs';
import { localHtmlImport, remoteImport } from '../scripts/remote-import.mjs';
import { importWarning, readImportReport } from '../src/lib/server/import-report.js';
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
	assert.match(importCommand(site, true).command, / --resumable --out-dir manual/);
	assert.equal(importCommand(repo, true).command, importCommand(repo).command);
	for (const source of [
		repo,
		repo + '/tree/main/docs',
		repo + '/blob/main/README.md',
		repo + '/blob/v1.1/books/start.markdown',
		site
	]) {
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
		repo + '/blob/main/README.md/',
		repo + '/blob/main/docs/example.mdx',
		repo + '/blob/main/docs/AGENTS.markdown',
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

test('localizes Starlight source links after discovery without requesting Markdown', async (t) => {
	const { out, run, read, requests, report } = await fixture(t, {
		[site]: `<nav><a href="deploy/">Deploy</a><a href="install/">Install</a></nav>
			<main><h1>Quick start</h1><a href="install.md">Install</a></main>`,
		[site + 'deploy/']:
			'<main><h1>Deployment</h1><h2 id="build">Build</h2><a href="index.md">Home</a></main>',
		[site + 'install/']: '<main><h1>Installation</h1><a href="./deploy.md#build">Deploy</a></main>'
	});
	await run(site);
	assert.deepEqual(
		requests.map(({ url }) => url),
		[site, site + 'deploy/', site + 'install/']
	);
	assert.ok((await read('index.md')).includes('[Install](install.md)'));
	assert.ok((await read('deploy.md')).includes('[Home](index.md)'));
	assert.ok((await read('install.md')).includes('[Deploy](deploy.md#build)'));
	const result = await report();
	assert.equal(result.partial, false);
	assert.equal(result.skippedCount, 0);
	assert.equal(result.dependencyCount, 0);
	const built = await compileDocs({ rootDir: out, contentDir: 'docs', includeDrafts: false });
	assert.deepEqual([...built.errors, ...built.warnings], []);
	const { migration } = await planImport(out, path.join(out, 'docs'));
	assert.deepEqual(migration.cutover.urls, { covered: 1, proposed: 2, unresolved: 0, anchors: 0 });
	assert.equal(migration.cutover.bookmarks.find((item) => item.from === '/').status, 'published');
});

test('matches only unique in-scope Markdown aliases with available anchors', async (t) => {
	const { run, read, requests, report } = await fixture(t, {
		[site]: `<main><h1>Home</h1>
			<a href="one.md">Ambiguous route</a> <a href="topic/index.markdown#ok">Topic</a>
			<a href="topic.md#missing">Missing</a> <a href="gone.md">Gone</a>
			<a href="/topic.md">Outside</a> <a href="https://elsewhere.org/manual/topic.md">Other</a>
			<a href="topic.md?token=secret">Invalid</a></main>
			<nav><a href="one.html">First</a><a href="one/">Second</a>
			<a href="topic/index.html">Topic</a><a href="guide/">Guide</a>
			<a href="guide/topic/">Child</a></nav>`,
		[site + 'one.html']: '<h1>First</h1>',
		[site + 'one/']: '<h1>Second</h1>',
		[site + 'topic/index.html']: '<h1 id="ok">Topic</h1>',
		[site + 'guide/']: '<h1>Guide</h1><a href="topic.md">Unclear</a>',
		[site + 'guide/topic/']: '<h1>Child</h1>'
	});
	await run(site);
	assert.equal(requests.length, 6);
	const home = await read('index.md');
	assert.ok(home.includes('[Topic](topic/page-index.md#ok)'));
	assert.ok(home.includes('[Other](https://elsewhere.org/manual/topic.md)'));
	assert.ok((await read('guide.md')).includes('[Unclear](' + site + 'guide/topic.md)'));
	const result = await report();
	assert.deepEqual(
		result.dependencies.map(({ url }) => url),
		[
			site + 'one.md',
			site + 'topic.md#missing',
			site + 'gone.md',
			'https://docs.example.org/topic.md',
			site + 'guide/topic.md'
		]
	);
	assert.match(result.dependencies[0].reason, /Ambiguous/);
	assert.match(result.dependencies[1].reason, /Heading unavailable/);
	assert.doesNotMatch(JSON.stringify(result) + home, /secret/);
});

test('a known unavailable child prevents guessing a sibling from its Markdown name', async (t) => {
	const { run, read, report } = await fixture(t, {
		[site]: '<h1>Home</h1><a href="guide/">Guide</a><a href="intro/">Introduction</a>',
		[site + 'guide/']:
			'<nav><a href="intro/">Child</a></nav><main><h1>Guide</h1><a href="intro.md">Intro</a></main>',
		[site + 'intro/']: '<h1>Other introduction</h1>'
	});
	await run(site);
	assert.ok((await read('guide.md')).includes('[Intro](' + site + 'guide/intro.md)'));
	assert.match((await report()).dependencies[0].reason, /Ambiguous/);
});

test('keeps unmatched navigation-only Markdown references in the skip inventory', async (t) => {
	const { run, report, requests } = await fixture(t, {
		[site]:
			'<nav><a href="home.md">Missing</a><a href="guide.md">Source</a><a href="guide/">Guide</a></nav><h1>Home</h1>',
		[site + 'guide/']: '<h1>Guide</h1>'
	});
	await run(site);
	const result = await report();
	assert.equal(requests.length, 2);
	assert.deepEqual(result.skipped, [{ source: site + 'home.md', reason: 'Non-HTML link' }]);
	assert.equal(result.dependencyCount, 0);
});

test('preserves literal and highlighted code with tabs, spaces, empty lines and explicit breaks', async (t) => {
	const { run, read, report } = await fixture(t, {
		[site]: `<main><h1>Examples</h1>
			<pre class="line-numbers"><code class="language-python">if ok:\r\n\tpass  \r\n\r    # done\n<span class="line-numbers-rows">1</span></code></pre>
			<pre class="prism-code language-js"><code class="codeBlockLines_x">
				<div class="token-line"><span class="codeLineNumber_x">1</span><span class="token keyword">const</span> n = 1;<br></div>
				<div class="token-line"><br></div>
				<div class="token-line"><span class="token plain">    console.log(n);</span><br></div>
			</code></pre>
			<pre data-language="js"><code><div class="ec-line"><div class="gutter">1</div><div class="code"><span>if (a &lt; b) {</span></div></div><div class="ec-line"><div class="code"><span>  </span><span>log(&#39;ready&#39;);</span></div></div><div class="ec-line"><div class="code">}</div></div></code></pre>
			<pre class="shiki"><code><span class="line">first</span>\r\n\r\n<span class="line">  </span>\n<span class="line">second</span><span class="line"></span></code></pre>
			<pre>first<br>\tsecond<br><br>third</pre>
			<p>Inline <code>x  y</code>.</p>
		</main>`
	});
	await run(site);
	const home = await read('index.md');
	const blocks = marked.lexer(home).filter((token) => token.type === 'code');
	assert.deepEqual(
		blocks.map(({ lang, text }) => [lang, text]),
		[
			['python', 'if ok:\n\tpass  \n\n    # done'],
			['js', 'const n = 1;\n\n    console.log(n);'],
			['js', "if (a < b) {\n  log('ready');\n}"],
			['', 'first\n\n  \nsecond\n'],
			['', 'first\n\tsecond\n\nthird']
		]
	);
	assert.ok(home.includes('Inline ` x  y `.'));
	const result = await report();
	assert.deepEqual(result.code, { blocks: 5, reconstructed: 4, warnings: 0 });
	assert.deepEqual(result.codeWarnings, []);
	assert.equal(result.partial, false);
});

test('list markers do not add indentation to code samples', async (t) => {
	const sample = 'if ready:\n    build()\nfinish()';
	const item = '<li>Example<pre><code>' + sample + '</code></pre></li>';
	const { run, read } = await fixture(t, {
		[site]: '<main><h1>Examples</h1><ul>' + item + '</ul><ol>' + item + '</ol></main>'
	});
	await run(site);
	const blocks = [];
	marked.walkTokens(marked.lexer(await read('index.md')), (token) => {
		if (token.type === 'code') blocks.push(token.text);
	});
	assert.deepEqual(blocks, [sample, sample]);
});

test('flags ambiguous code layouts with their page and block number without copying code to the report', async (t) => {
	const { run, report } = await fixture(t, {
		[site]: '<h1>Examples</h1><pre>first</pre><pre><code>prefix<div>source text</div></code></pre>'
	});
	await run(site);
	const result = await report();
	assert.equal(result.partial, true);
	assert.deepEqual(result.code, { blocks: 2, reconstructed: 1, warnings: 1 });
	assert.equal(result.codeWarnings[0].file, 'docs/index.md');
	assert.equal(result.codeWarnings[0].block, 2);
	assert.doesNotMatch(JSON.stringify(result), /source text/);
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
	assert.equal(result.partial, true);
	assert.equal(result.dependencyCount, 4);
	assert.deepEqual(
		result.dependencies.map((item) => item.url),
		[site + 'missing', site + 'next', site + 'last', 'https://docs.example.org/manuals/private']
	);
	assert.equal(result.dependencies[2].reason, 'Page limit');
	assert.equal(result.dependencies[2].file, 'docs/index.md');
	assert.match(output.join('\n'), /Partial import/);
	assert.doesNotMatch(JSON.stringify(result), /secret/);
	const reasons = result.skipped.map((item) => item.reason).join(' ');
	assert.match(reasons, /HTTP 404/);
	assert.match(reasons, /Page limit/);
	assert.match(reasons, /outside the allowed HTTPS scope/);
	assert.match(reasons, /signature/);
	assert.match(output.join('\n'), /mark-static-import.json/);
	assert.match(output.join('\n'), /npx mark-static dev \.\/docs/);
});

test('caps original-site link details but counts every dependency on a partial copy', async (t) => {
	const { run, report, requests } = await fixture(t, {
		[site]: '<h1>Manual</h1>' + '<a href="other">More</a>'.repeat(501)
	});
	await run(site, '--max-pages', '1');
	const result = await report();
	assert.equal(requests.length, 1);
	assert.equal(result.dependencyCount, 501);
	assert.equal(result.dependencies.length, 500);
	assert.equal(result.skippedCount, 501);
	assert.equal(result.skipped.length, 500);
	assert.equal(result.partial, true);
	assert.equal(result.discoveredPageUrls, 2);
	assert.equal(result.retry.maxPages, 2);
});

test('estimates a larger snapshot and retries in a fresh sibling without touching prior edits', async (t) => {
	const routes = { [site]: '<h1>Home</h1>' };
	for (let i = 1; i < 40; i++) {
		routes[site] += `<a href="page-${i}/">More</a>`;
		routes[site + 'page-' + i + '/'] = '<h1>Page ' + i + '</h1>';
	}
	const { out, run, report, read, output } = await fixture(t, routes);
	await fs.mkdir(out + '-retry');
	await run(site);
	const first = await report();
	assert.equal(first.pages.length, 25);
	assert.equal(first.discoveredPageUrls, 40);
	assert.equal(first.retry.maxPages, 40);
	assert.equal(first.retry.output, out + '-retry-2');
	assert.equal(
		first.retry.command,
		`npx mark-static import '${site}' --out-dir '${out}-retry-2' --max-pages 40`
	);
	assert.match(first.retry.replay, /--review-file .* --dry-run/);
	assert.ok(output.join('\n').includes(first.retry.command));
	const edits = path.join(out, 'docs/index.md');
	await fs.writeFile(edits, '# My edits');
	await fs.writeFile(path.join(out, 'markstatic.config.js'), 'export default {}');
	await remoteImport([
		site,
		'--out-dir',
		first.retry.output,
		'--max-pages',
		String(first.retry.maxPages)
	]);
	const second = JSON.parse(
		await fs.readFile(path.join(first.retry.output, 'mark-static-import.json'))
	);
	assert.equal(second.pages.length, 40);
	assert.equal(second.partial, false);
	assert.equal(second.retry, undefined);
	assert.equal(await read('index.md'), '# My edits');
	assert.equal(
		await fs.readFile(path.join(out, 'markstatic.config.js'), 'utf8'),
		'export default {}'
	);
	assert.deepEqual(await report(), first);
});

test('retry quotes shell punctuation and respects the hard page limit', async (t) => {
	const routes = { [site]: '<h1>Home</h1>' };
	for (let i = 1; i <= 105; i++) {
		routes[site] += `<a href="p${i}">More</a>`;
		routes[site + 'p' + i] = '<h1>Next</h1>';
	}
	const { out, run, output, report } = await fixture(t, routes);
	const project = out + "'s $(example)";
	await remoteImport([site, '--out-dir', project + '/', '--json']);
	const first = JSON.parse(output[0]);
	assert.equal(first.retry.maxPages, 100);
	assert.equal(first.retry.output, project + '-retry');
	assert.ok(first.retry.command.includes(`'${out}'\\''s $(example)-retry'`));
	await run(site, '--max-pages', '100');
	const final = await report();
	assert.equal(final.retry, undefined);
	assert.match(final.limitations.join(' '), /smaller sections/);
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

for (const file of ['README.md', 'guides/Start.markdown'])
	test('a GitHub blob URL downloads only ' + file + ' from the resolved commit', async (t) => {
		const name = path.posix.basename(file);
		const folder = 'b'.repeat(40);
		const markdown = '# Welcome\r\n\r\n[See also](other.md) ![Logo](logo.png)\r\n';
		const parent = tree([
			blob(name, markdown),
			blob('logo.png', png),
			...Array.from({ length: 300 }, (_, i) => blob('other' + i + '.md', '# Other'))
		]);
		const url = api + '/git/trees/';
		const nested = name !== file;
		const { run, out, read, requests, report } = await fixture(t, {
			[api + '/commits/main']: commit,
			[url + commit]: nested ? tree([{ type: 'tree', path: 'guides', sha: folder }]) : parent,
			[url + folder]: parent,
			[raw + file]: markdown
		});
		await run(repo + '/blob/main/' + file);
		assert.deepEqual(
			requests.map((request) => request.url),
			[api + '/commits/main', url + commit, ...(nested ? [url + folder] : []), raw + file]
		);
		assert.deepEqual(await fs.readdir(path.join(out, 'docs')), [name]);
		assert.equal(await read(name), markdown);
		const result = await report();
		assert.equal(result.scope, file);
		assert.deepEqual(result.pages, [{ url: raw + file, file: 'docs/' + name }]);
		assert.equal(result.partial, false);
	});

test('a missing, oversized, hidden or non-regular GitHub blob never falls back to another file', async (t) => {
	const file = 'guide.md';
	const source = repo + '/blob/main/' + file;
	const url = api + '/git/trees/' + commit;
	const routes = { [api + '/commits/main']: commit };
	const { run, requests, out } = await fixture(t, routes);
	for (const entry of [
		blob('Guide.md', '# Wrong case'),
		blob(file, '../secret', '120000'),
		blob(file, '# Executable', '100755'),
		{ ...blob(file, 'x'), size: 10 * 1024 * 1024 },
		{ type: 'tree', path: file, sha: commit }
	]) {
		routes[url] = tree([entry, blob('README.md', '# Other')]);
		await assert.rejects(run(source), /Requested GitHub file/);
	}
	assert.ok(requests.every(({ url }) => url.startsWith(api)));
	for (const [markdown, expected] of [
		['---\nprivate: true\n---\n# Excluded', /No public Markdown/],
		['---\nhidden: "Excluded"\n---\n# Other', /invalid hidden/],
		['---\nprivate: [Excluded\n---\n# Other', /Invalid frontmatter/],
		['---js\nthrow new Error("Excluded")\n---\n# Other', /Invalid frontmatter/]
	]) {
		routes[url] = tree([blob(file, markdown)]);
		routes[raw + file] = markdown;
		await assert.rejects(run(source), (error) => {
			assert.match(error.message, expected);
			assert.doesNotMatch(error.message, /Excluded/);
			return true;
		});
	}
	await assert.rejects(fs.stat(out), { code: 'ENOENT' });
});

test('finds a monorepo manual and copies only visible Markdown, recording exclusions and unsupported sources', async (t) => {
	const folder = 'packages/client/docs';
	const files = {
		'Home.markdown': '# Home',
		'private.md': '---\nprivate: true\n---\n# Excluded',
		'hidden.markdown': '---\nhidden: true\n---\n# Excluded',
		'unpublished.md': '---\npublished: false\n---\n# Excluded',
		'working.md': '---\ndraft: true\n---\n# Excluded'
	};
	const routes = { [api + '/commits/HEAD']: commit };
	const entries = [blob('README.md', '# Other')];
	for (const [file, body] of Object.entries(files)) {
		entries.push(blob(folder + '/' + file, body));
		routes[raw + folder + '/' + file] = body;
	}
	for (const file of ['SKILL.markdown', 'app.mdx', 'intro.rst', 'drafts/note.markdown'])
		entries.push(blob(folder + '/' + file, 'Excluded'));
	routes[api + '/git/trees/' + commit + '?recursive=1'] = tree(entries);
	const { run, out, report, requests } = await fixture(t, routes);
	await run(repo);
	assert.equal(requests.length, 2 + Object.keys(files).length);
	assert.deepEqual(await fs.readdir(path.join(out, 'docs')), ['Home.markdown']);
	const result = await report();
	assert.equal(result.scope, folder);
	assert.equal(result.partial, true);
	assert.equal(result.skippedCount, 8);
	assert.deepEqual(
		Object.fromEntries(result.skipped.map(({ source, reason }) => [source, reason])),
		{
			'private.md': 'private',
			'hidden.markdown': 'hidden',
			'unpublished.md': 'unpublished',
			'working.md': 'draft',
			'drafts/note.markdown': 'draft',
			'SKILL.markdown': 'Instruction file',
			'app.mdx': 'Unsupported format',
			'intro.rst': 'Unsupported format'
		}
	);
	assert.doesNotMatch(JSON.stringify(result), /Excluded/);
});

test('prefers an mdBook source over repository front pages and unrelated editions', async (t) => {
	const { run, report, requests } = await fixture(t, {
		[api + '/commits/HEAD']: commit,
		[api + '/git/trees/' + commit + '?recursive=1']: tree([
			blob('README.md', '# Project'),
			blob('CODE_OF_CONDUCT.md', '# Rules'),
			blob('src/SUMMARY.md', '# Contents'),
			blob('src/README.md', '# Book'),
			blob('editions/src/example.md', '# Other')
		]),
		[raw + 'src/SUMMARY.md']: '# Contents',
		[raw + 'src/README.md']: '# Book'
	});
	await run(repo);
	assert.equal((await report()).scope, 'src');
	assert.equal(requests.length, 4);
});

test('offers paths, counts and examples for nested manuals before downloading any bodies', async (t) => {
	const { run, requests } = await fixture(t, {
		[api + '/commits/HEAD']: commit,
		[api + '/git/trees/' + commit + '?recursive=1']: tree([
			blob('docs/start.md', '# Other'),
			blob('docs/framework/react/setup.markdown', '# Setup'),
			blob('apps/web/docs/help.md', '# Help'),
			blob('en/book.toml', '[book]'),
			blob('en/src/intro.md', '# Intro')
		])
	});
	await assert.rejects(run(repo), (error) => {
		assert.match(error.message, /--path docs \(2 Markdown files, e.g. start.md/);
		assert.match(
			error.message,
			/--path docs\/framework\/react \(1 Markdown file, e.g. setup.markdown/
		);
		assert.match(error.message, /--path apps\/web\/docs/);
		assert.match(error.message, /--path en\/src/);
		return true;
	});
	assert.equal(requests.length, 2);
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
		[repo + '/blob/main/README.md', '--ref', 'v2'],
		[repo + '/blob/main/README.md', '--path', '.'],
		[repo + '/blob/main/README.md', '--max-pages', '1'],
		[repo + '/blob/main/../README.md'],
		[repo + '/blob/main/node_modules/other.md'],
		[repo + '/blob/main/%2e%2e/README.md'],
		[repo + '/blob/main/docs/AGENTS.override.md'],
		[repo + '/blob/main/docs/NUL.markdown'],
		[repo + '/blob/main'],
		[repo + '/blob/main/test.mdx'],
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
		[
			tree(Array.from({ length: 251 }, (_, i) => blob('docs/g' + i + '.md', 'x'))),
			/250 files.*npx mark-static dev \.\/docs/
		],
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

test('large GitHub imports offer a pinned checkout and quote a selected folder as one argument', async (t) => {
	const scope = "docs'$(example)";
	const folder = 'b'.repeat(40);
	const treeUrl = api + '/git/trees/' + folder + '?recursive=1';
	const routes = {
		[api + '/commits/feature%2Fdocs']: commit,
		[api + '/git/trees/' + commit]: tree([{ type: 'tree', path: scope, sha: folder }])
	};
	const { out, run, requests } = await fixture(t, routes);
	for (const response of [
		{ body: JSON.stringify({ truncated: true }) },
		{ body: '{}', headers: { 'content-length': '10000000' } },
		tree(
			Array.from({ length: 17 }, (_, i) => ({
				...blob('page-' + i + '.md', 'x'),
				size: 2 * 1024 * 1024
			}))
		)
	]) {
		routes[treeUrl] = response;
		await assert.rejects(run(repo, '--ref', 'feature/docs', '--path', scope), (error) => {
			assert.ok(
				error.message.includes(
					'git clone --filter=blob:none --no-checkout -- ' + repo + '.git ./project-checkout'
				)
			);
			assert.ok(error.message.includes('git -C ./project-checkout checkout --detach ' + commit));
			assert.ok(
				error.message.includes(
					"npx mark-static dev './project-checkout/docs'\\''$(example)' --no-config"
				)
			);
			return true;
		});
	}
	assert.ok(requests.every(({ url }) => url.startsWith(api)));
	await assert.rejects(fs.stat(out), { code: 'ENOENT' });
});

test('progress reports counts to an interactive terminal only and leaves JSON clean', async (t) => {
	const { out, run, output } = await fixture(t, {
		[site]: '<h1>Manual</h1><img src="logo.png">',
		[site + 'logo.png']: { type: 'image/png', body: png }
	});
	const progress = [];
	t.mock.method(console, 'error', (line) => progress.push(line));
	for (const stream of [process.stdout, process.stderr]) {
		const previous = Object.getOwnPropertyDescriptor(stream, 'isTTY');
		Object.defineProperty(stream, 'isTTY', { value: true, configurable: true, writable: true });
		t.after(() => {
			if (previous) Object.defineProperty(stream, 'isTTY', previous);
			else delete stream.isTTY;
		});
	}
	await run(site, '--json');
	assert.equal(JSON.parse(output.join('')).pages.length, 1);
	assert.deepEqual(progress, []);
	await remoteImport([site, '--out-dir', out + '-interactive']);
	assert.deepEqual(progress, [
		'Reading website page 1…',
		'Reading website image 1 of 1…',
		'Writing new project…'
	]);
	progress.length = 0;
	process.stdout.isTTY = false;
	await remoteImport([site, '--out-dir', out + '-redirected']);
	process.stdout.isTTY = true;
	process.stderr.isTTY = false;
	await remoteImport([site, '--out-dir', out + '-quiet']);
	assert.deepEqual(progress, []);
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
	const result = await report();
	assert.equal(result.dependencyCount, 1);
	assert.equal(result.dependencies[0].url, site + 'Old_Name/#dynamic');
	assert.match(result.dependencies[0].reason, /Heading unavailable/);
	const built = await compileDocs({ rootDir: out, contentDir: 'docs', includeDrafts: false });
	assert.deepEqual([...built.errors, ...built.warnings], []);
});

test('a resumable website import reuses only validated in-scope responses and resolves newly admitted links', async (t) => {
	const routes = {
		[site]:
			'<h1>Home</h1><a href="intro">Intro</a><a href="next">Next</a><img src="logo.png"><script>doNotRun()</script>',
		[site + 'intro']: '<h1>Introduction</h1>',
		[site + 'next']: '<h1>Next</h1>',
		[site + 'logo.png']: { type: 'image/png', body: png }
	};
	const { out, run, read, requests, report, output } = await fixture(t, routes);
	await run(site, '--resumable', '--max-pages', '2');
	const first = await report();
	assert.equal(first.pages.length, 2);
	assert.equal(first.retry.resume, first.retry.command + ' --resume-from ' + "'" + out + "'");
	const checkpoint = path.join(out, '.mark-static-resume.json');
	assert.ok((await fs.stat(checkpoint)).isFile());
	await fs.writeFile(path.join(out, 'docs/index.md'), '# Edited after download');
	delete routes[site];
	delete routes[site + 'intro'];
	delete routes[site + 'logo.png'];
	requests.length = 0;
	const target = first.retry.output;
	await scaffold(['import', site, '--resume-from', out, '--out-dir', target, '--max-pages', '3']);
	assert.deepEqual(
		requests.map((r) => r.url),
		[site + 'next']
	);
	const next = JSON.parse(await fs.readFile(path.join(target, 'mark-static-import.json'), 'utf8'));
	assert.equal(next.reusedDownloads, 3);
	assert.equal(next.pages.length, 3);
	assert.equal(next.partial, true);
	assert.deepEqual(next.edits.preserved, []);
	assert.equal(next.edits.conflicts[0].file, 'docs/index.md');
	assert.match(next.edits.conflicts[0].reason, /both changed/);
	assert.ok(
		output.includes(
			`  git diff --no-index --no-ext-diff --no-textconv -- '${target}/docs/index.md' '${out}/docs/index.md'`
		)
	);
	assert.doesNotMatch(output.join('\n'), /Edited after download/);
	const checked = readImportReport(path.join(target, 'docs'));
	assert.equal(checked.editConflicts, 1);
	assert.match(importWarning(checked), /1 edit conflict/);
	assert.equal(await read('index.md'), '# Edited after download');
	const restored = await fs.readFile(path.join(target, 'docs/index.md'), 'utf8');
	assert.match(restored, /\[Next\]\(next\.md\)/);
	assert.doesNotMatch(restored, /doNotRun|Edited after download/);
	await assert.rejects(fs.stat(path.join(target, '.mark-static-resume.json')), { code: 'ENOENT' });
});

test('resume carries public edits across multiple attempts without caching edits or copying unrelated files', async (t) => {
	const { out, run, read, output } = await fixture(t, {
		[site]:
			'<h1>Home</h1><a href="api/intro">Intro</a><a href="new">New</a><a href="last">Last</a>',
		[site + 'api/intro']: '<h1>Introduction</h1>',
		[site + 'new']: '<h1>New</h1>',
		[site + 'last']: '<h1>Last</h1>'
	});
	await run(site, '--resumable', '--max-pages', '2');
	const edit = '# Reviewed introduction\n\nEdited paragraph.\n';
	await fs.writeFile(path.join(out, 'docs/api/intro.md'), edit);
	await fs.writeFile(path.join(out, 'docs/extra.md'), '# Untracked');
	await fs.writeFile(path.join(out, 'docs/.secret.md'), '# Secret');
	await fs.writeFile(path.join(out, 'markstatic.config.js'), 'throw Error()');
	await fs.writeFile(path.join(out, 'mark-static-import.json'), '{}');
	let previous = out;
	for (const pages of [3, 4]) {
		const target = out + '-' + pages;
		await remoteImport([
			site,
			'--resume-from',
			previous,
			'--out-dir',
			target,
			'--max-pages',
			String(pages)
		]);
		const report = JSON.parse(await fs.readFile(path.join(target, 'mark-static-import.json')));
		assert.equal(report.partial, pages === 3);
		assert.deepEqual(report.edits, {
			preserved: [{ file: 'docs/api/intro.md', url: site + 'api/intro' }],
			conflicts: []
		});
		assert.equal(await fs.readFile(path.join(target, 'docs/api/intro.md'), 'utf8'), edit);
		assert.doesNotMatch(JSON.stringify(report), /Edited paragraph|Secret|Untracked/);
		if (pages === 3)
			assert.doesNotMatch(
				await fs.readFile(path.join(target, '.mark-static-resume.json'), 'utf8'),
				/Edited paragraph/
			);
		for (const file of ['docs/extra.md', 'docs/.secret.md', 'markstatic.config.js'])
			await assert.rejects(fs.stat(path.join(target, file)), { code: 'ENOENT' });
		previous = target;
	}
	assert.match(output.join('\n'), /Preserved edits in 1 page/);
	assert.equal(await read('api/intro.md'), edit);
});

test('resume reports missing pages, private edits and links without disclosing their contents', async (t) => {
	const names = ['private', 'invalid', 'missing', 'linked', 'group/nested', 'gone', 'later'];
	const { out, run, output } = await fixture(t, {
		[site]: '<h1>Home</h1>' + names.map((name) => '<a href="' + name + '">Link</a>').join(''),
		...Object.fromEntries(names.map((name) => [site + name, '<h1>Public</h1>']))
	});
	await run(site, '--resumable', '--max-pages', '7');
	const file = (name) => path.join(out, 'docs', name);
	await fs.writeFile(file('private.md'), '---\nprivate: true\n---\n# Secret');
	await fs.writeFile(file('invalid.md'), '---\nprivate: [ Secret\n---\n# Secret');
	await fs.unlink(file('missing.md'));
	await fs.unlink(file('linked.md'));
	await fs.writeFile(path.join(out, 'extra.md'), '# Secret');
	await fs.symlink(path.join(out, 'extra.md'), file('linked.md'));
	await fs.rename(file('group'), file('old'));
	await fs.writeFile(file('old/nested.md'), '# Secret');
	await fs.symlink(file('old'), file('group'), 'dir');
	const target = out + '-next';
	await remoteImport([site, '--resume-from', out, '--out-dir', target, '--max-pages', '6']);
	const report = JSON.parse(await fs.readFile(path.join(target, 'mark-static-import.json')));
	assert.deepEqual(report.edits.preserved, []);
	assert.deepEqual(
		report.edits.conflicts.map(({ url }) => url),
		names.slice(0, -1).map((name) => site + name)
	);
	assert.match(report.edits.conflicts.at(-1).reason, /missing from the new import/);
	assert.match(output.join('\n'), /Review 6 edit conflicts/);
	assert.doesNotMatch(output.join('\n'), /git diff/);
	assert.doesNotMatch(output.join('\n') + JSON.stringify(report), /Secret/);
	for (const name of names.slice(0, 5))
		assert.match(await fs.readFile(path.join(target, 'docs', name + '.md'), 'utf8'), /# Public/);
});

test('resume cannot choose another local file or write into the original project', async (t) => {
	const { out, run, requests } = await fixture(t, {
		[site]: '<h1>Home</h1><a href="more">More</a>',
		[site + 'more']: '<h1>More</h1>'
	});
	await run(site, '--resumable', '--max-pages', '1');
	const file = path.join(out, '.mark-static-resume.json');
	const checkpoint = JSON.parse(await fs.readFile(file));
	const retry = (target) => remoteImport([site, '--resume-from', out, '--out-dir', target]);
	requests.length = 0;
	await assert.rejects(retry(path.join(out, 'new', 'nested')), /outside/);
	await fs.symlink(out, out + '-alias', 'dir');
	await assert.rejects(retry(path.join(out + '-alias', 'nested')), /outside/);
	checkpoint.responses[0].markdown.file = 'docs/../other.md';
	await fs.writeFile(file, JSON.stringify(checkpoint));
	await assert.rejects(retry(out + '-new'), /Invalid website checkpoint/);
	assert.equal(requests.length, 0);
	checkpoint.responses[0].markdown.file = 'docs/other.md';
	await fs.writeFile(file, JSON.stringify(checkpoint));
	await fs.writeFile(path.join(out, 'docs/other.md'), '# Other');
	await retry(out + '-new');
	assert.doesNotMatch(
		await fs.readFile(path.join(out + '-new', 'docs/index.md'), 'utf8'),
		/# Other/
	);
	const report = JSON.parse(await fs.readFile(path.join(out + '-new', 'mark-static-import.json')));
	assert.match(report.edits.conflicts[0].reason, /filename changed/);
});

test('website checkpoints reject wrong sources, symlinks and cached redirects out of scope', async (t) => {
	const { out, run, requests } = await fixture(t, {
		[site]: '<h1>Start</h1><a href="page">Page</a>'
	});
	await run(site, '--resumable', '--max-pages', '1');
	const retry = (source = site) =>
		remoteImport([source, '--out-dir', out + '-fresh', '--resume-from', out]);
	requests.length = 0;
	await assert.rejects(retry(site + 'other/'), /Invalid website checkpoint/);
	await assert.rejects(retry(repo), /website imports only/);
	const file = path.join(out, '.mark-static-resume.json');
	const data = JSON.parse(await fs.readFile(file, 'utf8'));
	await fs.writeFile(file, 'broken data');
	await assert.rejects(retry(), /Invalid website checkpoint/);
	await assert.rejects(
		remoteImport([site, '--out-dir', out + '-fresh', '--resume-from', out, '--resumable']),
		/first import/
	);
	data.responses[0].url = 'https://elsewhere.org/';
	await fs.writeFile(file, JSON.stringify(data));
	await assert.rejects(retry(), /Invalid cached website response/);
	await fs.rename(file, file + '-old');
	await fs.symlink(file + '-old', file);
	await assert.rejects(retry(), /Invalid website checkpoint/);
	assert.equal(requests.length, 0);
	await assert.rejects(fs.stat(out + '-fresh'), { code: 'ENOENT' });
});

test('resume flags unverified legacy edits and never reads a linked docs directory', async (t) => {
	const { out, run } = await fixture(t, {
		[site]: '<h1>Home</h1><a href="intro">Intro</a><a href="extra">Extra</a>',
		[site + 'intro']: '<h1>Original</h1>',
		[site + 'extra']: '<h1>Extra</h1>'
	});
	await run(site, '--resumable', '--max-pages', '2');
	const checkpoint = path.join(out, '.mark-static-resume.json');
	const contents = JSON.parse(await fs.readFile(checkpoint));
	delete contents.responses[0].markdown;
	await fs.writeFile(checkpoint, JSON.stringify(contents));
	const docs = path.join(out, 'docs');
	await fs.rename(docs, docs + '-old');
	await fs.writeFile(path.join(docs + '-old', 'intro.md'), '# Untracked edit');
	await fs.symlink(docs + '-old', docs, 'dir');
	const target = out + '-new';
	await remoteImport([site, '--resume-from', out, '--out-dir', target]);
	const result = JSON.parse(await fs.readFile(path.join(target, 'mark-static-import.json')));
	assert.equal(result.reusedDownloads, 2);
	assert.match(result.edits.conflicts[0].reason, /fingerprint/);
	assert.match(result.edits.conflicts[1].reason, /linked/);
	assert.equal(result.partial, true);
	assert.match(await fs.readFile(path.join(target, 'docs/intro.md'), 'utf8'), /# Original/);
	assert.doesNotMatch(JSON.stringify(result), /Untracked edit/);
});

test('raw GitHub URLs, display flags, encoded spaces and headings import only the requested public file', async (t) => {
	const name = 'First Steps.md';
	const text = '# Guide';
	const { run, read, requests, report } = await fixture(t, {
		[api + '/commits/main']: commit,
		[api + '/git/trees/' + commit]: tree([blob(name, text), blob('other.md', 'unrelated')]),
		[raw + 'First%20Steps.md']: text
	});
	for (const invalid of [
		'First%20Steps.md?access_token=test',
		'First%2520Steps.md',
		'..%2Fnote.md',
		'First%0aSteps.md'
	])
		await assert.rejects(run(raw + invalid));
	assert.equal(requests.length, 0);
	await run(
		'https://raw.githubusercontent.com/acme/project/refs/heads/main/First%20Steps.md?raw=1#install'
	);
	assert.equal((await report()).source, repo + '/blob/main/First%20Steps.md');
	assert.equal(await read(name), text);
	assert.equal(requests.length, 3);
});

async function htmlFixture(t, files) {
	const project = await fixture(t);
	const input = path.join(path.dirname(project.out), 'Offline export');
	for (const [file, contents] of Object.entries(files)) {
		const target = path.join(input, file);
		await fs.mkdir(path.dirname(target), { recursive: true });
		await fs.writeFile(target, contents);
	}
	return {
		...project,
		input,
		convert: (...flags) => scaffold(['import', input, '--html', '--out-dir', project.out, ...flags])
	};
}

test('local HTML export localizes nested links, fragments and referenced images with no network', async (t) => {
	const { input, out, read, requests, output, report, convert } = await htmlFixture(t, {
		'index.html': `<head><title>Home</title><base href="https://elsewhere.org/"></head>
			<main><h1 id="top">Guide</h1>
			<p><a href="api/First%20Steps.htm#install">Install</a> <a href="https://example.org/help">Help</a></p>
			<img src="assets/log%20in.png" alt="Logo"><img src="assets/shape.svg" alt="Shape"></main>`,
		'api/First Steps.htm': `<article><h1>First steps</h1><h2 id="install">Install</h2>
			<a href="../#top">Home</a> <a href="#install">Here</a>
			<img src="/assets/log%20in.png" alt="Logo">
			<pre><code class="language-js">a &lt; b\n    indented</code></pre></article>`,
		'assets/log in.png': png,
		'assets/unused.png': png,
		'assets/shape.svg':
			'<svg onload="bad()"><image href="https://elsewhere.org/tracker"/><rect width="7"/><script>bad()</script></svg>',
		'app.js': 'throw Error()',
		'notes.md': '# Private notes'
	});
	await convert('--json');
	const result = await report();
	assert.deepEqual(JSON.parse(output.join('')), result);
	assert.equal(result.kind, 'html');
	assert.equal(result.maxPages, 25);
	assert.equal(result.source, path.basename(input));
	assert.equal(result.partial, false);
	assert.deepEqual(
		result.pages.map(({ file }) => file),
		['docs/index.md', 'docs/api/first-steps.md']
	);
	assert.equal(result.images.length, 2);
	assert.equal(result.code.blocks, 1);
	assert.equal(result.retry, undefined);
	const home = await read('index.md');
	assert.ok(home.includes('[Install](api/first-steps.md#install)'));
	assert.ok(home.includes('[Help](https://example.org/help)'));
	assert.ok(home.includes('![Logo](images/1-log-in.png)'));
	const guide = await read('api/first-steps.md');
	assert.ok(guide.includes('[Home](../index.md#top) [Here](#install)'));
	assert.ok(guide.includes('![Logo](../images/1-log-in.png)'));
	assert.ok(guide.includes('a < b\n    indented'));
	assert.deepEqual(await fs.readFile(path.join(out, result.images[0].file)), png);
	const svg = await read('images/2-shape.svg');
	assert.match(svg, /<rect width="7"/);
	assert.doesNotMatch(svg, /script|onload|elsewhere|bad/);
	assert.equal(requests.length, 0);
	assert.equal(dns.lookup.mock.calls.length, 0);
	const checked = readImportReport(path.join(out, 'docs'));
	assert.equal(checked.kind, 'html');
	assert.equal(importWarning(checked), undefined);
	const built = await compileDocs({ rootDir: out, contentDir: 'docs', includeDrafts: false });
	assert.deepEqual([...built.errors, ...built.warnings], []);
	assert.equal(built.unresolved.size, 0);
});

test('a single HTML file cannot import siblings or activate hidden and out-of-scope resources', async (t) => {
	const { input, out, requests, report, read } = await htmlFixture(t, {
		'Start.htm': `<main><h1 onclick="bad()">Start</h1>
			<p><a href="sibling.html">Sibling</a><a href="#missing">Missing</a></p>
			<p><a href="javascript:bad()">Danger</a><a href="file:///PRIVATE">Local</a>
			<a href="https://bad.example.org/path?key=PRIVATE">Other</a></p>
			<iframe srcdoc="PRIVATE"></iframe><form>PRIVATE</form><script>PRIVATE</script>
			<div hidden>PRIVATE</div><div style="display: none">PRIVATE</div><span aria-hidden="true">PRIVATE</span>
			<nav><img src="nav.png"></nav><pre>sample<img src="nav.png"></pre>
			<img src="https://bad.example.org/pixel.png"><img src="data:image/png;base64,PRIVATE">
			<img src="file:///PRIVATE.png"><img src="../PRIVATE.png"><img src="%2e%2e/PRIVATE.png">
			<img src=".hidden/PRIVATE.png"><img src="assets%2fPRIVATE.png">
			<img src="fake.png"><img src="linked.png"><img src="linked-dir/picture.png">
			<img src="assets/picture.png" alt="Picture"></main>`,
		'assets/picture.png': png,
		'fake.png': '<script>PRIVATE</script>',
		'nav.png': png,
		'.hidden/PRIVATE.png': png,
		'sibling.html': '<h1>PRIVATE</h1>'
	});
	await fs.writeFile(path.join(input, '../PRIVATE.png'), png);
	await fs.symlink(path.join(input, '../PRIVATE.png'), path.join(input, 'linked.png'));
	await fs.symlink(path.join(input, 'assets'), path.join(input, 'linked-dir'), 'dir');
	await scaffold(['import', path.join(input, 'Start.htm'), '--out-dir', out]);
	assert.equal(requests.length, 0);
	const result = await report();
	assert.equal(result.partial, true);
	assert.equal(result.pages.length, 1);
	assert.deepEqual(
		result.images.map(({ url }) => url),
		['assets/picture.png']
	);
	const home = await read('index.md');
	assert.ok(home.includes('![Picture](images/1-picture.png)'));
	assert.match(home, /Sibling/);
	assert.doesNotMatch(
		home + JSON.stringify(result),
		/PRIVATE|javascript:|file:\/\/|bad\.example|sibling\.html|on[cC]lick|script>/
	);
});

test('local HTML recognizes nested Notion exports with URL-encoded UUID filenames and callouts', async (t) => {
	const home = 'Handbook ' + 'a'.repeat(32);
	const guide = 'Quick Start ' + 'b'.repeat(32);
	const wrap = (
		title,
		body
	) => `<article class="page sans"><header><h1 class="page-title">${title}</h1></header>
		<div class="page-body">${body}</div></article>`;
	const { out, read, report, convert } = await htmlFixture(t, {
		[home + '.html']: wrap(
			'Handbook',
			`<figure class="link-to-page"><a href="${encodeURIComponent(home)}/${encodeURIComponent(guide)}.html">Quick Start</a></figure>`
		),
		[home + '/' + guide + '.html']: wrap(
			'Quick Start',
			`<aside class="callout">Keep a copy</aside><a href="../${encodeURIComponent(home)}.html">Home</a>
			<figure class="image"><img src="Picture%201.png" alt="Setup"></figure>`
		),
		[home + '/Picture 1.png']: png
	});
	await convert();
	const result = await report();
	assert.equal(result.exportFormat, 'notion');
	assert.equal(result.partial, false);
	assert.ok((await read('index.md')).includes('[Quick Start](handbook/quick-start.md)'));
	const page = await read('handbook/quick-start.md');
	assert.match(page, /^# Quick Start/);
	assert.match(page, /> Keep a copy/);
	assert.ok(page.includes('[Home](../index.md)'));
	assert.ok(page.includes('![Setup](../images/1-picture-1.png)'));
	const built = await compileDocs({ rootDir: out, contentDir: 'docs', includeDrafts: false });
	assert.deepEqual([...built.errors, ...built.warnings], []);
	assert.equal(built.unresolved.size, 0);
});

test('Confluence HTML uses the wiki article, its separate page title and referenced attachments', async (t) => {
	const { read, report, convert } = await htmlFixture(t, {
		'index.html': '<h1>Space</h1><a href="Setup_12345.html#Setup-Install">Setup</a>',
		'Setup_12345.html': `<title>Space : Setup</title><div id="main">
			<div id="breadcrumbs">Private breadcrumbs</div>
			<h1 id="title-heading"><span id="title-text">Setup</span></h1>
			<div class="page-metadata">Private author</div>
			<div class="wiki-content" id="main-content"><h2 id="Setup-Install">Install</h2>
				<img src="attachments/12345/logo.png" alt="Logo">
			</div>
			<div id="attachments">Private attachment list<img src="attachments/12345/other.png"></div></div>`,
		'attachments/12345/logo.png': png,
		'attachments/12345/private.html': '<h1>Private attachment body</h1>',
		'attachments/12345/other.png': png
	});
	await convert();
	const result = await report();
	assert.equal(result.exportFormat, 'confluence');
	assert.equal(result.partial, false);
	assert.equal(result.pages.length, 2);
	assert.equal(result.images.length, 1);
	assert.ok((await read('index.md')).includes('[Setup](setup.md#Setup-Install)'));
	const guide = await read('setup.md');
	assert.match(guide, /^# Setup\n\n## Install \{#Setup-Install\}/);
	assert.ok(guide.includes('![Logo](images/1-logo.png)'));
	assert.doesNotMatch(guide, /Private|Space : Setup/);
});

test('HTML pages cannot promote hidden titles or inject leading frontmatter into the project', async (t) => {
	const { out, read, convert } = await htmlFixture(t, {
		'index.html':
			'<template><title>Secret</title></template><svg><title>Secret</title></svg><p>Reader</p>',
		'content.html': '<hr><p>private: true</p><hr><h1>Visible</h1>'
	});
	await convert();
	assert.doesNotMatch(await read('index.md'), /Secret/);
	const compiled = await compileDocs({ rootDir: out, contentDir: 'docs', includeDrafts: false });
	assert.equal(compiled.manifest.pages.length, 2);
	assert.deepEqual(compiled.errors, []);
});

test('empty, invalid or oversized local HTML fails without leaving an output directory', async (t) => {
	const { input, out, convert } = await htmlFixture(t, {
		'dynamic.html': '<script>document.write("dynamic")</script>',
		'large.html': 'x'.repeat(2 * 1024 * 1024 + 1),
		'deep.html': '<div>'.repeat(120),
		'bad.htm': Buffer.from([255, 0]),
		'empty.html': ''
	});
	await assert.rejects(convert(), /No readable public static HTML/);
	await assert.rejects(
		scaffold(['import', path.join(input, 'deep.html'), '--out-dir', out]),
		/too complex/
	);
	await assert.rejects(
		scaffold(['import', path.join(input, 'large.html'), '--out-dir', out]),
		/oversized/
	);
	await assert.rejects(fs.stat(out), { code: 'ENOENT' });
});

test('folder imports bound discovery, skip hidden, draft and symlink pages and protect existing projects', async (t) => {
	const { input, out, read, requests, report, convert } = await htmlFixture(t, {
		'index.html': '<h1>Public</h1><a href="another.html">Another page</a>',
		'another.html': '<h1>Another page</h1>',
		'.hidden/secret.html': '<h1>SECRET</h1>',
		'_drafts/secret.html': '<h1>SECRET</h1>',
		'AGENTS.html': '<h1>SECRET</h1>'
	});
	await fs.symlink(path.join(input, 'another.html'), path.join(input, 'link.html'));
	await fs.symlink(input, input + '-link', 'dir');
	await assert.rejects(localHtmlImport([input + '-link/', '--html', '--out-dir', out]), /symlinks/);
	await assert.rejects(
		localHtmlImport([path.join(input + '-link', 'index.html'), '--out-dir', out]),
		/symlinks/
	);
	await assert.rejects(
		localHtmlImport([path.join(input, 'link.html'), '--out-dir', out]),
		/symlinks/
	);
	await assert.rejects(localHtmlImport([site, '--html', '--out-dir', out]), /local/);
	await assert.rejects(convert('--resumable'), /Unknown option/);
	await assert.rejects(convert('--max-pages', '101'), /1 to 100/);
	await assert.rejects(localHtmlImport([input, '--html']), /--out-dir/);
	await convert('--max-pages', '1');
	const result = await report();
	assert.equal(result.discoveredPageUrls, 2);
	assert.equal(result.pages.length, 1);
	assert.equal(result.partial, true);
	assert.match(importWarning(readImportReport(path.join(out, 'docs'))), /Retry the HTML import/);
	assert.doesNotMatch(JSON.stringify(result), /SECRET|secret\.html|AGENTS|link\.html/);
	const home = await read('index.md');
	assert.doesNotMatch(home, /another\.html|another\.md/);
	await assert.rejects(convert(), /already exists/);
	assert.equal(await read('index.md'), home);
	assert.equal(requests.length, 0);
});
