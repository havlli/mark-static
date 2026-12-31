import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { compile } from 'svelte/compiler';
import { droppedFiles, included, selectedFiles } from '../src/website/try-input.js';
import {
	initialScope,
	inspectFiles,
	readFiles,
	siteZip,
	snapshotFiles
} from '../src/website/try-files.js';
import { githubFiles } from '../src/website/try-github.js';
import { remember, changes, destinations } from '../src/website/try-publish.js';
import { buildSite, legacyLinks, pageId } from '../src/website/try-site.js';

const website = (name) =>
	readFileSync(new globalThis.URL('../src/website/' + name, import.meta.url), 'utf8');
const css = website('try-reader.css');
const script = website('try-reader.js');
const input = (path, contents) => ({ path, file: new globalThis.Blob([contents]) });
const archive = (entries) =>
	input(
		'project.zip',
		zipSync(
			Object.fromEntries(Object.entries(entries).map(([path, text]) => [path, strToU8(text)]))
		)
	);

test('file picker and batched folder drops retain paths, prune ignored directories and accept loose files', async () => {
	const file = { name: 'README.md', webkitRelativePath: 'docs/README.md' };
	assert.deepEqual(selectedFiles([file]), [{ path: 'docs/README.md', file }]);
	const leaf = (name) => ({ isFile: true, name, file: (accept) => accept(file) });
	const batches = [
		[leaf('README.md'), { isDirectory: true, name: '.git' }],
		[leaf('notes.markdown'), leaf('ignore.js')],
		[]
	];
	const folder = {
		name: 'docs',
		isDirectory: true,
		createReader: () => ({ readEntries: (accept) => accept(batches.shift()) })
	};
	const transfer = {
		items: [folder, leaf('loose.md')].map((entry) => ({ webkitGetAsEntry: () => entry }))
	};
	const files = await droppedFiles(transfer);
	assert.deepEqual(
		files.map(({ path }) => path),
		['docs/README.md', 'docs/notes.markdown', 'loose.md']
	);
	assert.deepEqual(await droppedFiles({ items: [{}], files: [file] }), selectedFiles([file]));
});

test('rejects unsafe paths, drafts, dependencies, invalid UTF-8, and malformed or executable frontmatter', async () => {
	for (const path of [
		'.hidden.md',
		'/tmp/secret.md',
		'docs/../secret.md',
		'docs//secret.md',
		'docs/.git/info.md',
		'node_modules/a/README.md',
		'__MACOSX/doc.md',
		'_drafts/a.md',
		'notes/page.draft.md',
		'draft.md',
		'C:\\docs\\page.md',
		'/page.md',
		'a/'.repeat(32) + 'b.md',
		'a'.repeat(256) + '.md',
		'docs/a.mdx'
	])
		assert.equal(included(path), false, path);
	const collection = await readFiles([
		input('docs/README.MD', '\uFEFF---\r\ntitle: Public\r\n---\r\n# Summary'),
		input('docs/flags.markdown', '---\ndraft: true\n---\nprivate'),
		input('docs/hidden.md', '---\nhidden: true\n---\nprivate'),
		input('docs/unpublished.md', '---\npublished: false\n---\nprivate'),
		input('docs/unfinished.md', '---\ndraft: true\n# private'),
		input('docs/bad.md', '---\ndraft: [\n---\nprivate'),
		input('docs/a.md', '---javascript\nthrow new Error()\n---\nprivate'),
		input('docs/b.md', new Uint8Array([0xff])),
		input('docs/.hidden/a.md', 'private'),
		input('docs/dependencies.js', 'private')
	]);
	assert.equal(collection.label, 'docs/');
	assert.deepEqual(collection.docs, [{ path: 'README.MD', title: 'Public', text: '# Summary' }]);
	assert.equal(collection.skipped, 7);
	await assert.rejects(readFiles([input('empty.md', '  ')]), /No readable/);
	for (const file of [
		input('drafts/article.md', 'Draft'),
		archive({ '_drafts/note.markdown': 'Draft' }),
		input('invalid.md', '---json\nprivate: false\n---\nInvalid JSON'),
		input('duplicate.md', '---json\n{"private":true,"private":false}\n---\nAmbiguous')
	])
		await assert.rejects(readFiles([file]), /No readable/);
});

