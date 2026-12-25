import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { URL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { parseDocument } from 'htmlparser2';
import { findAll, findOne, innerText } from 'domutils';
import { compileDocs, createDocsCompiler } from '../scripts/compile-docs.mjs';
import { redirectHtml } from '../scripts/redirects.mjs';
import { createSearch } from '../src/lib/search.js';

async function fixture(t, files) {
	const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mark-static-render-'));
	t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
	for (const [name, contents] of Object.entries(files)) {
		const file = path.join(rootDir, 'docs', name);
		await fs.mkdir(path.dirname(file), { recursive: true });
		await fs.writeFile(file, contents);
	}
	return { rootDir, contentDir: 'docs', basePath: '/manual', includeDrafts: false };
}

test('resolves source files, folder landings, custom slugs, anchors and assets together', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Manual\n\n[Topic](./01.Guides/02.Getting%20Started.md?q=1#install-it)\n\n[Guides](01.Guides/)\n\n[External](https://example.org/a.md)',
		'01.Guides/README.md': '# Guides\n\n[Home](../index.md)',
		'01.Guides/02.Getting Started.md':
			'---\nslug: quick\n---\n# Intro\n\n## Install **it**\n\n[Back](./README.md)\n\n![Diagram](../img/flow%20chart.png?size=1)\n\n[PDF](../file.pdf)\n\n[Section](#install-it)\n\n[Route](/content/guides/quick#install-it)',
		'file.pdf': 'pdf',
		'img/flow chart.png': 'png',
		'img/unused.png': 'private'
	});
	const { html, assets, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	assert.match(html.get('/'), /href="\/manual\/content\/guides\/quick\?q=1#install-it"/);
	assert.match(html.get('/'), /href="\/manual\/content\/guides"/);
	assert.match(html.get('/'), /href="https:\/\/example.org\/a.md"/);
	assert.match(html.get('/content/guides'), /href="\/manual\/"/);
	const topic = html.get('/content/guides/quick');
	assert.match(topic, /id="install-it"/);
	assert.match(topic, /href="#install-it"/);
	assert.match(topic, /href="\/manual\/content\/guides\/quick#install-it"/);
	assert.match(topic, /href="\/manual\/content\/guides"/);
	assert.match(topic, /src="\/manual\/content\/img\/flow%20chart.png\?size=1"/);
	assert.match(topic, /href="\/manual\/content\/file.pdf"/);
	assert.deepEqual([...assets.keys()].sort(), ['file.pdf', 'img/flow chart.png']);
});

test('reports broken anchors, links to drafts, missing files and private assets', async (t) => {
	const options = await fixture(t, {
		'README.md':
			'# Home\n\n[Bad](topic.md#gone) [Draft](draft.md) [Missing](lost.md) ![Absent](absent.png) [Private](../outside.txt) ![Hidden](.secret.png) [Escape](escape/outside.txt)',
		'topic.md': '# Topic',
		'draft.md': '---\ndraft: true\n---\n# Invisible\n\n![Private](draft.png)',
		'draft.png': 'private',
		'.secret.png': 'hidden',
		'../outside.txt': 'outside'
	});
	await fs.symlink(options.rootDir, path.join(options.rootDir, 'docs/escape'), 'junction');
	const { errors, assets, manifest } = await compileDocs(options);
	assert.equal(errors.length, 7);
	assert.match(errors.join('\n'), /heading link target not found: topic.md#gone/);
	assert.match(errors.join('\n'), /link target not found: draft.md/);
	assert.match(errors.join('\n'), /Image target not found: absent.png/);
	assert.equal(assets.size, 0);
	assert.doesNotMatch(JSON.stringify(manifest), /Invisible/);
});

test('keeps content checks separate from broken navigation', async (t) => {
	const options = await fixture(t, {
		'README.md':
			'A short note.\n\n## More\n\n## More\n\n![](pic.png) ![](https://example.org/pic.png)',
		'pic.png': 'pic'
	});
	const { errors, warnings, html } = await compileDocs(options);
	assert.deepEqual(errors, []);
	assert.equal(warnings.length, 4);
	assert.match(html.get('/'), /id="more-1"/);
});

test('uses HTML titles without repeating a shared banner in navigation and search', async (t) => {
	const banner = '<h1 align="center">Tools &amp; <strong>Docs</strong></h1>';
	const options = await fixture(t, {
		'index.md': banner,
		'Guides/index.md': banner + '\n\n## Table of contents',
		'Guides/01.Getting-Started.md': banner + '\n\n## Install\n\n## Configure',
		'other.md': '<H1 id="topic" onclick="bad()">Another <em>topic</em></H1>\n\n[Jump](#topic)',
		'markdown.md': banner + '\n\n# Markdown title',
		'custom.md': '---\ntitle: Custom\n---\n' + banner + '\n\n# Markdown title'
	});
	const compile = createDocsCompiler(options);
	const { html, manifest, errors, warnings } = await compile();
	assert.deepEqual([...errors, ...warnings], []);
	assert.equal(manifest.navigation[0].title, 'Tools & Docs');
	const guides = manifest.navigation.find((item) => item.route === '/content/guides');
	assert.equal(guides.title, 'Guides');
	assert.equal(guides.children[0].title, 'Getting Started');
	const titles = Object.fromEntries(manifest.searchIndex.map((item) => [item.route, item.title]));
	assert.equal(titles['/content/guides/getting-started'], 'Getting Started');
	assert.equal(titles['/content/other'], 'Another topic');
	assert.equal(titles['/content/markdown'], 'Markdown title');
	assert.equal(titles['/content/custom'], 'Custom');
	assert.deepEqual(manifest.pages[0].headings, []);
	assert.match(html.get('/content/other'), /<h1 id="topic">Another <em>topic<\/em><\/h1>/);
	assert.match(html.get('/content/other'), /href="#topic"/);
	const file = path.join(options.rootDir, 'docs/index.md');
	await fs.writeFile(file, '<h1>New home</h1>');
	const changed = await compile([file]);
	assert.equal(changed.stats.parsed, 1);
	assert.equal(
		changed.manifest.navigation.find((item) => item.route === '/content/guides').title,
		'Tools & Docs'
	);
	assert.deepEqual(changed.manifest, (await compileDocs(options)).manifest);
});

test('accepts a single opening H2 after an attribution and keeps its original anchor', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'> Reprinted with permission.\n\n## History of **tools**\n\n### Origins\n\n[Back](#history-of-tools)',
		'lts.md': '## Long Term Support\n\nDetails.'
	});
	const { errors, warnings, html, manifest } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	assert.deepEqual(
		manifest.pages.map((page) => page.title),
		['History of tools', 'Long Term Support']
	);
	assert.equal(manifest.pages[0].headings[0].depth, 2);
	assert.match(html.get('/'), /<h2 id="history-of-tools">/);
	assert.match(html.get('/'), /href="#history-of-tools"/);
});

test('still warns on missing titles, examples, stripped HTML and ambiguous H2s', async (t) => {
	const files = {
		'empty.md': '<h1>  <script>invisible</script> </h1>',
		'comment.md': '<!-- <h1>Hidden</h1> -->',
		'code.md': '```html\n<h1>Example</h1>\n```',
		'pre.md': '<pre><h1>Example</h1></pre>',
		'quoted.md': '> # Quoted title',
		'untitled.md': 'A short note.',
		'section.md': 'Body.\n\n## Later section',
		'peers.md': '## First\n\n## Second',
		'deep.md': '### Subsection'
	};
	const { errors, warnings } = await compileDocs(await fixture(t, files));
	assert.deepEqual(errors, []);
	assert.equal(warnings.length, Object.keys(files).length);
	for (const file of Object.keys(files)) {
		assert.ok(
			warnings.some((warning) => warning.startsWith(file + ': missing page title')),
			file
		);
	}
});

