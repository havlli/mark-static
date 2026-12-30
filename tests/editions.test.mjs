import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { compileDocs, createDocsCompiler } from '../scripts/compile-docs.mjs';
import { createReader } from '../src/lib/editions.js';

async function fixture(t, files, config) {
	const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mark-static-editions-'));
	t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
	for (const [name, contents] of Object.entries(files)) {
		const file = path.join(rootDir, name);
		await fs.mkdir(path.dirname(file), { recursive: true });
		await fs.writeFile(file, contents);
	}
	return { rootDir, contentDir: 'docs', basePath: '/guide', includeDrafts: false, config };
}

test('shared asset paths use the configured edition prefix casing', async (t) => {
	const options = await fixture(
		t,
		{
			'docs/index.md': '# Home',
			'docs/v1/Guides/Install.md': '# Install\n\n![Diagram](Logo.png)',
			'docs/v1/Guides/Logo.png': 'image'
		},
		{ versions: ['current', { id: 'V1', dir: 'v1' }] }
	);
	const { html, assets, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	assert.deepEqual([...assets.keys()], ['V1/guides/Logo.png']);
	assert.match(
		html.get('/content/V1/guides/install'),
		/src="\/guide\/content\/V1\/guides\/Logo.png"/
	);
});

test('versions and locales scope search, navigation, relative links and assets', async (t) => {
	const options = await fixture(
		t,
		{
			'docs/index.md': '# Home',
			'docs/install.md': '# Install',
			'docs/new.md': '# New feature',
			'docs/cs/index.md': '# Domů',
			'docs/cs/instalace.md':
				'---\ntranslationKey: install\n---\n# Instalace\n\n[Domů](./)\n\n![Obrázek](logo.png)',
			'docs/cs/logo.png': 'cs',
			'docs/v1/index.md': '# Old',
			'docs/v1/install.md': '# Old install',
			'docs/v1/cs/index.md': '# Starší verze\n\n[English](../install.md)\n\n![Obrázek](logo.png)',
			'docs/v1/cs/logo.png': 'old',
			'docs/v1/cs/draft.md': '---\ndraft: true\n---\n# SECRET',
			'docs/ar/تثبيت.md': '---\ntranslationKey: install\n---\n# تثبيت'
		},
		{
			versions: ['latest', { id: 'v1', label: '1.x' }],
			locales: ['en', { id: 'cs', label: 'Česky', messages: { search: 'Najít' } }, 'ar']
		}
	);
	const { manifest, errors, html, assets } = await compileDocs(options);
	assert.deepEqual(errors, []);
	assert.deepEqual([...assets.keys()], ['cs/logo.png', 'v1/cs/logo.png']);
	assert.match(html.get('/content/cs/instalace'), /href="\/guide\/content\/cs"/);
	assert.match(html.get('/content/v1/cs'), /href="\/guide\/content\/v1\/install"/);
	assert.match(html.get('/content/v1/cs'), /src="\/guide\/content\/v1\/cs\/logo.png"/);
	assert.doesNotMatch(JSON.stringify(manifest), /SECRET|draft\.md/);
	assert.equal(manifest.pages.length, 9);
	assert.deepEqual(
		manifest.editions.map((item) => item.prefix),
		['', 'cs', 'ar', 'v1', 'v1/cs']
	);
	const reader = createReader(manifest, 'Manual');
	assert.equal(reader().messages.documentation, 'Manual');
	const view = (route) => reader(manifest.pages.find((item) => item.route === route));
	const cs = view('/content/cs/instalace');
	assert.equal(cs.messages.search, 'Najít');
	assert.equal(cs.messages.documentation, 'Dokumentace');
	assert.equal(cs.messages.onThisPage, 'Na této stránce');
	assert.equal(cs.messages.previousArticle, 'Předchozí');
	assert.equal(cs.previous.route, '/content/cs');
	assert.equal(cs.next, undefined);
	assert.equal(view('/content/cs').previous, undefined);
	assert.equal(
		view('/content/cs').next,
		manifest.pages.find((p) => p.route === '/content/cs/instalace')
	);
	assert.equal(view('/content/new').next, undefined);
	assert.equal(view('/content/v1').previous, undefined);
	assert.equal(view('/content/v1').next.route, '/content/v1/install');
	assert.equal(view('/content/ar/تثبيت').next, undefined);
	assert.equal(view('/content/ar/تثبيت').previous, undefined);
	assert.deepEqual(
		cs.navigation.map((item) => item.title),
		['Domů', 'Instalace']
	);
	assert.deepEqual(
		cs.searchIndex.map((item) => item.title),
		['Domů', 'Instalace']
	);
	assert.equal(cs.versions[1].route, '/content/v1/cs');
	assert.equal(cs.versions[1].matched, false);
	assert.equal(cs.languages[0].route, '/content/install');
	assert.equal(cs.languages[2].route, '/content/ar/تثبيت');
	assert.equal(view('/content/ar/تثبيت').edition.direction, 'rtl');
	assert.equal(view('/content/ar/تثبيت').versions[1].route, '/content/v1/install');
	assert.equal(view('/content/v1/install').languages.length, 2);
	assert.equal(view('/content/new').languages[1].matched, false);
	assert.equal(reader().firstPageRoute, '/');
	assert.equal(reader().searchIndex.length, 3);
});

test('article neighbors follow sidebar order through groups and skip generated overviews', async (t) => {
	const options = await fixture(t, {
		'docs/index.md': '<a id="old"></a>',
		'docs/1.Start/1.First.md': '# First',
		'docs/1.Start/2.Draft.md': '---\ndraft: true\n---\n# Hidden',
		'docs/1.Start/3.Second.md': '# Second',
		'docs/2.Guide/index.md': '# Guide',
		'docs/2.Guide/Install.md': '# Install'
	});
	const { manifest } = await compileDocs(options);
	const reader = createReader(manifest);
	assert.equal(manifest.editions[0].overview.route, '/');
	assert.deepEqual(
		manifest.pages.map((page) => {
			const { previous, next } = reader(page);
			return [page.route, previous?.title, next?.title];
		}),
		[
			['/', undefined, undefined],
			['/content/start/first', undefined, 'Second'],
			['/content/start/second', 'First', 'Guide'],
			['/content/guide', 'Second', 'Install'],
			['/content/guide/install', 'Guide', undefined]
		]
	);
});

test('sidebar positions order published siblings, search and article links in each edition', async (t) => {
	const options = await fixture(
		t,
		{
			'docs/alpha.md': '# Getting started',
			'docs/03.api.md': '---\nsidebar_position: 20\n---\n# API',
			'docs/start.md': '---\nsidebar_position: 0\n---\n# Welcome',
			'docs/guide/index.md': '---\nsidebar_position: "10.5"\n---\n# Guide',
			'docs/guide/a.md': '---\nsidebar_position: 2\n---\n# Second',
			'docs/guide/b.md': '---\nsidebar_position: 1.5\n---\n# First',
			'docs/ref.md': '---\norder: 10\nsidebar_position: -5\n---\n# Reference',
			'docs/hidden.md': '---\ndraft: true\nsidebar_position: -1\n---\n# Private',
			'docs/de/start.md': '---\nsidebar_position: 50\n---\n# Anfang',
			'docs/de/alpha.md': '---\nsidebar_position: -2\n---\n# Erste'
		},
		{ locales: ['en', 'de'] }
	);
	const compile = createDocsCompiler(options);
	const { manifest, errors, warnings } = await compile();
	assert.deepEqual([...errors, ...warnings], []);
	assert.equal(manifest.firstPageRoute, '/content/start');
	assert.equal(manifest.editions[1].firstPageRoute, '/content/de/alpha');
	assert.deepEqual(
		manifest.navigation.map((n) => n.title),
		['Welcome', 'Reference', 'Guide', 'API', 'Getting started']
	);
	assert.equal(manifest.navigation[2].order, 10.5);
	assert.deepEqual(
		manifest.searchIndex.map((entry) => entry.title),
		[
			'Welcome',
			'Reference',
			'Guide',
			'First',
			'Second',
			'API',
			'Getting started',
			'Erste',
			'Anfang'
		]
	);
	const reader = createReader(manifest);
	assert.equal(reader(manifest.pages[4]).next.route, '/content/api');
	assert.equal(reader(manifest.pages[6]).next, undefined);
	const file = path.join(options.rootDir, 'docs/03.api.md');
	await fs.writeFile(file, '---\nsidebar_position: -1\n---\n# API');
	const changed = await compile([file]);
	assert.equal(changed.manifest.firstPageRoute, '/content/api');
	assert.equal(changed.stats.parsed, 1);
	assert.deepEqual(changed.manifest, (await compileDocs(options)).manifest);
});

test('non-numeric sidebar metadata leaves ordinary ordering alone', async (t) => {
	const files = {};
	for (const [i, value] of ['false', 'null', '[]', '""', '"0x10"', '.inf', 'auto'].entries())
		files['docs/page' + i + '.md'] = '---\nsidebar_position: ' + value + '\n---\n# Page ' + i;
	const { manifest } = await compileDocs(await fixture(t, files));
	assert.deepEqual(
		manifest.pages.map((p) => p.order),
		[1, 2, 3, 4, 5, 6, 7]
	);
});

test('a book summary changes navigation, breadcrumbs and search without changing URLs', async (t) => {
	const options = await fixture(
		t,
		{
			'docs/SUMMARY.md': [
				'# Contents',
				'[Preface](./welcome.md)',
				'[Setup](setup.md)',
				'',
				'# Using the CLI',
				'- [Commands](cli/index.md)',
				'  - [**First** run](./A%20task.md)',
				'  - [Options][flags]',
				'',
				'---',
				'',
				'[Final steps](deploy.md)',
				'',
				'[flags]: cli/options.md'
			].join('\n'),
			'docs/A task.md':
				'---\nslug: run\n---\n# Running locally\n\n[Options](cli/options.md) ![UI](ui.png)',
			'docs/ui.png': 'image',
			'docs/cli/index.md': '# Command line',
			'docs/cli/extra.md': '# Extra',
			'docs/cli/options.md': '# Options',
			'docs/deploy.md': '# Deployment',
			'docs/welcome.md': '# Preface',
			'docs/setup.md': '# Getting started'
		},
		{}
	);
	const { manifest, html, assets, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const routes = [
		'welcome',
		'setup',
		'cli',
		'run',
		'cli/options',
		'deploy',
		'cli/extra',
		'summary'
	];
	assert.deepEqual(
		manifest.pages.map((p) => p.slugPath),
		routes
	);
	assert.deepEqual(
		manifest.searchIndex.map((p) => p.route),
		manifest.pages.map((p) => p.route)
	);
	assert.deepEqual(
		manifest.navigation.map((n) => n.title),
		['Preface', 'Setup', 'Using the CLI', 'Final steps', 'Extra', 'Contents']
	);
	const part = manifest.navigation[2];
	assert.equal(part.firstPageRoute, '/content/cli');
	assert.deepEqual(
		part.children[0].children.map((n) => n.title),
		['First run', 'Options']
	);
	const page = manifest.pages[3];
	assert.equal(page.title, 'Running locally');
	assert.equal(page.translationKey, 'run');
	assert.equal(page.contentFile, '/content/A%20task.md');
	assert.deepEqual(
		page.breadcrumb.map((b) => b.route),
		[null, '/content/cli', '/content/run']
	);
	assert.deepEqual(manifest.searchIndex[3].breadcrumb, ['Using the CLI', 'Commands', 'First run']);
	assert.equal(manifest.firstPageRoute, '/content/welcome');
	assert.equal(manifest.editions[0].overview.links[0].route, '/content/welcome');
	assert.ok(manifest.editions[0].overview.links.every((l) => l.route !== '/content/summary'));
	assert.match(html.get('/content/run'), /href="\/guide\/content\/cli\/options"/);
	assert.deepEqual([...assets.keys()], ['ui.png']);
	const read = createReader(manifest);
	for (const [i, article] of manifest.pages.slice(0, -1).entries()) {
		assert.equal(read(article).previous, manifest.pages[i - 1]);
		assert.equal(read(article).next, manifest.pages.slice(0, -1)[i + 1]);
	}
	assert.equal(read(manifest.pages.at(-1)).previous, undefined);
});

test('summaries stay inside their edition and update on edits and removal', async (t) => {
	const options = await fixture(
		t,
		{
			'docs/index.md': '# Home',
			'docs/a.md': '# A',
			'docs/b.md': '# B',
			'docs/de/index.md': '# Start',
			'docs/de/SUMMARY.md': '- [Zwei](b.md)\n- [Eins](a.md)',
			'docs/de/a.md': '# A',
			'docs/de/b.md': '# B',
			'docs/v1/SUMMARY.md': '- [Old](z.md)\n- [Earlier](a.md)',
			'docs/v1/a.md': '# Earlier',
			'docs/v1/z.md': '# Old'
		},
		{ locales: ['en', 'de'], versions: ['current', 'v1'] }
	);
	const compile = createDocsCompiler(options);
	const file = path.join(options.rootDir, 'docs/SUMMARY.md');
	const initial = await compile();
	assert.deepEqual(initial.warnings, []);
	assert.equal(initial.manifest.editions[2].firstPageRoute, '/content/v1/z');
	assert.deepEqual(
		initial.manifest.editions[1].navigation.map((n) => n.title),
		['Start', 'Zwei', 'Eins', 'SUMMARY']
	);
	const change = async (value) => {
		await fs.writeFile(file, value);
		const next = await compile([file]);
		assert.deepEqual(next.manifest, (await compileDocs(options)).manifest);
		assert.equal(next.stats.parsed, 1);
		return next;
	};
	const added = await change('# Summary\n\n- [B](b.md)\n- [A](a.md)\n- [German](de/a.md)');
	assert.deepEqual(
		added.manifest.navigation.map((n) => n.route),
		['/', '/content/b', '/content/a', '/content/summary']
	);
	const changed = await change('- [A](a.md)\n  - [B](b.md)');
	assert.equal(changed.manifest.navigation[1].children[0].route, '/content/b');
	assert.equal(changed.manifest.pages[2].breadcrumb[0].title, 'A');
	const plain = await change(
		'# Notes\n\nRead [B](b.md) for more.\n\n~~~md\n- [B](b.md)\n~~~\n\n> [B](b.md)'
	);
	assert.equal(plain.manifest.editions[0].summaryRoute, undefined);
	await fs.unlink(file);
	assert.deepEqual((await compile([file])).manifest, initial.manifest);
});

test('summary duplicates warn once, missing links remain reviewable and drafts stay private', async (t) => {
	const options = await fixture(t, {
		'docs/SUMMARY.md': [
			'- [Read](chapter.md)',
			'- [Other](./chapter.md)',
			'- [Same](chapter.md)',
			'- [Website](https://example.org)',
			'- [Missing](missing.md)',
			'  - [Child](child.md)',
			'- [Draft](draft.md)'
		].join('\n'),
		'docs/chapter.md': '# The chapter',
		'docs/child.md': '# Child',
		'docs/draft.md': '---\ndraft: true\n---\n# Private title'
	});
	const diagnostics = [];
	const { manifest, warnings, errors, reviewErrors } = await compileDocs({
		...options,
		preview: true,
		onDiagnostic: (event) => diagnostics.push(event)
	});
	assert.deepEqual(
		manifest.navigation.map((n) => n.title),
		['Read', 'Child', 'SUMMARY']
	);
	assert.doesNotMatch(JSON.stringify(manifest.navigation), /Private|Draft|Missing|Website|Same/);
	assert.equal(warnings.filter((w) => w.includes('duplicate chapter')).length, 1);
	assert.equal(diagnostics.find((d) => d.kind === 'duplicate-chapter').source, 'SUMMARY.md');
	assert.ok(errors.some((e) => e.includes('missing.md')));
	assert.deepEqual(reviewErrors, []);
});

test('explicit order and homepage choices override summary defaults', async (t) => {
	const options = await fixture(
		t,
		{
			'docs/SUMMARY.md': '- [Start](z.md)\n- [Then](a.md)\n- [Last](end.mdx)',
			'docs/a.md': '---\norder: 0\n---\n# A',
			'docs/z.md': '# Z',
			'docs/end.mdx': '---\nsidebar_position: -5\n---\n# End'
		},
		{ staticMdx: true, homepage: { startPage: 'end.mdx' } }
	);
	const { manifest, errors } = await compileDocs(options);
	assert.deepEqual(errors, []);
	assert.equal(manifest.firstPageRoute, '/content/end');
	assert.deepEqual(
		manifest.navigation.map((n) => n.title),
		['Then', 'Start', 'Last', 'SUMMARY']
	);
});

test('chapter filenames use the same unique case matches as rendered links', async (t) => {
	const options = await fixture(t, {
		'docs/SUMMARY.md': '- [API](guide/api.MD)\n- [Example](GUIDE/API.md)\n- [Usage](use.md)',
		'docs/Guide/API.md': '---\nslug: api-v2\n---\n# Reference',
		'docs/use.md': '# Usage'
	});
	const { manifest, html, errors, warnings } = await compileDocs(options);
	assert.deepEqual(errors, []);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /duplicate chapter/);
	assert.equal(manifest.firstPageRoute, '/content/guide/api-v2');
	assert.equal(manifest.navigation[0].title, 'API');
	assert.equal(
		html.get('/content/summary').match(/href="\/guide\/content\/guide\/api-v2"/g).length,
		2
	);
});

test('existing sites keep their slug rules until they opt into localized paths', async (t) => {
	const options = await fixture(t, { 'docs/01.API 日本語.md': '# API' });
	const original = await compileDocs(options);
	assert.equal(original.manifest.firstPageRoute, '/content/api');
	const localized = await compileDocs({ ...options, config: { locales: ['ja'] } });
	assert.equal(localized.manifest.firstPageRoute, '/content/api-日本語');
});

test('named default roots preserve URLs and changes update available translations', async (t) => {
	const options = await fixture(
		t,
		{
			'docs/en/index.md': '# Home',
			'docs/en/guide.md': '# Guide\n\n[Home](./)',
			'docs/old/en/index.md': '# Archive',
			'docs/old/de/index.md': '---\ndraft: true\n---\n# Entwurf',
			'docs/ignored.md': '# Unconfigured'
		},
		{
			versions: ['current', { id: 'v1', dir: 'old' }],
			locales: [{ id: 'en', dir: 'en' }, 'de']
		}
	);
	const compile = createDocsCompiler(options);
	const { manifest, html } = await compile();
	assert.deepEqual(
		manifest.pages.map((item) => item.route),
		['/', '/content/guide', '/content/v1']
	);
	assert.match(html.get('/content/guide'), /href="\/guide\/"/);
	const file = path.join(options.rootDir, 'docs/old/de/index.md');
	await fs.writeFile(file, '# Startseite');
	const next = await compile([file]);
	assert.equal(next.stats.parsed, 1);
	assert.equal(next.manifest.editions.at(-1).prefix, 'v1/de');
	assert.deepEqual(next.manifest, (await compileDocs(options)).manifest);
});

test('invalid roots, language tags, duplicate translation keys and ambiguous routes fail early', async (t) => {
	const options = await fixture(t, {
		'docs/index.md': '# Home',
		'docs/de/index.md': '# Start',
		'docs/archive/index.md': '# Old'
	});
	const compile = (config) => compileDocs({ ...options, config });
	for (const [config, expected] of [
		[{ versions: [] }, /non-empty array/],
		[{ locales: ['en', 'en'] }, /Duplicate/],
		[{ versions: ['latest', { id: 'old', dir: '..' }] }, /Invalid directory/],
		[{ locales: ['en', 'de_DE'] }, /Invalid locale/],
		[{ locales: [{ id: 'en', direction: 'auto' }] }, /Invalid direction/],
		[{ locales: [{ id: 'en', messages: { bad: {} } }] }, /message strings/],
		[{ versions: ['current', 'missing'] }, /Missing version/],
		[{ versions: ['latest', 'de'], locales: ['en', 'de'] }, /overlap/],
		[{ versions: ['latest', { id: 'de', dir: 'archive' }], locales: ['en', 'de'] }, /overlap/]
	])
		await assert.rejects(compile(config), expected);
	await fs.symlink(options.rootDir, path.join(options.rootDir, 'docs/fr'), 'junction');
	await assert.rejects(compile({ locales: ['en', 'fr'] }), /regular directory/);
	const extra = path.join(options.rootDir, 'docs/extra.md');
	await fs.writeFile(extra, '---\ntranslationKey: /\n---\n# Duplicate');
	await assert.rejects(compile({ locales: ['en', 'de'] }), /Duplicate translationKey/);
	await fs.writeFile(extra, '---\ntranslationKey: 123\n---\n# Invalid');
	await assert.rejects(compile({}), /translationKey.*string/);
	await fs.writeFile(extra, '---\nslug: de\n---\n# Collision');
	await assert.rejects(compile({ locales: ['en', 'de'] }), /Duplicate page slug path/);
});

test('ordered async local and package plugins feed checks, search and sanitized HTML', async (t) => {
	const options = await fixture(
		t,
		{
			'docs/index.md': '# {{title}}\n\n[Go](de/index.md#start)',
			'docs/de/index.md': '# {{title}}\n\n![Diagram](logo.png)',
			'docs/de/logo.png': 'image',
			'docs/draft.md': '---\ndraft: true\n---\n# Draft',
			'plugins/title.mjs':
				'export default { async transformMarkdown(md, {locale, options}) { return md.replace("{{title}}", options[locale]); } }',
			'node_modules/@docs/check/package.json':
				'{"name":"@docs/check","type":"module","main":"index.js","version":"1.0.0"}',
			'node_modules/@docs/check/index.js': [
				'export default {',
				'  transformMarkdown(md, { file, version }) { return md.replace("Anfang", "Start") + "\\n\\n" + version + " " + file + "\\n\\n<script>alert(1)</script>"; },',
				'  async validatePage(page) { if (!["Home", "Start"].includes(page.title)) return "Unexpected title"; page.title = "Mutated"; }',
				'}'
			].join('\n')
		},
		{
			versions: ['stable'],
			locales: ['en', 'de'],
			plugins: [
				{
					use: './plugins/title.mjs',
					options: { en: 'Home', de: 'Anfang', secret: 'SERVER_ONLY' }
				},
				'@docs/check'
			]
		}
	);
	const compile = createDocsCompiler(options);
	const { manifest, html, errors } = await compile();
	assert.deepEqual(errors, []);
	assert.equal(manifest.pages[1].title, 'Start');
	assert.match(manifest.searchIndex[1].searchText, /stable de\/index.md/);
	assert.doesNotMatch(JSON.stringify(manifest), /SERVER_ONLY|Mutated/);
	assert.match(html.get('/'), /href="\/guide\/content\/de#start"/);
	assert.doesNotMatch(html.get('/content/de'), /<script|alert/);
	assert.deepEqual((await compile()).stats, { parsed: 0, rendered: 0 });
	const file = path.join(options.rootDir, 'docs/de/index.md');
	await fs.writeFile(file, '# Invalid');
	await assert.rejects(
		compile([file]),
		/de\/index.md: @docs\/check validatePage: Unexpected title/
	);
	await fs.writeFile(file, '# {{title}}');
	assert.deepEqual((await compile([file])).errors, []);
});

test('malformed plugin declarations and hook errors identify their source', async (t) => {
	const options = await fixture(t, {
		'docs/index.md': '# Home',
		'plugins/bad.mjs': 'export default { transformMarkdown() { return 1; } }',
		'plugins/noop.mjs': 'export default {}'
	});
	const compile = (plugins) => compileDocs({ ...options, config: { plugins } });
	await assert.rejects(compile('bad'), /plugins must be an array/);
	await assert.rejects(compile(['./plugins/../outside.js']), /Expected an installed plugin/);
	await assert.rejects(compile(['./plugins/noop.mjs']), /Cannot load plugin .+noop.mjs/);
	await assert.rejects(
		compile(['./plugins/bad.mjs']),
		/index.md: .+bad.mjs transformMarkdown: Expected a Markdown string/
	);
});

test('MkDocs preserves a nested menu across folders, search, breadcrumbs and saved navigation', async (t) => {
	const options = await fixture(
		t,
		{
			'mkdocs.yml': [
				'site_name: Manual',
				'plugins: [private-plugin]',
				'markdown_extensions:',
				'  - fence: !!python/name:custom.format',
				'nav:',
				'  - Home: index.md',
				'  - Learn:',
				'    - Launch: ./notes/Start.md',
				'    - "Step 2: Setup": setup.md',
				'  - "": [finish.md]',
				'  - External: https://example.org/other.md'
			].join('\n'),
			'docs/index.md': '# Introduction',
			'docs/notes/start.md':
				'---\nslug: quick\nsidebar_label: Old label\n---\n# First steps\n\n[Next](../setup.md)',
			'docs/setup.md': '---\nsidebar_position: -5\n---\n# Setup',
			'docs/finish.md': '# Finish',
			'docs/extra.md': '# Appendix'
		},
		{}
	);
	const result = await compileDocs({ ...options, autoRepair: {} });
	const { manifest, html, importedNavigation } = result;
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.equal(importedNavigation.source, 'mkdocs.yml');
	assert.equal(importedNavigation.items[1].children[0].file, 'notes/start.md');
	assert.doesNotMatch(
		JSON.stringify(importedNavigation),
		/private-plugin|custom\.format|example\.org/
	);
	assert.deepEqual(
		manifest.navigation.map((n) => n.title),
		['Home', 'Learn', 'Finish', 'Appendix']
	);
	assert.deepEqual(
		manifest.pages.map((p) => p.title),
		['Introduction', 'First steps', 'Setup', 'Finish', 'Appendix']
	);
	assert.deepEqual(manifest.searchIndex[1].breadcrumb, ['Learn', 'Launch']);
	assert.deepEqual(manifest.searchIndex[2].breadcrumb, ['Learn', 'Step 2: Setup']);
	assert.equal(manifest.navigation[1].firstPageRoute, '/content/notes/quick');
	assert.equal(createReader(manifest)(manifest.pages[2]).previous.route, '/content/notes/quick');
	assert.match(html.get('/content/notes/quick'), /href="\/guide\/content\/setup"/);
	await fs.unlink(path.join(options.rootDir, 'mkdocs.yml'));
	const saved = await compileDocs({ ...options, config: { navigation: importedNavigation } });
	assert.deepEqual(saved.manifest, manifest);
});

test('Zensical projects scope menus to the selected subtree and link section indexes', async (t) => {
	const options = await fixture(
		t,
		{
			'zensical.toml': [
				'[project]',
				'docs_dir = "docs/source"',
				'nav = [ "index.md", { Manual = [ "book/start.md", { Topics = [',
				' "book/part/index.md", "book/later.md", "book/early.md",',
				'] } ] }, "other/early.md" ]',
				'[project.theme]',
				'features = ["navigation.indexes"]'
			].join('\n'),
			'docs/source/book/part/index.md': '# Topic overview',
			'docs/source/book/start.md': '# Start',
			'docs/source/book/later.md': '# Last',
			'docs/source/book/early.md': '---\norder: 0\n---\n# Earlier',
			'docs/source/other/early.md': '# Other project'
		},
		{ homepage: { startPage: 'later.md' } }
	);
	const result = await compileDocs({
		...options,
		contentDir: 'docs/source/book',
		autoRepair: { projectRoot: options.rootDir }
	});
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const { navigation, pages, firstPageRoute } = result.manifest;
	assert.deepEqual(
		pages.map((p) => p.route),
		['/content/start', '/content/part', '/content/early', '/content/later']
	);
	assert.deepEqual(
		pages[2].breadcrumb.map((b) => b.title),
		['Manual', 'Topics', 'Earlier']
	);
	assert.equal(navigation[0].children[1].route, '/content/part');
	assert.equal(firstPageRoute, '/content/later');
	assert.doesNotMatch(JSON.stringify(result.importedNavigation), /other\/|docs\/source/);
});

test('Docusaurus resolves IDs and category pages separately from slugs and labels', async (t) => {
	const options = await fixture(
		t,
		{
			'sidebars.json': JSON.stringify({
				unrelated: ['other'],
				docs: [
					'start',
					{
						type: 'category',
						label: 'Tools',
						link: { type: 'doc', id: 'cli/home' },
						items: [
							{ type: 'doc', id: 'cli/add', label: 'Add something' },
							'cli/rm',
							{ type: 'link', href: 'https://example.org' }
						]
					},
					{ More: ['last'] }
				]
			}),
			'docs/01-start.md': '# Front',
			'docs/cli/intro.md': '---\nid: home\n---\n# CLI',
			'docs/cli/new.mdx': '---\nid: add\nslug: add-package\n---\n# Add',
			'docs/cli/rm.md': '---\nsidebar_label: Delete\n---\n# Remove',
			'docs/last.md': '# Final',
			'docs/extra.md': '# Appendix'
		},
		{ staticMdx: true }
	);
	const result = await compileDocs({ ...options, autoRepair: {} });
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const { navigation, pages, searchIndex } = result.manifest;
	assert.deepEqual(
		pages.map((p) => p.title),
		['Front', 'CLI', 'Add', 'Remove', 'Final', 'Appendix']
	);
	assert.deepEqual(
		navigation.map((n) => n.title),
		['Front', 'Tools', 'More', 'Appendix']
	);
	assert.equal(navigation[1].route, '/content/cli/intro');
	assert.deepEqual(
		navigation[1].children.map((n) => n.title),
		['Add something', 'Delete']
	);
	assert.deepEqual(searchIndex[2].breadcrumb, ['Tools', 'Add something']);
	assert.equal(pages[2].route, '/content/cli/add-package');
	assert.equal(createReader(result.manifest)(pages[1]).next, pages[2]);
});

test('Docusaurus keeps version numbers and declines conflicting IDs or multiple matching menus', async (t) => {
	const options = await fixture(
		t,
		{
			'docs/01.Notes/03 - Start.md': '# Opening',
			'docs/01.Notes/3.2-release.md': '# Release',
			'docs/one.md': '---\nid: conflict\n---\n# First',
			'docs/two.md': '---\nid: conflict\n---\n# Second',
			'sidebars.js': 'throw new Error("never execute")'
		},
		{}
	);
	const sidebar = path.join(options.rootDir, 'sidebars.json');
	const compile = () => compileDocs({ ...options, autoRepair: {} });
	const original = await compile();
	const guide = ['Notes/3.2-release', 'Notes/Start', 'conflict'];
	await fs.writeFile(sidebar, JSON.stringify({ guide }));
	const result = await compile();
	assert.deepEqual(result.importedNavigation.items, [
		{ file: '01.Notes/3.2-release.md' },
		{ file: '01.Notes/03 - Start.md' }
	]);
	assert.match(result.warnings.join(' '), /Missing or ambiguous chapter: conflict/);
	await fs.writeFile(sidebar, JSON.stringify({ guide, another: ['Notes/Start'] }));
	const ambiguous = await compile();
	assert.equal(ambiguous.importedNavigation, undefined);
	assert.deepEqual(ambiguous.manifest, original.manifest);
	assert.match(ambiguous.warnings.join(' '), /Multiple navigation lists/);
});

test('menu edits, additions, deletion and SUMMARY precedence work without re-rendering articles', async (t) => {
	const options = await fixture(t, { 'docs/a.md': '# A', 'docs/b.md': '# B' }, {});
	const menu = path.join(options.rootDir, 'mkdocs.yaml');
	const summary = path.join(options.rootDir, 'docs/SUMMARY.md');
	const watched = new Set();
	const compile = createDocsCompiler({
		...options,
		autoRepair: {},
		watchImage: (f) => watched.add(f)
	});
	const titles = ({ manifest }) => manifest.navigation.map((n) => n.title);
	assert.deepEqual(titles(await compile()), ['A', 'B']);
	assert.ok(watched.has(menu));
	await fs.writeFile(menu, 'nav: [b.md, a.md]');
	const added = await compile([menu]);
	assert.deepEqual(titles(added), ['B', 'A']);
	assert.equal(added.stats.rendered, 0);
	await fs.writeFile(menu, 'nav: [{Begin: b.md}, a.md]');
	assert.deepEqual(titles(await compile([menu])), ['Begin', 'A']);
	await fs.writeFile(summary, '- [Book](a.md)\n- [Second](b.md)');
	const book = await compile([summary]);
	assert.deepEqual(titles(book), ['Book', 'Second', 'SUMMARY']);
	assert.equal(book.importedNavigation, undefined);
	await fs.unlink(summary);
	assert.deepEqual(titles(await compile([summary])), ['Begin', 'A']);
	await fs.unlink(menu);
	assert.deepEqual(titles(await compile([menu])), ['A', 'B']);
});

test('invalid, ambiguous and unsafe navigation falls back without reading outside the site', async (t) => {
	const options = await fixture(
		t,
		{
			'mkdocs.yml': 'nav: [b.md, a.md]',
			'docs/.git/config': '',
			'docs/a.md': '# A',
			'docs/b.md': '# B',
			'docs/secret.md': '---\ndraft: true\n---\n# Private',
			'docs/sidebars.js': 'throw new Error("never execute")'
		},
		{}
	);
	const run = () => compileDocs({ ...options, autoRepair: {} });
	assert.equal((await run()).importedNavigation, undefined);
	const file = path.join(options.rootDir, 'docs/mkdocs.yml');
	await fs.symlink('../mkdocs.yml', file);
	assert.equal((await run()).importedNavigation, undefined);
	await fs.unlink(file);
	for (const input of [
		'nav: [not-closed',
		'nav: &loop [*loop]',
		'nav: [!!python/name:ignored b.md]'
	]) {
		await fs.writeFile(file, input);
		const result = await run();
		assert.equal(result.importedNavigation, undefined);
		assert.match(result.warnings.join(' '), /Cannot read navigation/);
	}
	await fs.writeFile(
		file,
		'nav: [b.md, b.md, secret.md, gone.md, ../escape.md, /outside.md, https://example.org/a.md]'
	);
	const result = await run();
	assert.deepEqual(
		result.manifest.pages.map((p) => p.title),
		['B', 'A']
	);
	assert.doesNotMatch(JSON.stringify(result.importedNavigation), /secret|escape|outside|https/);
	assert.match(result.warnings.join(' '), /Duplicate chapter: b.md/);
	assert.match(result.warnings.join(' '), /Missing or ambiguous chapter: gone.md/);
	await fs.writeFile(path.join(options.rootDir, 'docs/sidebars.json'), '{"docs":["a","b"]}');
	const conflict = await run();
	assert.equal(conflict.importedNavigation, undefined);
	assert.match(conflict.warnings.join(' '), /Multiple navigation lists/);
	assert.deepEqual(
		conflict.manifest.pages.map((p) => p.title),
		['A', 'B']
	);
	await assert.rejects(
		compileDocs({ ...options, config: { navigation: { items: [{ file: '../outside.md' }] } } }),
		/Expected a Markdown file/
	);
});