test('literal include variants do not expose entire .markdown excerpts as pages', async () => {
	const examples = [
		'{{< include "HUGO.markdown" >}}',
		':::{literalinclude} myst.markdown',
		'{{#rustdoc_include rust.markdown:2:4}}',
		'{{#playground play.markdown}}',
		';--8<-- "pymdown.markdown"',
		'--8<--\n; other.markdown\n--8<--'
	];
	const collection = await readFiles([
		input('index.md', examples.join('\n\n')),
		...['hugo', 'myst', 'rust', 'play', 'pymdown', 'other'].map((file) =>
			input(file + '.markdown', 'DO_NOT_PUBLISH')
		)
	]);
	assert.equal(collection.skipped, 6);
	assert.deepEqual([...collection.sources.keys()], ['index.md']);
	assert.doesNotMatch((await buildSite(collection, '', css, script)).html, /DO_NOT_PUBLISH/);
});

test('limits extraction, count, duplicate paths and size before reading files', async () => {
	await assert.rejects(readFiles([{ path: 'README.md', file: { size: 524289 } }]), /512 KB/);
	await assert.rejects(readFiles([{ path: 'big.zip', file: { size: 34_000_000 } }]), /32 MB/);
	await assert.rejects(readFiles([archive({ 'huge.md': 'a'.repeat(524289) })]), /512 KB/);
	await assert.rejects(readFiles([archive({ 'a.md': 'one', 'A.md': 'two' })]), /same path/);
	await assert.rejects(readFiles([input('bad.zip', 'invalid')]), /Could not read/);
	await assert.rejects(readFiles([archive({}), input('index.md', '# Doc')]), /separately/);
	await assert.rejects(
		readFiles(Array.from({ length: 201 }, (_, i) => input(i + '.md', 'x'))),
		/200 Markdown/
	);
	assert.throws(() => selectedFiles({ length: 30001 }), /30,000/);
});

test('ZIP gives priority to index, resolves folder and heading links, and exports only the selected scope', async () => {
	const collection = await readFiles([
		archive({
			'project/README.md': '# Root only',
			'project/docs/index.md':
				'# Guide\n\n[Install](./start/first%20page.md#easy-setup)\n\n[Parent](../README.md)\n\n[Other](../other/)',
			'project/docs/start/first page.md':
				'## Easy setup\n\n[Home](../)\n\n[Again](#easy-setup-1)\n\n## Easy setup',
			'project/other/README.markdown': 'Other section',
			'project/docs/draft.md': '---\ndraft: true\n---\nDRAFT TEXT',
			'project/docs/.hidden/info.md': 'HIDDEN TEXT',
			'project/../secret.md': 'SECRET TEXT',
			'project/docs/notes.txt': 'IRRELEVANT TEXT'
		})
	]);
	assert.equal(collection.label, 'project.zip');
	assert.deepEqual(collection.folders, ['docs/', 'docs/start/', 'other/']);
	assert.equal(
		initialScope(
			await inspectFiles([input('a/docs/index.md', '# Docs'), input('a/other.md', '# Other')])
		).folder,
		'docs/'
	);
	assert.equal(
		initialScope(await inspectFiles([input('a/src/Docs/index.md', '# Docs')])).folder,
		'src/Docs/'
	);
	const full = await buildSite(collection, '', css, script);
	assert.equal(full.pages, 4);
	assert.equal(full.unavailable, 0);
	assert.match(full.html, /<title>Root only<\/title>/);
	const result = await buildSite(collection, 'docs/', css, script);
	assert.equal(result.pages, 2);
	assert.equal(result.unavailable, 2);
	assert.match(result.html, /<title>Guide<\/title>/);
	assert.match(result.html, /href="#page-start~2Ffirst~20page.md-easy-setup">Install/);
	assert.match(result.html, /id="page-start~2Ffirst~20page.md-easy-setup-1"/);
	assert.match(result.html, /href="#page-index.md">Home/);
	assert.doesNotMatch(
		result.html,
		/Root only|Other section|DRAFT TEXT|HIDDEN TEXT|SECRET TEXT|IRRELEVANT TEXT/
	);
	const output = unzipSync(siteZip(result.html));
	assert.deepEqual(Object.keys(output), ['index.html']);
	assert.equal(strFromU8(output['index.html']), result.html);
	assert.match(result.html, /<input type="search"/);
	assert.match(result.html, /<nav aria-label="Pages"/);
});