test('scopes fallback titles by source path and prefers titles added upstream', async (t) => {
	const options = await fixture(t, {
		'todo.md': '- [Options](guide/index.md)',
		'guide/index.md': 'Guide contents',
		'guide/todo.md': '- Another list'
	});
	const original = await compileDocs(options);
	assert.equal(original.warnings.length, 3);
	options.config = { fallbackTitles: { 'todo.md': '  TODO list  ', 'guide/index.md': 'Guide' } };
	const compile = createDocsCompiler(options);
	const { errors, warnings, html, manifest } = await compile();
	assert.deepEqual(errors, []);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /guide\/todo.md: missing page title/);
	assert.deepEqual(html, original.html);
	const todo = manifest.pages.find((page) => page.route === '/content/todo');
	assert.equal(todo.title, 'TODO list');
	assert.deepEqual(todo.frontmatter, {});
	assert.deepEqual(todo.headings, []);
	assert.equal(todo.breadcrumb[0].title, todo.title);
	assert.equal(manifest.navigation.find((item) => item.route === todo.route).title, todo.title);
	assert.equal(manifest.searchIndex.find((item) => item.route === todo.route).title, todo.title);
	assert.equal(manifest.pages.find((page) => page.route === '/content/guide').title, 'Guide');

	const file = path.join(options.rootDir, 'docs/todo.md');
	for (const source of [
		'# Tasks',
		'<h1>Tasks</h1>',
		'## Tasks',
		'---\ntitle: Tasks\n---\n- Item'
	]) {
		await fs.writeFile(file, source);
		const updated = await compile([file]);
		assert.equal(updated.manifest.pages.find((page) => page.route === todo.route).title, 'Tasks');
		assert.doesNotMatch(JSON.stringify(updated.manifest), /TODO list/);
	}
});

test('rejects invalid fallback titles instead of hiding missing titles', async (t) => {
	const options = await fixture(t, { 'todo.md': '- Item' });
	for (const fallbackTitles of ['Tasks', [], { 'todo.md': '  ' }, { 'todo.md': 1 }]) {
		await assert.rejects(compileDocs({ ...options, config: { fallbackTitles } }), /fallbackTitles/);
	}
});

test('checks sibling headings per section while keeping page-wide fragment IDs', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Cloud',
			'## First',
			'### Deploy',
			'#### Read logs',
			'## Second',
			'### Deploy',
			'#### Read logs',
			'###### Example',
			'#### Read Logs',
			'### deploy',
			'#### Read logs',
			'[Other logs](#read-logs-3)'
		].join('\n\n')
	});
	const { html, warnings, errors } = await compileDocs(options);
	assert.deepEqual(errors, []);
	assert.deepEqual(warnings, [
		'index.md: duplicate level 4 heading: Read Logs',
		'index.md: duplicate level 3 heading: deploy'
	]);
	assert.match(html.get('/'), /id="read-logs-3"/);
	assert.match(html.get('/'), /href="#read-logs-3"/);
});

test('distinguishes case-sensitive API properties but warns for an exact duplicate', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Request\n\n### request.url\n\n### request.URL\n\n### request.URL'
	});
	const { html, warnings } = await compileDocs(options);
	assert.deepEqual(warnings, ['index.md: duplicate level 3 heading: request.URL']);
	assert.match(html.get('/'), /id="requesturl-1"/);
	assert.match(html.get('/'), /id="requesturl-2"/);
});

test('editing one of 100 pages only parses and renders that page', async (t) => {
	const files = Object.fromEntries(
		Array.from({ length: 100 }, (_, i) => [
			`page-${i}.md`,
			`# Page ${i}\n\n[Next](page-${(i + 1) % 100}.md)`
		])
	);
	const options = await fixture(t, files);
	const compile = createDocsCompiler(options);
	const initial = await compile();
	assert.deepEqual(initial.stats, { parsed: 100, rendered: 100 });
	const file = path.join(options.rootDir, 'docs/page-42.md');
	await fs.appendFile(file, '\n\nNew paragraph');
	const edited = await compile([file]);
	assert.deepEqual(edited.stats, { parsed: 1, rendered: 1 });
	assert.match(edited.html.get('/content/page-42'), /New paragraph/);
	assert.match(
		edited.manifest.searchIndex.find((page) => page.id === 'page-42').searchText,
		/New paragraph/
	);
	const fresh = await compileDocs(options);
	assert.deepEqual(edited.manifest, fresh.manifest);
	assert.deepEqual(edited.html, fresh.html);
	assert.deepEqual(edited.errors, []);
});

test('incremental compilation rechecks inbound links, drafts, headings and changed assets', async (t) => {
	const options = await fixture(t, {
		'README.md': '# Home\n\n[Go](guide/page.md?q=1#start)',
		'guide/README.md': '# Guide',
		'guide/page.md': '# Start\n\n![](photo.jpg)',
		'guide/photo.jpg': 'image'
	});
	const compile = createDocsCompiler(options);
	const dir = path.join(options.rootDir, 'docs/guide');
	const landing = path.join(dir, 'README.md');
	const file = path.join(dir, 'page.md');
	const photo = path.join(dir, 'photo.jpg');
	const initial = await compile();
	assert.equal(initial.assets.size, 1);
	await fs.writeFile(landing, '---\nslug: intro\n---\n# Guide');
	let result = await compile([landing]);
	assert.deepEqual(result.errors, []);
	assert.deepEqual(result.warnings, initial.warnings);
	assert.match(result.html.get('/'), /href="\/manual\/content\/intro\/page\?q=1#start"/);
	assert.deepEqual(result.stats, { parsed: 1, rendered: 1 });
	await fs.unlink(photo);
	result = await compile([photo]);
	assert.match(result.errors.join(), /Image target not found/);
	assert.equal(result.assets.size, 0);
	await fs.writeFile(photo, 'restored');
	await fs.writeFile(file, '# Renamed\n\n![Photo](photo.jpg)');
	result = await compile([photo, file]);
	assert.equal(result.errors.length, 1);
	assert.match(result.errors[0], /heading link target not found/);
	assert.equal(result.assets.size, 1);
	await fs.writeFile(file, '---\ndraft: true\n---\n# Start\n\n![Photo](photo.jpg)');
	result = await compile([file]);
	assert.equal(result.assets.size, 0);
	assert.match(result.errors.join(), /link target not found/);
	assert.equal(result.html.has('/content/intro/page'), false);
	await fs.rm(dir, { recursive: true });
	result = await compile([file, dir]);
	assert.equal(result.manifest.pages.length, 1);
	await fs.mkdir(dir);
	await fs.writeFile(file, '# Start');
	result = await compile([dir, file]);
	assert.deepEqual(result.errors, []);
	assert.match(result.html.get('/'), /\/manual\/content\/guide\/page/);
	await fs.writeFile(file, '---\norder: invalid\n---\n# Start');
	await assert.rejects(compile([file]), /order/);
	await fs.writeFile(file, '# Start');
	result = await compile([file]);
	assert.deepEqual(result.manifest, (await compileDocs(options)).manifest);
});

test('indexes sanitized HTML anchors, including tables, before resolving forward links', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Start\n\n[API](/docs/api.md?q=1#API_ID) [Old](api.md#old) [Table](api.md#row) [Span](api.md#note)',
		'api.md': [
			'# API',
			'<a id="api_id" onclick="bad()"></a><a name="old"></a>',
			'| Key |\n| --- |\n| <a id=row>Row</a> |',
			'<span id="note">Note</span>'
		].join('\n\n')
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const home = result.html.get('/');
	for (const suffix of ['?q=1#api_id', '#old', '#row', '#note'])
		assert.ok(home.includes('href="/manual/content/api' + suffix + '"'));
	const api = result.html.get('/content/api');
	assert.match(api, /<a id="api_id"><\/a>/);
	assert.match(api, /<a name="old"><\/a>/);
	assert.doesNotMatch(api, /onclick/);
	const file = path.join(options.rootDir, 'docs/api.md');
	await fs.writeFile(
		file,
		'# API\n\n`<a id="api_id">`\n\n<script id="old"></script>\n\n<!-- <a id="row"> -->'
	);
	const removed = await compile([file]);
	assert.equal(removed.errors.length, 4);
	assert.equal(removed.stats.rendered, 2);
	await fs.writeFile(file, '# API\n\n<a id="API_ID"></a>');
	const edited = await compile([file]);
	assert.match(edited.html.get('/'), /api\?q=1#API_ID/);
	assert.equal(edited.errors.length, 3);
	assert.equal(edited.stats.rendered, 1);
});

test('keeps one destination for adjacent explicit anchors and headings in either order', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Guide',
			'[Install](#install) [Options](#options) [Legacy](#old) [Exact](#Options)',
			'## Install',
			'<a id="install"></a>',
			'<a id="options"></a>',
			'## Options',
			'<a id="Options" name="old"></a>',
			'<a id="Options"></a>',
			'<a id="install" href="https://example.com">Reference</a>'
		].join('\n\n')
	});
	const { html, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const page = html.get('/');
	const nodes = findAll((tag) => !!tag.attribs.id, parseDocument(page).children);
	const ids = nodes.map((tag) => tag.attribs.id);
	assert.equal(new Set(ids).size, ids.length);
	assert.match(page, /<h2 id="install">Install<\/h2>/);
	assert.match(page, /<h2 id="options">Options<\/h2>/);
	assert.match(page, /<a id="Options" name="old">/);
	assert.match(page, /href="https:\/\/example.com"[^>]*>Reference<\/a>/);
});