test('page exclusions apply to both downloads and survive changes of folder without changing the source', async () => {
	const collection = await readFiles([
		input('manual/README.md', '# Repository'),
		input('manual/docs/index.md', '# Public\n\n[Details](team/private.md)'),
		input('manual/docs/team/private.md', '---\ntitle: Internal\n---\nPayroll ![Chart](chart.svg)'),
		input('manual/docs/team/chart.svg', '<svg><text>Confidential</text></svg>')
	]);
	const excluded = ['docs/team/private.md'];
	for (const folder of ['docs/', '', 'docs/']) {
		const result = await buildSite(collection, folder, css, script, excluded);
		assert.equal(result.pages, folder ? 1 : 2);
		assert.equal(result.images, 0);
		assert.deepEqual(result.issues, [
			{
				source: folder ? 'index.md' : 'docs/index.md',
				kind: 'Link unavailable',
				target: 'team/private.md'
			}
		]);
		const downloaded = strFromU8(unzipSync(siteZip(result.html))['index.html']);
		assert.equal(downloaded, result.html);
		assert.match(downloaded, /<span class="missing" title="Link unavailable">Details/);
		assert.doesNotMatch(
			downloaded,
			/Internal|Payroll|private\.md|chart\.svg|<template|Confidential/
		);
	}
	await assert.rejects(buildSite(collection, 'docs/team/', css, script, excluded), /at least one/);
	const restored = await buildSite(collection, 'docs/', css, script);
	assert.equal(restored.pages, 2);
	assert.equal(restored.images, 1);
	assert.equal(restored.unavailable, 0);
	assert.match(restored.html, /Payroll/);
});

test('checks forward and same-page fragments, preserving explicit IDs, duplicate slugs and Unicode', async () => {
	const collection = await readFiles([
		input(
			'index.md',
			[
				'# Start',
				'',
				'[Missing](guide.md#gone) [Here](#wrong) [Extra](#start#extra)',
				'[First](guide.md#setup) [Second](guide.md#setup-1) [Third](guide.md#setup-2)',
				'[Unicode](guide.md#caf%C3%A9) [HTML](guide.md#old-name)',
				'',
				'<a data-fragment="1000" href="#start">Raw</a>'
			].join('\n')
		),
		input(
			'guide.md',
			[
				'## Setup',
				'## **Custom** {#setup}',
				'## Setup',
				'## Café',
				'',
				'<h2 id="old-name" onclick="bad()">Old title</h2>'
			].join('\n')
		)
	]);
	const { html, unavailable, issues } = await buildSite(collection, '', css, script);
	assert.equal(unavailable, 3);
	assert.deepEqual(issues, [
		{ source: 'index.md', kind: 'Heading missing', target: 'guide.md#gone' },
		{ source: 'index.md', kind: 'Heading missing', target: '#wrong' },
		{ source: 'index.md', kind: 'Heading missing', target: '#start#extra' }
	]);
	assert.match(html, /class="missing"[^>]+href="#page-guide.md">Missing/);
	assert.match(html, /class="missing"[^>]+href="#page-index.md">Here/);
	assert.match(html, /href="#page-index.md-start">Raw/);
	assert.match(html, /href="#page-guide.md-caf%C3%A9">Unicode/);
	assert.match(html, /href="#page-guide.md-old-name">HTML/);
	assert.match(html, /id="page-guide.md-setup" tabindex="-1"><strong>Custom<\/strong><\/h2>/);
	for (const slug of ['setup', 'setup-1', 'setup-2']) {
		assert.ok(html.includes('href="#page-guide.md-' + slug + '"'));
		assert.equal(html.split('id="page-guide.md-' + slug + '"').length, 2);
	}
	assert.doesNotMatch(html, /data-fragment|#gone|#wrong|\{#setup\}|bad\(\)/);
});

test('preserves explicit HTML bookmarks and scoped repository links without copying untrusted attributes', async () => {
	const docs = [
		input(
			'docs/index.md',
			'# Home\n\n[API](/docs/api.md#@scope/pkg) [Old](api.html#before) ![Logo](/docs/logo.svg)'
		),
		input(
			'docs/api.md',
			'<a name="before" onclick="evil()"></a>\n\n<a id="@scope/pkg"></a>\n\n# API\n\n<a id="@scope/pkg"></a>'
		),
		input('docs/logo.svg', '<svg><path d="M1 1L2 2Z"/></svg>')
	];
	for (const [files, folder] of [
		[docs, ''],
		[
			[
				input('repo/intro.md', 'Outside'),
				...docs.map(({ path, file }) => ({ path: 'repo/' + path, file }))
			],
			'docs/'
		]
	]) {
		const collection = await readFiles(files, folder);
		const { html, unavailable, images } = await buildSite(collection, folder, css, script);
		assert.equal(unavailable, 0);
		assert.equal(images, 1);
		assert.match(html, /href="#page-api\.md-%40scope%2Fpkg"/);
		assert.match(html, /href="#page-api\.md-before"/);
		assert.equal(html.split('id="page-api.md-@scope/pkg"').length, 2);
		assert.doesNotMatch(html, /evil| onclick=|Outside/);
	}
	const collection = await readFiles([...docs, input('docs/docs/api.md', '# Duplicate')]);
	const result = await buildSite(collection, '', css, script, ['docs/api.md']);
	assert.equal(result.unavailable, 1);
	assert.equal(result.issues[0].target, '/docs/api.md#@scope/pkg');
});

test('keeps a bounded local issue list without URL credentials, inline data or query strings', async () => {
	const text = [
		'![Private](https://user:password@example.org/private?token=secret)',
		'![Inline](data:image/png;base64,private)',
		'[Page](missing.md?token=secret)',
		'<img src="h&#9;ttps://user:password@example.org/private">',
		...Array(20).fill('![Missing](local.png)')
	].join('\n\n');
	const { issues, unavailable } = await buildSite(
		await readFiles([input('a.md', text)]),
		'',
		css,
		script
	);
	assert.equal(unavailable, 24);
	assert.equal(issues.length, 20);
	assert.deepEqual(
		issues.slice(0, 5).map(({ target }) => target),
		['', '', 'missing.md', '', 'local.png']
	);
	assert.doesNotMatch(JSON.stringify(issues), /secret|password|private|example\.org|data:/);
});

test('standalone reader searches body text, opens the result, and waits for external link consent', () => {
	function element(properties = {}) {
		return {
			addEventListener(type, handler) {
				this[type] = handler;
			},
			...properties
		};
	}
	const opened = [];
	const window = element({ location: { hash: '' }, open: (url) => opened.push(url) });
	const articles = ['Alpine guide', 'Waterproof jacket'].map((textContent, i) => ({
		id: pageId(i ? 'gear.md' : 'home.md'),
		dataset: { legacy: 'page-' + (i + 1) },
		textContent,
		querySelectorAll: () => [],
		getAttribute: () => textContent,
		contains: () => false,
		focus() {}
	}));
	const links = articles.map(({ id }, i) => ({
		textContent: ['Home', 'Gear'][i],
		removeAttribute() {},
		setAttribute() {},
		click() {
			window.location.hash = '#' + id;
			window.hashchange();
		}
	}));
	const input = element({ value: '' });
	const nav = { querySelectorAll: () => links, querySelector: () => ({}), scrollTo() {} };
	const buttons = { button: {}, '.outside': {}, p: {} };
	const dialog = { querySelector: (key) => buttons[key], showModal() {}, close() {} };
	const elements = {
		nav,
		input,
		dialog,
		'.skip': element(),
		'#content': { querySelectorAll: () => articles }
	};
	const document = element({ querySelector: (key) => elements[key], getElementById: () => null });
	runInNewContext(script, { document, window });
	assert.equal(articles[1].hidden, true);
	input.value = 'JACKET gear';
	input.input();
	assert.deepEqual(
		links.map((link) => link.hidden),
		[true, false]
	);
	input.keydown({ key: 'Enter' });
	assert.equal(window.location.hash, '#page-gear.md');
	assert.equal(input.value, '');
	assert.deepEqual(
		articles.map((article) => article.hidden),
		[true, false]
	);
	window.location.hash = '#page-1';
	window.hashchange();
	assert.equal(document.title, 'Alpine guide');
	window.location.hash = '#page-2-jackets';
	window.hashchange();
	assert.equal(document.title, 'Waterproof jacket');
	const url = 'https://example.org/';
	document.click({
		target: {
			closest: (selector) => (selector === 'button[data-url]' ? { dataset: { url } } : null)
		}
	});
	assert.deepEqual(opened, []);
	buttons['.outside'].onclick();
	assert.deepEqual(opened, [url]);
});

test('rebuilds untrusted HTML, blocks active URLs and keeps web links inert until confirmed', async () => {
	const collection = await readFiles([
		input(
			'quote" onclick="bad.md',
			[
				'---',
				"title: '</title><script>bad()</script>'",
				'---',
				'# Hello',
				'',
				'<script src="https://attacker.invalid/evil"></script>',
				'<style>body{background:url(https://attacker.invalid/t)}</style>',
				'<iframe src="https://attacker.invalid"></iframe>',
				'<svg onload="bad()"><image href="https://attacker.invalid"/></svg>',
				'<img src="//attacker.invalid/evil" onerror="bad()">',
				'',
				'[Unsafe](javascript:bad()) [Remote](https://example.org/guide)',
				'![Track](https://attacker.invalid/x) ![Data](data:image/svg+xml,bad)',
				'',
				'<a href="java&#115;cript:evil" onclick="bad()">click</a>',
				'',
				'\x60<img src=x onerror=alert()>\x60'
			].join('\n')
		)
	]);
	const { html, images } = await buildSite(collection, '', css, script);
	assert.equal(images, 0);
	assert.equal((html.match(/<script\b/g) ?? []).length, 1);
	assert.doesNotMatch(
		html,
		/attacker\.invalid|javascript:|<iframe|<svg|<img |href="https?:|onclick="bad/
	);
	assert.match(html, /&lt;img src=x onerror=alert\(\)&gt;/);
	assert.match(html, /data-url="https:\/\/example\.org\/guide"/);
	assert.match(html, /default-src 'none'/);
	assert.match(html, /<dialog aria-labelledby=/);
});

test('includes referenced local images once, strips active SVG and omits unused and out-of-scope images', async () => {
	const collection = await readFiles([
		input(
			'book/docs/index.md',
			'# Guide\n\n![A](./a.svg) ![A](a.svg) ![Photo](pic.png) ![Other](../outside.svg) ![Bad](invalid.png)'
		),
		input(
			'book/docs/a.svg',
			'<svg xmlns="http://www.w3.org/2000/svg" onload="bad()"><script>bad()</script><image href="https://outside"/><path d="M1 1L2 2Z" fill="url(https://outside)"/></svg>'
		),
		input('book/docs/pic.png', new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])),
		input('book/docs/unused.png', 'PRIVATE'),
		input('book/docs/invalid.png', 'PRIVATE'),
		input('book/outside.svg', '<svg>PRIVATE</svg>')
	]);
	const { html, images, unavailable } = await buildSite(collection, 'docs/', css, script);
	assert.equal(unavailable, 2);
	assert.equal(images, 2);
	assert.equal((html.match(/data:image\/svg\+xml/g) ?? []).length, 1);
	const svg = globalThis.atob(html.match(/data:image\/svg\+xml;base64,([^<]+)/)[1]);
	assert.match(svg, /<path d="M1 1L2 2Z"/);
	assert.doesNotMatch(svg, /onload|script|outside|image/);
	assert.match(html, /data:image\/png;base64,iVBORw0KGgo=/);
	assert.doesNotMatch(html, /PRIVATE|UFJJVkFURQ/);
});