test('distinct sections keep their original link targets, unique navigation and searchable IDs after edits', async (t) => {
	const body = [
		'# API',
		'<a id="options"></a>',
		'## Options (Object)',
		'## Transport',
		'### Options',
		'Transport-specific values.',
		'## Streams',
		'### Options',
		'<a name="options-2"></a>'
	].join('\n\n');
	const options = await fixture(t, {
		'index.md':
			'# Start\n\n[Original](api.md#options) [Transport](api.md#options-3) [Streams](api.md#options-1)',
		'api.md': body
	});
	const compile = createDocsCompiler(options);
	const { html, manifest, errors, warnings } = await compile();
	assert.deepEqual([...errors, ...warnings], []);
	const page = html.get('/content/api');
	assert.match(page, /<a id="options"><\/a>/);
	assert.match(page, /<h3 id="options-3">Options<\/h3>/);
	assert.match(page, /<h3 id="options-1">Options<\/h3>/);
	const api = manifest.pages.find((item) => item.route === '/content/api');
	assert.deepEqual(
		api.headings.filter((h) => h.title === 'Options').map((h) => h.id),
		['options-3', 'options-1']
	);
	assert.equal(
		createSearch(manifest.searchIndex)('Transport-specific values')[0].route,
		'/content/api#options-3'
	);
	const file = path.join(options.rootDir, 'docs/api.md');
	await fs.writeFile(file, body.replace('<a id="options"></a>', ''));
	const updated = await compile([file]);
	assert.match(updated.errors.join(), /heading link target not found: api.md#options-3/);
	assert.match(updated.html.get('/content/api'), /<h3 id="options">Options<\/h3>/);
	assert.deepEqual(updated.manifest, (await compileDocs(options)).manifest);
});

test('preserves exact fragments and rewrites only unambiguous heading variants', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Manual\n\n[Options](api.md#redact-array-object) [A](api.md#ID) [B](api.md#Id) [C](api.md#id)',
		'api.md':
			'# API\n\n## `redact` (Array | Object):\n\n<a id="ID"></a><a id="id"></a>\n\n## TLS\n\n[TLS](#TLS)'
	});
	const { errors, html } = await compileDocs(options);
	assert.equal(errors.length, 1);
	assert.match(errors[0], /api.md#Id/);
	assert.match(html.get('/'), /api#redact-array--object/);
	assert.match(html.get('/'), /api#ID/);
	assert.match(html.get('/'), /api#id/);
	assert.match(html.get('/content/api'), /href="#tls"/);
});

test('recovers complete joined table rows without treating normal overflow as content', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Errors',
			'[Second](#second) [Third](#third)',
			[
				'| Code | Notes |',
				'| --- | ---: |',
				'| <a id="first">A</a> | x\\|y | <a id="second" onclick="bad()">B</a> | [See][guide] | <a name="third">C</a> | **Last** |',
				'| <a id="normal">D</a> | text | ignored | overflow |',
				'| <a id="short">E</a> | text | <a id="incomplete">F</a> |',
				'| No anchor | text | <a id="extra">G</a> | overflow |'
			].join('\n'),
			'[guide]: guide.md',
			'```md\n| A | B |\n| --- | --- |\n| <a id="x">X</a> | Y | <a id="z">Z</a> | W |\n```'
		].join('\n\n'),
		'guide.md': '# Guide'
	});
	const { html, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const home = html.get('/');
	assert.equal(home.match(/<tr>/g).length, 7);
	assert.match(home, /href="#second"/);
	assert.match(home, /href="#third"/);
	assert.match(home, /x\|y/);
	assert.match(
		home,
		/<tr>\s*<td><a id="second">B<\/a><\/td>\s*<td align="right"><a href="\/manual\/content\/guide">See<\/a>/
	);
	assert.match(home, /<a name="third">C<\/a>/);
	assert.match(home, /<strong>Last<\/strong>/);
	assert.doesNotMatch(home, /onclick|overflow|incomplete|id="extra"|<a id="z"/);
});

test('matches named API references to signatures, qualified types and grouped overloads', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# API',
			'[main][Create] [Request][] [Reply][] [Config][] [register][LibRegister]',
			'## Create',
			'### create< Server>(opts: Config)',
			'### lib.Request< Body, Server>',
			'### lib.Reply< Server>',
			'### lib.Config',
			'## Register',
			'### lib.LibRegister(plugin: Async, opts: Config)',
			'### lib.LibRegister(plugin: Sync, opts: Config)',
			'[Create]:\n    #createold-serveropts-config',
			'[Request]: #librequestserver-body',
			'[Reply]: #libreply',
			'[Config]: #libcontfig',
			'[LibRegister]: #liblibregisterplugin-old-opts-config'
		].join('\n\n')
	});
	const compile = createDocsCompiler(options);
	const { errors, warnings, html } = await compile();
	assert.deepEqual([...errors, ...warnings], []);
	const home = html.get('/');
	for (const id of [
		'create-serveropts-config',
		'librequest-body-server',
		'libreply-server',
		'libconfig',
		'register'
	]) {
		assert.ok(home.includes('href="#' + id + '"'), id);
		assert.ok(home.includes('id="' + id + '"'), id);
	}
	const file = path.join(options.rootDir, 'docs/index.md');
	await fs.appendFile(file, '\n\n<a id="libreply"></a>');
	const next = await compile([file]);
	assert.match(next.html.get('/'), /href="#libreply"/);
	assert.deepEqual(next.html, (await compileDocs(options)).html);
});

test('leaves ambiguous, unrelated and unlabelled fragments unresolved', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# API',
			'[Save][] [Get][] [Type][] [Open][] [Config][] [Send][] [plain](#libreply)',
			'## lib.Save(x)',
			'## lib.Save(y)',
			'## lib.Get(value)',
			'## lib.Type',
			'## lib.Open< Options>',
			'## lib.Config< Options>',
			'## lib.Send< Options>',
			'## lib.Reply< Body>',
			'[Save]: #libsave',
			'[Get]: #libgetaway',
			'[Type]: #libtype2',
			'[Open]: #otheropen',
			'[Config]: #libconfig\n[Settings]: #libconfig',
			'[Send]: #unrelated'
		].join('\n\n')
	});
	const result = await compileDocs(options);
	assert.equal(result.linkWarnings.length, 7);
	assert.doesNotMatch(result.html.get('/'), /href=/);
});