test('compiles for prerendering and the client without warnings', () => {
	for (const filename of ['TryFiles.svelte', 'PublishReader.svelte'])
		for (const generate of ['server', 'client']) {
			const { warnings } = compile(website(filename), { filename, generate });
			assert.deepEqual(warnings, []);
		}
});

test('stable reader URLs keep original headings after insertion and can recover numbered bookmarks', async () => {
	const start = [
		input('index.md', '# Guide\n\n[Install](install.html#quick-start)'),
		input('install.md', '# Install\n\n## Quick start')
	];
	const prior = await legacyLinks(
		input(
			'old.html',
			'<nav aria-label="Pages"><a href="#page-2">Install<small>install.md</small></a><a href="#page-3">Missing<small>deleted.md</small></a></nav><script>NEVER_COPY</script>'
		).file
	);
	for (const files of [
		start,
		[...start, input('api.md', '# API'), input('install.md-copy.md', '# Copy')]
	]) {
		const site = await buildSite(await readFiles(files), '', css, script, [], prior);
		assert.equal(site.unavailable, 0);
		assert.deepEqual(site.legacy, { matched: 1, total: 2 });
		assert.match(site.html, /href="#page-install\.md-quick-start"/);
		assert.match(site.html, /id="page-install\.md" data-legacy="page-2"/);
		assert.doesNotMatch(site.html, /NEVER_COPY|deleted\.md/);
	}
	const values = ['x.md', 'x.md-foo.md', 'a/b.md', 'a~2Fb.md', 'a b.md', 'a%20b.md', 'é/été.md'];
	assert.equal(new Set(values.map(pageId)).size, values.length);
	assert(!pageId(values[1]).startsWith(pageId(values[0]) + '-'));
	await assert.rejects(
		legacyLinks(
			input('old.html', '<nav aria-label="Pages"><a href="#page-bad">Bad</a></nav>').file
		),
		/numbered links/
	);
});

test('preview, archive and saved project use the reviewed pages and referenced assets only', async () => {
	const collection = await readFiles([
		input('index.md', '# Main\n\n![A](image.svg)\n\n{{#include excerpt.markdown:1}}'),
		input('public.markdown', '# Second'),
		input('private.md', '\n---\nprivate: true\n---\n# PRIVATE_BODY'),
		input('unknown.md', '---\nprivate: "false"\n---\n# PRIVATE_BODY'),
		input('unfinished.md', '---json\n{"private":true}\n# PRIVATE_BODY'),
		input('ignored.mdx', '# PRIVATE_BODY'),
		input('ignored.rst', 'PRIVATE_BODY'),
		input('excerpt.markdown', '# One\nPRIVATE_BODY'),
		input('hidden.md', '---\nhidden: true\n---\nPRIVATE_BODY'),
		input('manual.md', '# PRIVATE_BODY'),
		input('old.md', '---\npublished: false\n---\nPRIVATE_BODY'),
		input('image.svg', '<svg><path d="M1 1L2 2Z"/></svg>'),
		input('extra.svg', '<svg><text>PRIVATE_BODY</text></svg>')
	]);
	assert.equal(collection.omitted.length, 8);
	assert.deepEqual(
		collection.omitted.map((x) => x.reason).sort(),
		[
			'private',
			'invalid private',
			'Unfinished visibility settings',
			'Unsupported format',
			'Unsupported format',
			'hidden',
			'unpublished',
			'Included excerpt · review with the CLI'
		].sort()
	);
	const site = await buildSite(collection, '', css, script, ['manual.md']);
	assert.deepEqual(site.included, ['index.md', 'public.markdown']);
	assert.doesNotMatch(strFromU8(unzipSync(siteZip(site.html))['index.html']), /PRIVATE_BODY/);
	const snapshot = await snapshotFiles(collection, { ...site, folder: '' });
	assert.deepEqual(
		snapshot.map((x) => x.path),
		['project/index.md', 'project/public.markdown', 'project/image.svg']
	);
	const restored = await buildSite(await readFiles(snapshot), '', css, script);
	assert.deepEqual(restored.included, site.included);
	assert.equal(restored.images, 1);
	assert.doesNotMatch(restored.html, /PRIVATE_BODY/);
});