test('scopes missing fragment aliases to one source and checks the published destination on edits', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Manual\n\n[Old](#gone) [Here](#manual) [Local](#old)',
		'guide.md': '---\nslug: help\n---\n# Help\n\n<a id="config"></a>\n\n[Unknown](#gone)'
	});
	options.config = {
		fragmentAliases: {
			'index.md#gone': 'guide.md#config',
			'index.md#manual': 'guide.md#config',
			'index.md#old': '#manual'
		}
	};
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual(result.errors, []);
	assert.equal(result.linkWarnings.length, 1);
	assert.match(result.linkWarnings[0], /guide.md.*#gone/);
	assert.match(result.html.get('/'), /href="\/manual\/content\/help#config">Old/);
	assert.match(result.html.get('/'), /href="#manual">Here/);
	assert.match(result.html.get('/'), /href="#manual">Local/);
	const file = path.join(options.rootDir, 'docs/guide.md');
	await fs.writeFile(file, '# Help\n\n<script id="config"></script>');
	const missing = await compile([file]);
	assert.match(missing.errors.join(), /Invalid fragment alias.*index.md#gone.*guide.md#config/);
	assert.doesNotMatch(missing.html.get('/'), /#config/);
	await fs.writeFile(file, '# Help\n\n## Config');
	const restored = await compile([file]);
	assert.deepEqual(restored.errors, []);
	assert.match(restored.html.get('/'), /href="\/manual\/content\/guide#config">Old/);
	assert.deepEqual(restored.html, (await compileDocs(options)).html);
});

test('fragment aliases cannot link to unpublished pages or bypass sanitization', async (t) => {
	const options = await fixture(t, {
		'index.md': '# API\n\n[Hidden](#old) [Unsafe](#unsafe) [Missing](#missing)',
		'draft.md': '---\ndraft: true\n---\n# Draft'
	});
	options.config = {
		fragmentAliases: {
			'index.md#old': 'draft.md#draft',
			'index.md#unsafe': 'javascript:alert(1)#api',
			'index.md#missing': 'index.md#old'
		}
	};
	const result = await compileDocs(options);
	assert.equal(result.errors.length, 3);
	assert.doesNotMatch(result.html.get('/'), /href=|javascript:/);
});

test('uses Unicode for non-Latin filenames without enabling locales', async (t) => {
	const options = await fixture(t, {
		'zh-CN/术语表.md':
			'# 术语表\n\n[Link](./使用.md#' + encodeURIComponent('方案一：让`--`成为语法的一部分') + ')',
		'zh-CN/使用.md': '# 使用\n\n## 方案一：让`--`成为语法的一部分'
	});
	const { errors, warnings, html } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	assert.ok(html.has('/content/zh-cn/使用'));
	const source = parseDocument(html.get('/content/zh-cn/术语表'));
	const link = findOne((tag) => tag.name === 'a', source.children);
	assert.equal(
		decodeURIComponent(link.attribs.href),
		'/manual/content/zh-cn/使用#方案一让--成为语法的一部分'
	);
});

test('resolves repository-root paths, bare reference labels and links to the docs root', async (t) => {
	const options = await fixture(t, {
		'api.md':
			'# API\n\n[Root](.) [Other](/docs/other.md) ![Logo](/docs/logo.png) [Tracing](tc) [Local](logo.png)\n\n[tc]: https://example.com/tracing#start\n[logo.png]: https://example.com/image',
		'other.md': '# Other',
		'logo.png': 'image'
	});
	const { errors, html, assets } = await compileDocs(options);
	assert.deepEqual(errors, []);
	const page = html.get('/content/api');
	assert.match(page, /href="\/manual\/"/);
	assert.match(page, /href="\/manual\/content\/other"/);
	assert.match(page, /src="\/manual\/content\/logo.png"/);
	assert.match(page, /href="https:\/\/example.com\/tracing#start"/);
	assert.match(page, /href="\/manual\/content\/logo.png"/);
	assert.deepEqual([...assets.keys()], ['logo.png']);
});

test('resolves extensionless source paths including /docs links and rechecks the published route', async (t) => {
	const options = await fixture(t, {
		'guides/intro.md':
			'# Intro\n\n[Config](/docs/req_config?q=1#TLS) [Errors](../handling_errors) [Nested](./more)',
		'req_config.md': '---\nslug: config\n---\n# Request Config\n\n## TLS',
		'handling_errors.md': '# Handling Errors',
		'guides/more.MD': '# More'
	});
	const compile = createDocsCompiler(options);
	const first = await compile();
	assert.deepEqual([...first.errors, ...first.warnings], []);
	const intro = first.html.get('/content/guides/intro');
	assert.match(intro, /href="\/manual\/content\/config\?q=1#tls"/);
	assert.match(intro, /href="\/manual\/content\/handling-errors"/);
	assert.match(intro, /href="\/manual\/content\/guides\/more"/);
	const file = path.join(options.rootDir, 'docs/req_config.md');
	await fs.writeFile(file, '# Updated\n\n## TLS');
	const updated = await compile([file]);
	assert.match(
		updated.html.get('/content/guides/intro'),
		/href="\/manual\/content\/req-config\?q=1#tls"/
	);
	await fs.writeFile(file, '---\ndraft: true\n---\n# Private\n\n## TLS');
	assert.match((await compile([file])).errors.join(), /link target not found: \/docs\/req_config/);
});

test('extensionless links keep existing assets and folder landings and never guess a missing directory', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Manual\n\n[File](/docs/notice) [Landing](guide) [Missing](topic/) ![Picture](/docs/topic)',
		notice: 'text',
		'notice.md': '---\nslug: notice-page\n---\n# Notice',
		'guide/index.md': '# Landing',
		'guide.md': '---\nslug: guide-page\n---\n# Guide',
		'topic.md': '# Topic'
	});
	const { html, assets, errors } = await compileDocs(options);
	assert.deepEqual([...assets.keys()], ['notice']);
	assert.match(html.get('/'), /href="\/manual\/content\/guide">Landing/);
	assert.equal(errors.length, 2);
	assert.match(errors.join(), /link target not found: topic\//);
	assert.match(errors.join(), /Image target not found: \/docs\/topic/);
});

test('repositoryLinks maps only explicit link destinations, keeping local pages and assets first', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Manual\n\n[API](./api/) [Folder](/example) [Example](/example/yargs.html?plain=1#L2) [Local](logo.png)',
		'api/client.md': '# Client',
		'logo.png': 'logo',
		'../example/yargs.html': '<script>private()</script>'
	});
	options.config = {
		site: { repositoryUrl: 'https://github.com/acme/client.git', repositoryPath: 'docs/docs' },
		repositoryLinks: {
			api: 'docs/docs/api/',
			example: 'example/',
			'example/yargs.html': 'example/My demo.html',
			'logo.png': 'other.png'
		}
	};
	const compile = createDocsCompiler(options);
	const first = await compile();
	assert.deepEqual([...first.errors, ...first.warnings], []);
	assert.deepEqual([...first.assets.keys()], ['logo.png']);
	const page = first.html.get('/');
	assert.match(page, /href="https:\/\/github.com\/acme\/client\/tree\/HEAD\/docs\/docs\/api"/);
	assert.match(page, /href="https:\/\/github.com\/acme\/client\/tree\/HEAD\/example"/);
	assert.match(
		page,
		/href="https:\/\/github.com\/acme\/client\/blob\/HEAD\/example\/My%20demo.html\?plain=1#L2"/
	);
	assert.match(page, /href="\/manual\/content\/logo.png"/);
	assert.doesNotMatch(page, /private|other.png/);
	const file = path.join(options.rootDir, 'docs/api/index.md');
	await fs.writeFile(file, '# API');
	const updated = await compile([file]);
	assert.match(updated.html.get('/'), /href="\/manual\/content\/api">API/);
	assert.doesNotMatch(updated.html.get('/'), /tree\/HEAD\/docs\/docs\/api/);
});

test('repository links reject invalid paths, drafts, unmapped files, images and missing repository settings', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Manual\n\n[Folder](/example) [Other](/example/missing.html) ![Image](/example) [Draft](draft.md)',
		'draft.md': '---\ndraft: true\n---\n# Draft'
	});
	const config = { repositoryLinks: { example: 'example/', 'draft.md': 'hidden.md' } };
	const result = await compileDocs({ ...options, config });
	assert.equal(result.errors.length, 4);
	assert.match(result.errors.join(), /repositoryLinks requires/);
	config.site = { repositoryUrl: 'https://github.com/acme/client' };
	const linked = await compileDocs({ ...options, config });
	assert.equal(linked.errors.length, 3);
	assert.doesNotMatch(linked.html.get('/'), /hidden.md|HEAD\/example\/missing/);
	for (const repositoryLinks of [
		[],
		false,
		{ '../a': 'b' },
		{ a: '../example' },
		{ a: '/absolute' },
		{ a: 'a/.private' },
		{ a: 'javascript:alert(1)' },
		{ a: true }
	])
		await assert.rejects(
			compileDocs({ ...options, config: { ...config, repositoryLinks } }),
			/repositoryLinks/
		);
});

test('reports stale in-page links and links to repository sources without publishing outside files', async (t) => {
	const options = await fixture(t, {
		'guide/info.md':
			'# Info\n\n[One](#obsolete) [Two](#obsolete) [Repo](../../README.md#about) [Code](../../examples/a%20b.js)',
		'../README.md': '# Private file',
		'../examples/a b.js': 'private'
	});
	const result = await compileDocs(options);
	assert.deepEqual(result.errors, []);
	assert.equal(result.warnings.length, 3);
	assert.match(result.warnings.join('\n'), /guide\/info.md.*#obsolete/);
	assert.match(result.warnings.join('\n'), /site.repositoryUrl/);
	assert.equal(result.assets.size, 0);
	const page = result.html.get('/content/guide/info');
	assert.match(page, /<span>One<\/span> <span>Two<\/span>/);
	assert.doesNotMatch(page, /href=|private/i);
	const configured = await compileDocs({
		...options,
		config: { site: { repositoryUrl: 'https://github.com/acme/docs/' } }
	});
	assert.equal(configured.warnings.length, 1);
	assert.equal(configured.assets.size, 0);
	const linked = configured.html.get('/content/guide/info');
	assert.match(linked, /https:\/\/github.com\/acme\/docs\/blob\/HEAD\/README.md#about/);
	assert.match(linked, /blob\/HEAD\/examples\/a%20b.js/);
});

test('compatibility fallbacks cannot bypass the sanitizer or publish hidden or out-of-tree files', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Docs\n\n[Bad](ref) [Hidden](../.secret/file.md) [Escape](../../outside.md) ![Image](../private.png) [Draft](/docs/private.md)\n\n[ref]: javascript:alert(1)',
		'private.md': '---\ndraft: true\n---\n# Secret'
	});
	const { errors, assets, html } = await compileDocs(options);
	assert.equal(errors.length, 5);
	assert.equal(assets.size, 0);
	assert.doesNotMatch(html.get('/'), /javascript:/);
});