test('chooses a manual from names before opening large sibling collections', async () => {
	const bad = {
		size: 99999999,
		arrayBuffer() {
			assert.fail('read unselected body');
		}
	};
	const inventory = await inspectFiles([
		input('root/src/SUMMARY.md', '# Guide'),
		input('root/src/README.md', '# Book'),
		...Array.from({ length: 3001 }, (_, i) => ({ path: 'root/other/' + i + '.md', file: bad }))
	]);
	assert.deepEqual(initialScope(inventory), { folder: 'src/' });
	assert.equal((await readFiles(inventory, 'src/')).docs.length, 2);
	const projects = await inspectFiles([
		archive({
			'repo/docs/framework/vue/index.md': '# Vue',
			'repo/docs/framework/react/index.md': '# React',
			'repo/docs/index.md': '# Home'
		})
	]);
	assert.deepEqual(
		initialScope(projects).choices.map((x) => x.path),
		['docs', 'docs/framework/react', 'docs/framework/vue']
	);
	const direct = await inspectFiles([
		input('docs/intro.md', 'Hi'),
		input('docs/guide/start.md', 'Start'),
		input('docs/more.md', 'More')
	]);
	assert.deepEqual(initialScope(direct), { folder: '' });
	const limited = await inspectFiles([
		input('repo/README.md', '# README'),
		input('repo/internal/notes.md', 'Notes')
	]);
	assert.deepEqual(initialScope(limited).excluded, ['internal/notes.md']);
	const mixed = await inspectFiles([
		input('repo/index.md', '# Repository'),
		input('repo/docs/intro.md', '# Introduction'),
		input('repo/internal/notes.md', 'Notes')
	]);
	assert.deepEqual(initialScope(mixed), { folder: 'docs/' });
});

test('GitHub preview reads one requested file at a pinned commit, only after validation', async () => {
	const sha = 'a'.repeat(40);
	const calls = [];
	const source = '# First';
	const request = async (url, options) => {
		calls.push(url);
		assert.equal(options.credentials, 'omit');
		assert.equal(options.redirect, 'error');
		if (url.endsWith('/commits/main')) return new globalThis.Response(sha);
		if (url.endsWith('/git/trees/' + sha))
			return globalThis.Response.json({
				tree: ['README.md', 'another.md'].map((path) => ({
					path,
					type: 'blob',
					mode: '100644',
					size: source.length
				}))
			});
		assert.equal(url, 'https://raw.githubusercontent.com/user/repo/' + sha + '/README.md');
		return new globalThis.Response(source);
	};
	for (const url of [
		'https://other.example/a/b',
		'https://github.com/x/y/blob/main/.env',
		'https://github.com/x/y/blob/main/drafts/guide.md',
		'https://github.com/x/y/tree/main/docs/_drafts',
		'https://github.com/user/repo?token=secret'
	])
		await assert.rejects(githubFiles(url, request));
	assert.equal(calls.length, 0);
	const remote = await githubFiles('https://github.com/user/repo/blob/main/README.md', request);
	assert.equal(calls.length, 2);
	assert.deepEqual((await readFiles(remote.files)).docs, [{ text: source, path: 'README.md' }]);
	assert.equal(calls.length, 3);
});

test('saving or rebuilding reuses the exact image reviewed even for a remote source', async () => {
	let reads = 0;
	const svg = new globalThis.Blob(['<svg><path d="M1 1L2 2Z"/></svg>']);
	const collection = await readFiles([
		input('index.md', '# Home\n\n![Example](logo.svg)'),
		{
			path: 'logo.svg',
			file: {
				size: svg.size,
				arrayBuffer() {
					reads++;
					return svg.arrayBuffer();
				}
			}
		}
	]);
	const result = await buildSite(collection, '', css, script);
	await buildSite(collection, '', css, script);
	const files = await snapshotFiles(collection, { ...result, folder: '' });
	assert.equal(reads, 1);
	assert.equal(await files[1].file.text(), await svg.text());
});

test('publisher keeps only verified destinations and shows selection changes', (t) => {
	let stored = null;
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
	Object.defineProperty(globalThis, 'localStorage', {
		configurable: true,
		value: { getItem: () => stored, setItem: (key, value) => (stored = value) }
	});
	t.after(() => {
		if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
		else delete globalThis.localStorage;
	});
	const site = '76543210-0001-4abc-9999-000000000001';
	const pages = ['home.md', 'intro.md'];
	const url = 'https://published.netlify.app/';
	remember(site, { pages, url, token: 'NEVER_STORE' });
	assert.deepEqual(destinations(), [{ site, pages, url }]);
	assert.doesNotMatch(stored, /NEVER_STORE/);
	assert.deepEqual(changes(pages, ['home.md', 'api.md']), {
		added: ['api.md'],
		removed: ['intro.md']
	});
	remember(site);
	assert.deepEqual(destinations(), []);
	stored = JSON.stringify([{ site, pages, url: 'https://unrelated.example' }]);
	assert.deepEqual(destinations(), []);
});