test('resolves moved pages and cross-page sections by destination, preserving queries and real targets', async (t) => {
	const options = await fixture(t, {
		'guides/intro.md':
			'# Intro\n\n[Moved](../old.md?from=guide) [Renamed](../api.md?view=full#old) [Now elsewhere](/docs/api.md#other) [Real](../api.md#current)',
		'api.md': '---\nslug: reference\n---\n# API\n\n## Current',
		'new.md': '# New\n\n## Moved'
	});
	options.config = {
		fragmentAliases: {
			'old.md': 'new.md#moved',
			'api.md#old': '#current',
			'api.md#other': 'new.md#moved',
			'api.md#current': 'new.md#moved'
		}
	};
	const compile = createDocsCompiler(options);
	const { errors, warnings, html } = await compile();
	assert.deepEqual([...errors, ...warnings], []);
	const intro = html.get('/content/guides/intro');
	assert.match(intro, /href="\/manual\/content\/new\?from=guide#moved">Moved/);
	assert.match(intro, /href="\/manual\/content\/reference\?view=full#current">Renamed/);
	assert.match(intro, /href="\/manual\/content\/new#moved">Now elsewhere/);
	assert.match(intro, /href="\/manual\/content\/reference#current">Real/);
	const old = path.join(options.rootDir, 'docs/old.md');
	await fs.writeFile(old, '# Restored');
	const restored = await compile([old]);
	assert.match(
		restored.html.get('/content/guides/intro'),
		/href="\/manual\/content\/old\?from=guide"/
	);
	const moved = path.join(options.rootDir, 'docs/new.md');
	await fs.writeFile(moved, '---\ndraft: true\n---\n# New\n\n## Moved');
	const missing = await compile([moved]);
	assert.match(missing.errors.join(), /Invalid fragment alias for api.md#other/);
	assert.doesNotMatch(missing.html.get('/content/guides/intro'), /new#moved/);
});

test('missing page aliases do not match existing drafts or unrelated fragments', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Start\n\n[Draft](draft.md) [Missing](lost.md#unknown) [Bad](moved.md)',
		'draft.md': '---\ndraft: true\n---\n# Draft'
	});
	options.config = {
		fragmentAliases: {
			'draft.md': 'index.md#start',
			'lost.md': 'index.md#start',
			'moved.md': 'https://example.com/#unsafe'
		}
	};
	const { errors, html } = await compileDocs(options);
	assert.equal(errors.length, 3);
	assert.doesNotMatch(html.get('/'), /href="#start"|example.com/);
});

test('links existing JavaScript examples to GitHub without serving executable content', async (t) => {
	const options = await fixture(t, {
		'guides/usage.md':
			'# Usage\n\n[Example](../examples/hello%20world.js?plain=1#L2) [More](/docs/examples/more.mjs)',
		'examples/hello world.js': 'throw new Error("never execute")',
		'examples/more.mjs': 'export default 0'
	});
	const plain = await compileDocs(options);
	assert.equal(plain.linkWarnings.length, 2);
	assert.doesNotMatch(plain.html.get('/content/guides/usage'), /href=/);
	options.config = { site: { repositoryUrl: 'https://github.com/acme/library.git' } };
	const defaults = await compileDocs(options);
	assert.match(defaults.html.get('/content/guides/usage'), /blob\/HEAD\/docs\/examples\/more.mjs/);
	options.config.site.repositoryPath = 'packages/client/documentation';
	const compile = createDocsCompiler(options);
	const { assets, errors, warnings, html } = await compile();
	assert.deepEqual([...errors, ...warnings], []);
	assert.equal(assets.size, 0);
	assert.ok(
		html
			.get('/content/guides/usage')
			.includes(
				'https://github.com/acme/library/blob/HEAD/packages/client/documentation/examples/hello%20world.js?plain=1#L2'
			)
	);
	const example = path.join(options.rootDir, 'docs/examples/more.mjs');
	await fs.rm(example);
	assert.match((await compile([example])).errors.join(), /link target not found.*more.mjs/);
	options.config.site.repositoryPath = '../outside';
	await assert.rejects(compileDocs(options), /repositoryPath/);
});

test('repository links resolve against nested documentation directories without escaping the repository', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Start\n\n[Library](../README.md) [Root](../../../README.md) [Outside](../../../../other.md)'
	});
	options.config = {
		site: {
			repositoryUrl: 'https://github.com/acme/library',
			repositoryPath: 'packages/my client/docs'
		}
	};
	const { html, errors } = await compileDocs(options);
	assert.match(html.get('/'), /blob\/HEAD\/packages\/my%20client\/README.md/);
	assert.match(html.get('/'), /blob\/HEAD\/README.md/);
	assert.equal(errors.length, 1);
	assert.match(errors[0], /other.md/);
});

test('a configured image root serves referenced root-relative raster images only', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Home\n\n![Screen](/images/one%20two.png?size=2#top) ![Existing](/images/local.png)',
		'images/local.png': 'local',
		'../website/static/images/local.png': 'outside',
		'../website/static/images/one two.png': 'picture',
		'../website/static/images/unused.png': 'unreferenced'
	});
	assert.match((await compileDocs(options)).errors.join(), /Image target not found/);
	options.config = { imageRoot: '../website/static' };
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.equal(result.assets.size, 2);
	assert.equal(
		result.assets.get('images/one two.png'),
		path.join(options.rootDir, 'website/static/images/one two.png')
	);
	assert.equal(
		result.assets.get('images/local.png'),
		path.join(options.rootDir, 'docs/images/local.png')
	);
	assert.match(result.html.get('/'), /src="\/manual\/content\/images\/one%20two.png\?size=2#top"/);
	const file = result.assets.get('images/one two.png');
	await fs.rm(file);
	assert.match((await compile([file])).errors.join(), /Image target not found/);
});

test('external image roots and source links reject traversal, symlinks, hidden paths and unsafe types', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Home\n\n![Hidden](/.secret.png) ![Escape](/%2e%2e/private.png) ![Link](/link.png) ![Dir](/jump/private.png) ![Relative](pic.png) ![Active](/file.svg) [File](/secret.txt) [Source](link.js) [Hidden](.private.js) ![JS](demo.js)',
		'../images/.secret.png': 'hidden',
		'../images/pic.png': 'outside',
		'../images/file.svg': '<script>bad()</script>',
		'../images/secret.txt': 'secret',
		'../private.png': 'secret',
		'.private.js': 'hidden',
		'demo.js': 'example'
	});
	const root = options.rootDir;
	await fs.symlink(root, path.join(root, 'images/jump'), 'junction');
	await fs.symlink(path.join(root, 'private.png'), path.join(root, 'images/link.png'));
	await fs.symlink(path.join(root, 'docs/demo.js'), path.join(root, 'docs/link.js'));
	options.config = {
		imageRoot: '../images',
		site: { repositoryUrl: 'https://github.com/acme/repo' }
	};
	const { errors, assets, html } = await compileDocs(options);
	assert.equal(errors.length, 10);
	assert.equal(assets.size, 0);
	assert.doesNotMatch(html.get('/'), /github.com/);
	for (const imageRoot of ['../images/jump/images', root, '../missing', '', false])
		await assert.rejects(compileDocs({ ...options, config: { imageRoot } }), /imageRoot/);
});

test('custom heading IDs survive title changes, collisions and search indexing', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home\n\n[Setup](guide.md#Quick.Setup) [API](guide.md#api)',
		'guide.md': [
			'# **Getting started** {#Quick.Setup}',
			'',
			'## API',
			'',
			'## Stable endpoint {/* #api */}',
			'',
			'## A duplicate {#api}',
			'## Internal {#_internal_}',
			'',
			'Überblick {#Überblick}',
			'---'
		].join('\n')
	});
	const compile = createDocsCompiler(options);
	const { html, manifest, warnings, errors } = await compile();
	assert.deepEqual([...errors, ...warnings], []);
	const page = manifest.pages.find((entry) => entry.route === '/content/guide');
	assert.equal(page.title, 'Getting started');
	assert.deepEqual(
		page.headings.map((item) => item.id),
		['Quick.Setup', 'api-1', 'api', 'api-2', '_internal_', 'Überblick']
	);
	assert.match(html.get('/'), /href="\/manual\/content\/guide#Quick.Setup"/);
	assert.match(
		html.get('/content/guide'),
		/<h1 id="Quick.Setup"><strong>Getting started<\/strong><\/h1>/
	);
	assert.doesNotMatch(JSON.stringify(manifest.searchIndex), /\{#|\{\/\*/);
	assert.equal(
		createSearch(manifest.searchIndex)('Stable endpoint')[0].route,
		'/content/guide#api'
	);
	const file = path.join(options.rootDir, 'docs/guide.md');
	await fs.writeFile(file, '# New text {#Quick.Setup}\n\n## Moved {#api}');
	const updated = await compile([file]);
	assert.deepEqual(updated.errors, []);
	assert.match(updated.html.get('/content/guide'), /id="api">Moved/);
});

test('checks links in every tab and sends search hits to the panel containing the match', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Setup {#ms-panel-1}',
			'',
			'::: tabs',
			'== macOS',
			'Use [the guide][guide].',
			'== Linux',
			'~~~sh',
			'uniqueLinuxInstall',
			'~~~',
			':::note',
			'## More {#more-linux}',
			'![Install](screen.png)',
			':::',
			':::',
			'',
			'Outside the tabs.',
			'',
			'[guide]: guide.md#run'
		].join('\n'),
		'guide.md': '# Instructions {#run}\n\n[Back](index.md#more-linux)',
		'screen.png': 'image'
	});
	const { manifest, html, assets, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const root = html.get('/');
	assert.match(root, /href="\/manual\/content\/guide#run"/);
	assert.match(root, /src="\/manual\/content\/screen.png"/);
	assert.ok(assets.has('screen.png'));
	assert.match(root, /data-ms-panel="Linux" id="ms-panel-3"/);
	assert.match(html.get('/content/guide'), /href="\/manual\/#more-linux"/);
	const search = createSearch(manifest.searchIndex);
	assert.equal(search('uniqueLinuxInstall')[0].route, '/#ms-panel-3');
	assert.equal(search('More')[0].route, '/#more-linux');
	assert.equal(search('Outside the tabs')[0].route, '/#ms-panel-1');
	assert.equal(search('macOS')[0].route, '/#ms-panel-2');
	assert.doesNotMatch(JSON.stringify(manifest.searchIndex), /:::|== Linux/);
	await fs.rm(path.join(options.rootDir, 'docs/screen.png'));
	assert.match((await compileDocs(options)).errors.join(), /Image target not found/);
});

test('resolves HTML page names to Markdown without publishing real HTML files or drafts', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Home\n\n[Guide](/docs/guide.html?view=full#old) [Draft](draft.html) [Real](real.html) ![Image](guide.html)',
		'guide.md': '---\nslug: help\n---\n# Help\n\n## Current\n\n[Home](./index.html#home)',
		'real.md': '# Document',
		'real.html': '<script>not a page</script>',
		'draft.md': '---\ndraft: true\n---\n# Draft'
	});
	options.config = { fragmentAliases: { 'guide.md#old': '#current' } };
	const compile = createDocsCompiler(options);
	const { html, assets, errors } = await compile();
	assert.match(html.get('/'), /href="\/manual\/content\/help\?view=full#current"/);
	assert.match(html.get('/content/help'), /href="\/manual\/#home"/);
	assert.equal(assets.size, 0);
	assert.equal(errors.length, 3);
	assert.match(errors.join(), /link target not found: draft.html/);
	assert.match(errors.join(), /link target not found: real.html/);
	assert.match(errors.join(), /Image target not found: guide.html/);
	const guide = path.join(options.rootDir, 'docs/guide.md');
	await fs.writeFile(guide, '# New\n\n## Old');
	assert.match(
		(await compile([guide])).html.get('/'),
		/href="\/manual\/content\/guide\?view=full#old"/
	);
});

test('maps exact missing references to HTTPS while protecting local files and drafts', async (t) => {
	const options = await fixture(t, {
		'guides/upgrade.md': [
			'# Upgrade',
			'',
			'See [changes] and [tokens](/about#legacy).',
			'',
			'[changes]: ../CHANGELOG.md',
			'',
			'[Other](/about#other) [Draft](../draft.md) ![Image](/about#legacy) [Broken](#missing)'
		].join('\n'),
		'draft.md': '---\ndraft: true\n---\n# Hidden'
	});
	const releases = 'https://example.org/releases';
	options.config = {
		externalLinks: {
			'CHANGELOG.md': releases,
			'about#legacy': 'https://example.org/tokens/',
			'draft.md': 'https://example.org/hidden'
		}
	};
	const compile = createDocsCompiler(options);
	const { html, warnings, errors } = await compile();
	const page = html.get('/content/guides/upgrade');
	assert.match(page, /href="https:\/\/example.org\/releases"/);
	assert.match(page, /href="https:\/\/example.org\/tokens\/"/);
	assert.doesNotMatch(page, /example.org\/hidden/);
	assert.equal(errors.length, 3);
	assert.match(errors.join(), /link target not found: \/about#other/);
	assert.match(errors.join(), /link target not found: ..\/draft.md/);
	assert.match(errors.join(), /Image target not found: \/about#legacy/);
	assert.equal(warnings.length, 1);
	const file = path.join(options.rootDir, 'docs/CHANGELOG.md');
	await fs.writeFile(file, '# Changes');
	const updated = await compile([file]);
	assert.match(updated.html.get('/content/guides/upgrade'), /href="\/manual\/content\/changelog"/);
	for (const externalLinks of [
		null,
		[],
		{ '../file': releases },
		{ file: 'javascript:alert(1)' },
		{ file: 'https://' },
		{ file: 1 }
	])
		await assert.rejects(compileDocs({ ...options, config: { externalLinks } }), /externalLinks/);
});

test('image alternatives are localized, escaped, cached and used only when missing', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home\n\n![](logo.svg) ![Original](logo.svg)\n\n[Guide](guide.md)',
		'es/index.md': '# Inicio\n\n<img src="../logo.svg"><img src="https://example.org/sponsor">',
		'guide.md': '# Guide\n\n![](logo.svg)',
		'logo.svg': '<svg/>'
	});
	options.config = {
		fallbackImageAlts: {
			'index.md': { 'logo.svg': 'Logo" onerror="alert(1)' },
			'es/index.md': { '../logo.svg': 'Logotipo', 'https://example.org/sponsor': 'Patrocinador' }
		}
	};
	const compile = createDocsCompiler(options);
	const { html, warnings } = await compile();
	assert.deepEqual(warnings, ['guide.md: image is missing alt text: logo.svg']);
	const images = findAll((tag) => tag.name === 'img', parseDocument(html.get('/')).children);
	assert.equal(images[0].attribs.alt, 'Logo" onerror="alert(1)');
	assert.equal(images[0].attribs.onerror, undefined);
	assert.equal(images[1].attribs.alt, 'Original');
	assert.match(html.get('/content/es'), /alt="Logotipo".*alt="Patrocinador"/);
	const file = path.join(options.rootDir, 'docs/guide.md');
	await fs.writeFile(file, '---\nslug: new\n---\n# Guide');
	const changed = await compile([file]);
	assert.deepEqual(changed.warnings, []);
	assert.deepEqual(changed.html, (await compileDocs(options)).html);
	for (const fallbackImageAlts of [false, [], { 'index.md': 1 }, { 'index.md': { img: ' ' } }])
		await assert.rejects(
			compileDocs({ ...options, config: { fallbackImageAlts } }),
			/fallbackImageAlts/
		);
});

test('uses the sibling file as a landing, preserving source links and the directory tree', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home\n\n[FAQ](FAQ.md) [Folder](faq/) [Short](/faq) [HTML](FAQ.html)',
		'FAQ.md': '---\norder: 9\n---\n# Questions\n\n![A](chart.png) [Child](faq/start.md)',
		'chart.png': 'image',
		'faq/start.md': '# Start\n\n[Back](./) [Source](../FAQ.md#questions)',
		'faq/index.md': '---\ndraft: true\n---\n# Hidden'
	});
	const { manifest, html, assets, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	assert.equal(manifest.pages.length, 3);
	assert.equal(manifest.searchIndex.length, 3);
	assert.doesNotMatch(JSON.stringify(manifest), /Hidden/);
	const node = manifest.navigation.find((item) => item.slug === 'faq');
	assert.equal(node.order, 9);
	assert.equal(node.title, 'Questions');
	assert.equal(node.children[0].route, '/content/faq/start');
	const child = manifest.pages.find((page) => page.route === node.children[0].route);
	assert.equal(child.breadcrumb[0].route, node.route);
	assert.equal(manifest.pages.find((page) => page.route === node.route).assetsBase, '/content');
	assert.deepEqual([...assets.keys()], ['chart.png']);
	assert.equal(html.get('/').match(/href="\/manual\/content\/faq"/g).length, 4);
	assert.match(html.get(node.route), /src="\/manual\/content\/chart.png"/);
	assert.match(html.get(child.route), /href="\/manual\/content\/faq#questions"/);
});

test('both landing pages survive edits without claiming existing sibling routes', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home\n\n[File](guide.md) [Folder](guide/) [HTML](guide.html) [Short](guide)',
		'guide.md': '# Overview',
		'guide/start.md': '# Start\n\n[Parent](./)',
		'guide-overview.md': '# Reserved'
	});
	const compile = createDocsCompiler(options);
	const original = await compile();
	const landing = path.join(options.rootDir, 'docs/guide/index.md');
	await fs.writeFile(landing, '# Landing\n\n[File](../guide.md#overview)');
	const both = await compile([landing]);
	assert.deepEqual([...both.errors, ...both.warnings], []);
	assert.equal(both.html.size, 5);
	assert.match(both.html.get('/content/guide-overview'), />Reserved</);
	assert.match(
		both.html.get('/content/guide'),
		/href="\/manual\/content\/guide-overview-2#overview"/
	);
	assert.match(both.html.get('/content/guide/start'), /href="\/manual\/content\/guide"/);
	assert.equal(both.html.get('/').match(/href="\/manual\/content\/guide-overview-2"/g).length, 2);
	assert.equal(both.html.get('/').match(/href="\/manual\/content\/guide"/g).length, 2);
	assert.deepEqual(both.manifest, (await compileDocs(options)).manifest);
	await fs.unlink(landing);
	const restored = await compile([landing]);
	assert.deepEqual(restored.html, original.html);
	assert.deepEqual(restored.manifest, original.manifest);
});

test('keeps canonical heading IDs while serving punctuated, CLI and qualified API bookmarks', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Start\n\n[Mock](vi.md?x=1#vi-usefaketimers) [Short](vi.md#useFakeTimers) [CLI](vi.md#silent) [Flag](vi.md#configplugin-plugin) [Both](vi.md#output-banner-output-footer) [Old](vi.md#old-name)',
		'vi.md': [
			'# Vi',
			'## vi.useFakeTimers',
			'## `--silent`',
			'## `--configPlugin <plugin>`',
			'## output.banner/output.footer',
			'## Old name {#current}',
			'<hr id="legacy-rule" onclick="bad()">',
			'[Here](#VI-USEFAKETIMERS) [Legacy](#legacy-rule)'
		].join('\n\n')
	});
	const { manifest, html, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const api = html.get('/content/vi');
	const home = html.get('/');
	assert.match(home, /vi\?x=1#viusefaketimers">Mock/);
	assert.match(home, /vi#viusefaketimers">Short/);
	assert.match(home, /vi#--silent">CLI/);
	assert.match(home, /vi#--configplugin-plugin">Flag/);
	assert.match(home, /vi#outputbanneroutputfooter">Both/);
	assert.match(home, /vi#current">Old/);
	assert.match(api, /href="#viusefaketimers"/);
	assert.match(api, /id="legacy-rule"/);
	assert.doesNotMatch(api, /onclick/);
	const ids = findAll((node) => node.attribs.id, parseDocument(api).children).map(
		(node) => node.attribs.id
	);
	assert.equal(new Set(ids).size, ids.length);
	for (const id of ['viusefaketimers', 'vi-usefaketimers', 'usefaketimers', 'old-name', 'silent'])
		assert.ok(ids.includes(id), id);
	const page = manifest.pages.find((p) => p.route === '/content/vi');
	assert.equal(page.headings.length, 6);
	assert.equal(
		createSearch(manifest.searchIndex)('vi.useFakeTimers')[0].route,
		'/content/vi#viusefaketimers'
	);
});

test('explicit IDs, names and manual aliases win and ambiguous aliases disappear on edits', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Home\n\n[Test](api.md#vi-test) [Named](api.md#vi-save) [Real](api.md#vi-open) [Manual](api.md#vi-run)',
		'api.md':
			'# API\n\n## vi.test\n\n## vi.save\n\n<a name="vi-save"></a>\n\n## vi.open\n\n## Real {#vi-open}\n\n## vi.run'
	});
	options.config = { fragmentAliases: { 'api.md#vi-run': '#api' } };
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual(result.errors, []);
	assert.match(result.html.get('/'), /api#vitest">Test/);
	assert.match(result.html.get('/'), /api#vi-save">Named/);
	assert.match(result.html.get('/'), /api#vi-open">Real/);
	assert.match(result.html.get('/'), /api#api">Manual/);
	assert.doesNotMatch(result.html.get('/content/api'), /id="vi-(?:save|run)"/);
	const file = path.join(options.rootDir, 'docs/api.md');
	await fs.appendFile(file, '\n\n## vi/test');
	const changed = await compile([file]);
	assert.equal(changed.errors.length, 1);
	assert.match(changed.errors[0], /api.md#vi-test/);
	assert.doesNotMatch(changed.html.get('/content/api'), /id="vi-test"/);
	assert.deepEqual(changed.html, (await compileDocs(options)).html);
});

test('redirects handle old routes, mapped fragments and unchanged bookmarks at a deployment base', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Home\n\n[Guide](/guide/en/) [Old](/guide/en?lang=en#old) [Same](guide/en.html#intro) [Plain](/legacy.html) [From section](/guide/en/index.html#top)',
		'intro.md': '# Intro',
		'api.md': '---\nslug: ref\n---\n# API\n\n## vi.fn'
	});
	options.config = {
		redirects: {
			'/guide/en#old': 'api.md#vi-fn',
			'/guide/en#top': '/',
			'/guide/en': 'intro.md',
			'/legacy.html': '/content/ref#vifn'
		}
	};
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.equal(result.manifest.pages.length, 3);
	assert.equal(result.manifest.searchIndex.length, 3);
	const home = result.html.get('/');
	assert.match(home, /href="\/manual\/content\/intro">Guide/);
	assert.match(home, /href="\/manual\/content\/ref\?lang=en#vifn">Old/);
	assert.match(home, /href="\/manual\/content\/intro#intro">Same/);
	assert.match(home, /href="\/manual\/content\/ref#vifn">Plain/);
	assert.match(home, /href="\/manual\/">From section/);
	const redirect = result.redirects.get('/guide/en');
	assert.deepEqual(redirect.files, ['guide/en.html', 'guide/en/index.html']);
	const page = redirectHtml(redirect, options.basePath);
	assert.match(
		page,
		/<noscript><meta http-equiv="refresh" content="0;url=\/manual\/content\/intro"/
	);
	function destination(hash) {
		const location = new URL('https://docs.test/manual/guide/en/?a=b&lang=en' + hash);
		let href;
		location.replace = (replaced) => (href = replaced);
		runInNewContext(page.match(/<script>([\s\S]+?)<\/script>/)[1], { location, URL });
		return href;
	}
	assert.equal(destination('#%6Fld'), 'https://docs.test/manual/content/ref?a=b&lang=en#vifn');
	assert.equal(destination('#top'), 'https://docs.test/manual/?a=b&lang=en');
	assert.equal(destination('#intro'), 'https://docs.test/manual/content/intro?a=b&lang=en#intro');
	assert.equal(destination('#%'), 'https://docs.test/manual/content/intro?a=b&lang=en#%');
	const file = path.join(options.rootDir, 'docs/api.md');
	await fs.writeFile(file, '# API\n\n## Renamed');
	await assert.rejects(compile([file]), /Invalid redirect destination.*#old/);
});

test('invalid redirects cannot overwrite paths, chain, execute code or point to drafts', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home',
		'guide.md': '# Guide',
		'draft.md': '---\ndraft: true\n---\n# Draft',
		'../static/old.html': 'existing'
	});
	for (const redirects of [
		[],
		{ '/content/guide': '/' },
		{ '/content/GUIDE.html': '/' },
		{ '/index.html': '/' },
		{ '/old': '/' },
		{ '/_app/start': '/' },
		{ '/../../outside': '/' },
		{ '//elsewhere': '/' },
		{ '/unsafe%2fpath': '/' },
		{ '/new': 'javascript:alert(1)' },
		{ '/new': 'https://example.org' },
		{ '/new': 'draft.md' },
		{ '/new': '/content/guide#missing' },
		{ '/new': '/other', '/other': '/' },
		{ '/new#old': '/' },
		{ '/new': '/', '/new/': '/' },
		{ '/new': '/', '/new/index.html': '/' }
	]) {
		await assert.rejects(compileDocs({ ...options, config: { redirects } }), /redirect/i);
	}
	const { redirects } = await compileDocs({
		...options,
		config: { redirects: { '/new': '/', '/new#</script><script>bad()': '/' } }
	});
	assert.equal(redirectHtml(redirects.get('/new')).match(/<script>/g).length, 1);
});

test('static MDX is opt-in and follows Markdown landing, draft, asset and collision rules', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Manual\n\n[Topic](topic.mdx)',
		'topic.mdx':
			'# Topic\n\n[Setup](guide/#install)\n\n<script>throw new Error("MDX_MARKER")</script>\n\n![Logo](logo.png)',
		'guide/index.mdx': '# Guide\n\n## Install\n\n[Back](../topic.html)',
		'guide/draft.mdx': '---\ndraft: true\n---\n# Hidden',
		'logo.png': 'image'
	});
	const plain = await compileDocs(options);
	assert.equal(plain.manifest.pages.length, 1);
	assert.match(plain.errors.join(), /link target not found: topic.mdx/);
	assert.equal(plain.assets.size, 0);
	await assert.rejects(compileDocs({ ...options, config: { staticMdx: 'yes' } }), /staticMdx/);
	options.config = { staticMdx: true };
	const { html, manifest, errors, warnings, assets } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	assert.equal(manifest.pages.length, 3);
	assert.match(html.get('/'), /href="\/manual\/content\/topic"/);
	assert.match(html.get('/content/topic'), /href="\/manual\/content\/guide#install"/);
	assert.doesNotMatch(html.get('/content/topic'), /MDX_MARKER|<script/);
	assert.match(html.get('/content/guide'), /href="\/manual\/content\/topic"/);
	assert.deepEqual([...assets.keys()], ['logo.png']);
	await fs.writeFile(path.join(options.rootDir, 'docs/topic.md'), '# Duplicate');
	await assert.rejects(compileDocs(options), /Duplicate slug "topic"/);
});

test('companion sites match whole path prefixes and defer to more specific and local destinations', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Links',
			'[Start](/lib) [Nested](/lib/docs/a%20file/?lang=de#one) [Exact](lib/docs/old#two)',
			'[Local](lib/page) [File](/lib/image.png) [Other](library) ![Image](lib/missing.png)',
			'[Hidden](/lib/.private) [Escape](/lib/%2e%2e/private) [Draft](lib/private.html) [Raw](lib/private.mdx) [Folder](lib/hidden/)'
		].join('\n'),
		'lib/page.mdx': '# Page',
		'lib/hidden/index.md': '---\ndraft: true\n---\n# Hidden folder',
		'lib/private.mdx': '---\ndraft: true\n---\n# Draft',
		'lib/image.png': 'image'
	});
	options.config = {
		staticMdx: true,
		externalLinks: {
			'lib/*': 'https://example.org/lib/',
			'lib/docs/*': 'https://docs.example.org/',
			'lib/docs/old#two': 'https://example.org/new'
		}
	};
	const { html, errors } = await compileDocs(options);
	const page = html.get('/');
	assert.match(page, /href="https:\/\/example.org\/lib\/"/);
	assert.match(page, /href="https:\/\/docs.example.org\/a%20file\/\?lang=de#one"/);
	assert.match(page, /href="https:\/\/example.org\/new"/);
	assert.match(page, /href="\/manual\/content\/lib\/page"/);
	assert.match(page, /href="\/manual\/content\/lib\/image.png"/);
	assert.equal(errors.length, 7);
	for (const name of [
		'hidden/',
		'library',
		'missing.png',
		'.private',
		'%2e%2e/private',
		'private.html',
		'private.mdx'
	])
		assert.ok(
			errors.some((issue) => issue.endsWith(name)),
			name
		);
	for (const externalLinks of [
		{ 'lib/*': 'https://example.org/lib' },
		{ 'lib/*': 'https://example.org/?q=/' },
		{ '*/bad': 'https://example.org/' },
		{ 'lib/*': 'http://example.org/' }
	])
		await assert.rejects(compileDocs({ ...options, config: { externalLinks } }), /externalLinks/);
});

test('VitePress tabs scope duplicate checks while headings, notice IDs and anchors stay linkable', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Guide',
			'',
			'Above the anchor.',
			'{#legacy}',
			'',
			':::warning Check this {#warning}',
			'Details',
			':::',
			':::details More {#more}',
			'Extra',
			':::',
			'::: tabs key:provider',
			'=== First',
			'## Setup',
			'One',
			'=== Second',
			'## Setup',
			'Two',
			':::',
			'',
			'[Old](#legacy) [Notice](#warning) [Details](#more) [Second](#setup-1)'
		].join('\n')
	});
	const { html, warnings, errors } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const page = html.get('/');
	assert.match(page, /data-ms-tabs="provider"/);
	assert.match(page, /data-ms-notice="warning" id="warning"><strong>Check this/);
	assert.match(page, /<details id="more"><summary>More/);
	assert.match(page, /<h2 id="setup-1">Setup/);
	await fs.writeFile(
		path.join(options.rootDir, 'docs/index.md'),
		'# Guide\n\n::: tabs\n== One\n## Setup\n## Setup\n:::'
	);
	assert.match((await compileDocs(options)).warnings.join(), /duplicate level 2 heading: Setup/);
});

test('Markdown plugins can transform prose while keeping closed and unfinished fenced examples intact', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# BEFORE\n\n~~~~md\nBEFORE\n~~~\nBEFORE\n~~~~\n\nBEFORE\n\n```md\nBEFORE\n```\n\nBEFORE\n\n```\nBEFORE',
		'../plugins/example.mjs':
			'export default { transformMarkdown(md, {mapUnfenced}) { return mapUnfenced(md, text => text.replaceAll("BEFORE","AFTER")) } };'
	});
	options.config = { plugins: ['./plugins/example.mjs'] };
	const { html, errors } = await compileDocs(options);
	assert.deepEqual(errors, []);
	const text = innerText(parseDocument(html.get('/')));
	assert.deepEqual(text.match(/BEFORE|AFTER/g), [
		'AFTER',
		'BEFORE',
		'BEFORE',
		'AFTER',
		'BEFORE',
		'AFTER',
		'BEFORE'
	]);
});

test('frontmatter-only Rspress homes resolve language-local actions and index feature text', async (t) => {
	const home = [
		'---',
		'pageType: home',
		'hero:',
		'  text: Bear necessities for React state',
		'  tagline: "A tiny, predictable store."',
		'  actions:',
		'    - { text: Start, link: "/learn/intro#install" }',
		'    - { text: Demo, link: "https://example.org/demo?x=1&y=2" }',
		'features:',
		'  - title: React and vanilla',
		'    details: Share stores across environments.',
		'---',
		''
	].join('\n');
	const options = await fixture(t, {
		'en/index.md': home,
		'en/learn/intro.md': '# Introduction\n\n## Install',
		'en/authored.md': home + '# Authored content'
	});
	const { manifest, html, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const page = manifest.pages.find((entry) => entry.route === '/content/en');
	assert.equal(page.title, 'Bear necessities for React state');
	assert.match(html.get(page.route), /href="\/manual\/content\/en\/learn\/intro#install"/);
	assert.match(html.get(page.route), /href="https:\/\/example.org\/demo\?x=1&amp;y=2"/);
	assert.equal(
		createSearch(manifest.searchIndex)('Share stores')[0].route,
		'/content/en#react-and-vanilla'
	);
	assert.doesNotMatch(html.get('/content/en/authored'), /Bear necessities|Share stores/);

	await fs.writeFile(
		path.join(options.rootDir, 'docs/en/index.md'),
		home.replace('/learn/intro', '/missing')
	);
	assert.match((await compileDocs(options)).errors.join('\n'), /link target not found.*missing/);
});

test('paired percent heading IDs support translations, punctuation and duplicates', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home\n\n[Setup](guide.md#_setup_) [Why](guide.md#why)',
		'guide.md': [
			'# **Getting started** %{#_setup_}%',
			'## 为什么 _Pinia_？%{#why}%',
			'## Migration %{#vuex-≤4}%',
			'## Another %{#why}%'
		].join('\n')
	});
	const { manifest, html, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const page = manifest.pages.find((entry) => entry.route === '/content/guide');
	assert.equal(page.title, 'Getting started');
	assert.deepEqual(
		page.headings.map(({ id }) => id),
		['_setup_', 'why', 'vuex-≤4', 'why-1']
	);
	assert.equal(page.headings[1].title, '为什么 Pinia？');
	assert.match(html.get(page.route), /id="why">[^<]+<em>Pinia<\/em>/);
	assert.doesNotMatch(JSON.stringify(manifest.searchIndex), /%\{#/);
	assert.equal(
		createSearch(manifest.searchIndex)('Migration')[0].route,
		'/content/guide#vuex-%E2%89%A44'
	);
});
