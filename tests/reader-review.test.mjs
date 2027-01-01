import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { findAll, textContent } from 'domutils';
import { parseDocument } from 'htmlparser2';
import { compile } from 'svelte/compiler';
import { validRepair } from '../src/website/reader-repairs.js';
import { reviewHtml } from '../src/website/reader-review-html.js';
import { reviewText } from '../src/website/reader-review-text.js';
import { readFiles } from '../src/website/try-files.js';
import { buildSite, legacyLinks } from '../src/website/try-site.js';

const file = (path, text) => ({ path, file: new globalThis.Blob([text]) });
const rule = { from: '/docs/', to: '/latest/' };
const render = (collection, repairs = [], excluded = []) =>
	buildSite(collection, '', '', '', excluded, new Map(), repairs);

test('previews and reverses a high-impact prefix rule without rewriting source or valid links', async () => {
	const source = [
		'[Intro](/docs/start#setup) [Intro again](/docs/start?token=SECRET#setup)',
		'[Reference](/docs/api.html) [Existing](/docs/keep) [Missing heading](/docs/start#gone)',
		'[Other](/docs/missing) [Image](../unrelated.png) ![Photo](/docs/photo.png)'
	].join('\n');
	const collection = await readFiles([
		file('index.md', source),
		file('docs/keep.md', '# Working'),
		file('latest/keep.md', '# Different page'),
		file('latest/start.md', '## Setup'),
		file('latest/api/index.markdown', '# Reference'),
		file('latest/photo.png', 'Do not bundle')
	]);
	const before = await render(collection);
	assert.equal(before.unavailable, 7);
	assert.match(before.html, /href="#page-docs~2Fkeep.md">Existing/);
	assert.doesNotMatch(before.html, /href="#page-latest~2Fstart.md-setup">Intro/);
	assert.deepEqual(before.review.applied, []);
	assert.equal(before.review.suggested.length, 1);
	const [preview] = before.review.suggested;
	assert.deepEqual(preview, {
		...rule,
		count: 3,
		pages: 2,
		matches: [
			{ source: 'index.md', before: '/docs/start#setup', after: 'latest/start.md#setup', count: 2 },
			{ source: 'index.md', before: '/docs/api.html', after: 'latest/api/index.markdown', count: 1 }
		]
	});
	const after = await render(collection, [rule]);
	assert.equal(after.unavailable, before.unavailable - preview.count);
	assert.equal(after.images, 0);
	assert.deepEqual(after.review.suggested, []);
	assert.deepEqual(after.review.applied, [preview]);
	assert.doesNotMatch(reviewText(before.review) + reviewText(after.review), /token|SECRET/);
	assert.match(after.html, /href="#page-docs~2Fkeep.md">Existing/);
	assert.match(after.html, /href="#page-latest~2Fstart.md-setup">Intro/);
	assert.match(after.html, /href="#page-latest~2Fapi~2Findex.markdown">Reference/);
	assert.match(after.html, /title="Link unavailable">Missing heading/);
	assert.doesNotMatch(after.html, /review|repair|\/docs\/missing|#gone|data-fragment/);
	assert.deepEqual(after.included, before.included);
	assert.equal(collection.docs[0].text, source);
	assert.equal(new globalThis.TextDecoder().decode(collection.sources.get('index.md')), source);
	assert.deepEqual((await render(collection)).review, before.review);
	const restricted = await render(collection, [rule], ['latest/start.md']);
	assert.equal(restricted.review.applied[0].count, 1);
	assert.doesNotMatch(restricted.html, /page-latest~2Fstart/);
});

test('guards excluded routes, hidden pages, MDX and non-local or ambiguous addresses', async () => {
	for (const bad of [null, {}, { ...rule, token: 'bad' }, { ...rule, to: rule.from }])
		assert.equal(validRepair(bad), false);
	for (const path of [
		'//host/',
		'/a//b/',
		'/../',
		'/.git/',
		'/a/%2e/',
		'x/',
		'/x',
		'/x?o/',
		'/x#z/',
		'/x\\y/',
		'/d\u202ee/'
	]) {
		assert.equal(validRepair({ ...rule, from: path }), false, path);
		assert.equal(validRepair({ ...rule, to: path }), false, path);
	}
	assert.equal(validRepair({ from: '/a/', to: '/' }), true);
	const collection = await readFiles([
		file(
			'index.md',
			[
				'[Excluded](/docs/secret) [Private](/docs/hidden.html) [MDX](/docs/guide)',
				'[Different HTML route](/docs/ok.html)',
				'[Traversal](/docs/sub/../ok) [Encoded](/docs%2Fok) [Relative](docs/ok)',
				'[Ambiguous](/docs/same) [Other](//example.test/ok) [External](https://example.test/ok)'
			].join('\n')
		),
		file('docs/secret.md', 'UNLISTED'),
		file('docs/hidden.md', '---\nprivate: true\n---\nHIDDEN'),
		file('docs/guide.mdx', 'SKIPPED'),
		file('latest/ok.html.md', '---\nhidden: true\n---\nHIDDEN'),
		...['secret', 'hidden', 'guide', 'ok', 'same'].map((name) =>
			file('latest/' + name + '.md', '# Another page')
		),
		file('v1/same.md', '# Earlier edition')
	]);
	const result = await render(collection, [rule], ['docs/secret.md']);
	assert.equal(result.unavailable, 9);
	assert.equal(result.review.applied[0].count, 0);
	assert.equal(result.review.problems.find(({ kind }) => kind === 'Page left out').count, 3);
	assert.doesNotMatch(
		result.html,
		/UNLISTED|HIDDEN|SKIPPED|href="#page-latest[^"]+">(?:Excluded|Private|MDX|Traversal|Encoded|Relative|Ambiguous)/
	);
	assert.match(result.html, /data-url="https:\/\/example.test\/ok"/);
});

test('suggests the matching edition, counts unique pages and ignores weak matches from another manual', async () => {
	const collection = await readFiles([
		file(
			'latest/index.md',
			[
				'[One](/docs/one) [Two](/docs/two)',
				'[Again](/old/one) [Again](/old/one#first) [Again](/old/one.html)',
				...['one', 'two', 'three', 'four', 'five', 'six'].map(
					(name) => '[Link](/sibling/' + name + ')'
				)
			].join('\n')
		),
		...['v1', 'latest'].flatMap((dir) =>
			['one', 'two'].map((name) => file(dir + '/' + name + '.md', '# First'))
		)
	]);
	const before = await render(collection);
	assert.deepEqual(
		before.review.suggested.map(({ from, to }) => ({ from, to })),
		[rule]
	);
	const result = await render(collection, [rule]);
	assert.equal(result.review.applied[0].count, 2);
	assert.match(result.html, /href="#page-latest~2Fone.md">One/);
	assert.doesNotMatch(result.html, /href="#page-v1~2Fone.md">One/);
});

test('separates conversion loss from link failures and ignores code examples and skipped bodies', async () => {
	const collection = await readFiles([
		file(
			'index.md',
			[
				':::warning\n\nRead this\n\n:::',
				'{{#include sample.rs}}',
				'<Tabs><Tab label="one">Selected</Tab><Tab label="two">Alternative</Tab></Tabs>',
				'{% if project %}',
				'import Card from "private-module";',
				'```{note}\nA callout\n```',
				'<script>throw new Error("DO_NOT_RUN")</script>',
				'```md\n:::tip\n{{ value }}\n<Component />\n```',
				'`{{#include code.py}}` and `<Widget />`',
				'<pre>{{#include pre.py}}</pre>'
			].join('\n\n')
		),
		file('guide.mdx', 'SECRET_MDX'),
		file('private.md', '---\nprivate: true\n---\n{{#include private.txt}}')
	]);
	const { html, review, unavailable, issues } = await render(collection);
	assert.equal(unavailable, 0);
	assert.deepEqual(issues, []);
	assert.deepEqual(review.problems, []);
	assert.deepEqual(Object.fromEntries(review.unsupported.map(({ kind, count }) => [kind, count])), {
		'Markdown directive': 1,
		'Include directive': 1,
		'JSX or custom component': 3,
		'Template expression': 1,
		'MDX import or export': 1,
		'Embedded content': 1,
		'MDX file skipped': 1
	});
	assert.equal(review.pages[0].codeBlocks, 3);
	assert.match(html, /data-ms-notice="warning"><strong>Warning<\/strong>\s*<p>Read this<\/p>/);
	assert.equal(review.skipped, 2);
	assert.doesNotMatch(html, /DO_NOT_RUN|SECRET_MDX|<Tabs/);
	assert.doesNotMatch(
		reviewText(review),
		/sample.rs|DO_NOT_RUN|SECRET_MDX|private-module|private.md|Selected/
	);
	assert.match(reviewText(review), /guide.mdx/);
});

test('reader preserves MkDocs and Docusaurus warnings, panels, and footnotes across pages', async () => {
	const collection = await readFiles([
		file(
			'index.md',
			[
				'# Acorn',
				'!!! warning "Before you begin"\n\n    WipeMarker will delete existing files.',
				'=== "Linux"\n\n    RunLinuxMarker',
				'=== "Windows"\n\n    RunWindowsMarker[^tip]',
				'This is a tip.[^tip]',
				'[^tip]: TipMarker\n\n    See [API](api.md#methods).'
			].join('\n\n')
		),
		file(
			'api.md',
			[
				'# API',
				'## Methods',
				"import Tabs from '@theme/Tabs';",
				"import TabItem from '@theme/TabItem';",
				':::warning[Read **first**]\nCheckMarker[^tip]\n:::',
				'<Tabs defaultValue="b" groupId="platform">',
				'  <TabItem value="a" label="First" onClick={run()}>A **bold** thing</TabItem>',
				'  <TabItem value="b" label="Second">',
				'    B `code` thing',
				'  </TabItem>',
				'</Tabs>',
				'',
				'[^tip]: AnotherMarker'
			].join('\n')
		)
	]);
	const { html, unavailable, review } = await render(collection);
	assert.equal(unavailable, 0);
	assert.deepEqual(review.unsupported, []);
	assert.match(html, /data-ms-notice="warning"><strong>Before you begin<\/strong>\s*<p>WipeMarker/);
	assert.match(html, /data-ms-panel="Linux"><strong>Linux<\/strong>\s*<p>RunLinuxMarker/);
	assert.match(html, /data-ms-panel="Windows"><strong>Windows<\/strong>\s*<p>RunWindowsMarker/);
	assert.match(
		html,
		/data-ms-notice="warning"><strong>Read <strong>first<\/strong><\/strong>\s*<p>CheckMarker/
	);
	assert.match(html, /data-ms-tabs="platform"/);
	assert.match(
		html,
		/data-ms-panel="a"><strong>First<\/strong>\s*<p>A <strong>bold<\/strong> thing/
	);
	assert.match(
		html,
		/data-ms-panel="b" data-ms-default="true"><strong>Second<\/strong>\s*<p>\s*B <code>code<\/code> thing/
	);
	assert.equal(html.match(/href="#page-index\.md-fn-1"/g).length, 2);
	assert.match(html, /id="page-index\.md-fn-1"[^>]*><p>TipMarker/);
	assert.match(html, /href="#page-index\.md-fnref-1"/);
	assert.match(html, /href="#page-index\.md-fnref-1-2"/);
	assert.match(html, /href="#page-api\.md-methods">API/);
	assert.match(html, /id="page-api\.md-fn-1"[^>]*><p>AnotherMarker/);
	assert.match(html, /href="#page-api\.md-fnref-1"/);
	assert.doesNotMatch(
		html,
		/@theme|onClick|run\(\)|!!!|=== "|:::warning|\[\^tip\]|data-ms-block|data-ms-footnote/
	);
});

test('returning to a footnote citation reveals its panel before scrolling and focusing', () => {
	const read = (file) =>
		readFileSync(new globalThis.URL('../src/' + file, import.meta.url), 'utf8');
	const tabs = read('lib/markdown/tabs.js').replace('export function', 'function');
	const reader = read('website/try-reader.js');
	const listeners = {
		addEventListener(type, handler) {
			this[type] = handler;
		}
	};
	const window = { ...listeners, location: { hash: '' } };
	const citation = {
		offsetTop: 140,
		focus() {
			this.focused = true;
		}
	};
	const buttons = [];
	const panels = ['Linux', 'Windows'].map((name, i) => ({
		id: 'page-index.md-ms-panel-' + (i + 1),
		firstElementChild: { matches: () => true, textContent: name },
		dataset: { msPanel: name },
		setAttribute() {},
		contains: (node) => i === 1 && node === citation
	}));
	const group = { dataset: {}, querySelectorAll: () => panels, prepend() {} };
	const page = {
		id: 'page-index.md',
		getAttribute: () => 'Manual',
		contains: (node) => node === citation,
		querySelectorAll: (selector) => (selector === '[data-ms-tabs]' ? [group] : [])
	};
	const content = { querySelectorAll: () => [page] };
	const navLink = { removeAttribute() {}, setAttribute() {} };
	const fields = {
		'#content': content,
		nav: { querySelectorAll: () => [navLink], scrollTo() {} },
		dialog: { querySelector: () => ({}) },
		input: { ...listeners },
		'.skip': { ...listeners }
	};
	const document = {
		...listeners,
		querySelector: (key) => fields[key],
		getElementById: (id) => (id === 'page-index.md-fnref-1' ? citation : null),
		createElement: () => ({ setAttribute() {}, append: (button) => buttons.push(button) })
	};
	runInNewContext(tabs + '\n' + reader, { document, window });
	assert.deepEqual(
		buttons.map((button) => button.textContent),
		['Linux', 'Windows']
	);
	assert.ok(panels[1].hidden);
	window.location.hash = '#page-index.md-fnref-1';
	window.hashchange();
	assert.ok(!panels[1].hidden && panels[0].hidden);
	assert.equal(content.scrollTop, 124);
	assert.ok(citation.focused);
	buttons[0].onclick();
	assert.ok(panels[1].hidden && !panels[0].hidden);
});

test('reader discards hidden source HTML before computing titles, links, and review findings', async () => {
	const { html, review, unavailable } = await render(
		await readFiles([
			file(
				'index.md',
				[
					'<h1 hidden>SECRET_TITLE</h1>',
					'# Manual <span hidden>SECRET_NAME</span>',
					'<div HIDDEN="false">',
					'[Hidden](secret.md) ![Picture](secret.png) [^secret]',
					'[^secret]: SECRET_NOTE',
					'</div>',
					'<span aria-hidden="true">Visible text</span>',
					'Example `<span hidden>Demo</span>`',
					'???+ example "Open"\n\n    DetailMarker'
				].join('\n\n')
			)
		])
	);
	assert.equal(unavailable, 0);
	assert.deepEqual(review.unsupported, []);
	assert.match(html, /<title>Manual<\/title>/);
	assert.match(html, /Visible text/);
	assert.match(html, /&lt;span hidden&gt;Demo/);
	assert.match(html, /<details open><summary>Open<\/summary>[\s\S]*DetailMarker/);
	assert.doesNotMatch(html + reviewText(review), /secret/i);
});

test('reader reports footnote failures without copying private labels or trusting raw markers', async () => {
	const { html, review, unavailable } = await render(
		await readFiles([
			file(
				'index.md',
				[
					'# Manual[^real]',
					'Missing[^SECRET][^SECRET]. `[^literal]`',
					'[^real]: **Real** <script>doNotRun()</script> [Unsafe](javascript:bad())',
					'[^real]: DuplicateMarker',
					'[^orphan]: OrphanMarker',
					'<div data-ms-tabs="raw"><div data-ms-panel="spoof"><strong>Visible</strong></div></div>',
					'<span data-ms-footnote="fake" role="doc-noteref">Also visible</span>',
					'```md\n[^literal]: inside code\n!!! warning\n```'
				].join('\n\n')
			)
		])
	);
	assert.equal(unavailable, 1);
	assert.match(html, /<title>Manual<\/title>/);
	assert.match(html, /Missing\[\^SECRET\]\[\^SECRET\]/);
	assert.match(html, /<strong>Real<\/strong>/);
	assert.match(html, /DuplicateMarker[\s\S]*OrphanMarker[\s\S]*Visible[\s\S]*Also visible/);
	assert.doesNotMatch(html, /data-ms-footnote|data-ms-panel=|doNotRun|javascript:|bad\(\)/);
	assert.deepEqual(Object.fromEntries(review.unsupported.map(({ kind, count }) => [kind, count])), {
		'Missing footnote definition': 2,
		'Duplicate footnote definition': 1,
		'Unused footnote definition': 1,
		'Embedded content': 1
	});
	assert.doesNotMatch(reviewText(review), /SECRET|orphan|DuplicateMarker/);
});

test('the full downloadable review groups all occurrences, local images, pages and old bookmarks without sensitive URLs or raw content', async () => {
	const previous = await legacyLinks(
		file(
			'old.html',
			[
				'<nav aria-label="Pages">',
				'<a href="#page-1">SECRET_LABEL<small>index.md</small></a>',
				'<a href="#page-2">Gone<small>old.md</small></a>',
				'<a href="#page-3">Bad<small>https://SECRET_HOST/path?secret</small></a>',
				'</nav>'
			].join('')
		).file
	);
	const collection = await readFiles([
		file(
			'index.md',
			[
				'# SECRET_TITLE',
				...Array.from(
					{ length: 30 },
					(_, i) => '[SECRET_LABEL](missing-' + i + '.md?token=SECRET_QUERY)'
				),
				'[Repeated](missing-29.md) [Missing](#gone)',
				'[Website](https://user:SECRET@host.invalid/?token=SECRET)',
				'![Track](https://host.invalid/SECRET) ![Inline](data:image/png;base64,SECRET)',
				'![Image](logo.svg) ![Bad](broken.png) ![Gone](gone.png) ![Again](broken.png)',
				'<a href="//host.invalid/SECRET">SECRET_LABEL</a>',
				'<a href="missing%3Ftoken%3DSECRET">SECRET_LABEL</a>',
				'<a href="missing#access_token=SECRET">SECRET_LABEL</a>',
				'<a href="javascript:SECRET">SECRET_LABEL</a>'
			].join('\n\n')
		),
		file('second.md', '# Another\n\n![SECRET_ALT](logo.svg)'),
		file('logo.svg', '<svg><path d="M1 1L2 2Z" /></svg>'),
		file('broken.png', 'no')
	]);
	const { review, unavailable, issues } = await buildSite(collection, '', '', '', [], previous);
	assert.equal(issues.length, 20);
	assert.equal(
		review.problems.reduce((sum, group) => sum + group.count, 0),
		unavailable
	);
	assert.deepEqual(review.images, [{ path: 'logo.svg', sources: ['index.md', 'second.md'] }]);
	assert.equal(review.pages[0].externalLinks, 1);
	assert.deepEqual(review.bookmarks, [
		{ old: '#page-1', path: 'index.md', current: '#page-index.md' },
		{ old: '#page-2', path: 'old.md', current: null },
		{ old: '#page-3', path: 'Name withheld', current: null }
	]);
	const report = reviewText(review);
	assert.match(report, /missing-29.md × 2/);
	assert.match(report, /old.md → Missing page/);
	assert.match(report, /index.md → #page-index.md/);
	assert.match(report, /logo.svg · Used by index.md, second.md/);
	assert.match(report, /broken.png × 2/);
	assert.match(report, /gone.png/);
	assert.match(report, /#gone/);
	assert.doesNotMatch(
		report + reviewHtml(review) + JSON.stringify(review),
		/SECRET|host.invalid|javascript:|data:image|access_token|base64/
	);
});

test('interactive review filters and returns marked decisions without a network or project source', async () => {
	const { review } = await render(
		await readFiles([
			file(
				'index.md',
				'# SECRET\n\n[A](/docs/a?token=SECRET) [B](/docs/b) [Other](../manual/intro.md)'
			),
			file('latest/a.md', '# SECRET_A'),
			file('latest/b.md', '# SECRET_B')
		])
	);
	const html = reviewHtml({ ...review, origin: 'SECRET', credentials: 'SECRET' });
	assert.doesNotMatch(html, /SECRET|token=|fetch\(|localStorage|<iframe|<img|<script src/);
	assert.match(html, /default-src 'none'/);
	for (const report of [html, reviewText(review)]) {
		assert.match(report, /Check neighboring folders/);
		assert.match(report, /--repository \.\.\/upstream --guide/);
		assert.match(report, /--repository-path docs\/guide/);
	}
	const root = parseDocument(html);
	const all = (node, tag) => findAll((item) => tag.split(', ').includes(item.name), node.children);
	const scripts = all(root, 'script');
	assert.equal(scripts.length, 1);
	assert.ok(html.includes("script-src 'nonce-" + scripts[0].attribs.nonce + "'"));

	// Execute the downloaded script against the actual exported rows.
	const controls = new Map(),
		elements = new Map();
	for (const node of [root, ...findAll(() => true, root.children)]) {
		const element = {
			querySelectorAll: (tag) => all(node, tag).map((child) => elements.get(child)),
			querySelector: (tag) => elements.get(all(node, tag)[0]),
			addEventListener(name, handler) {
				this[name] = handler;
			},
			type: node.attribs?.type,
			textContent: textContent(node),
			value: '',
			id: node.attribs?.id
		};
		elements.set(node, element);
		if (element.id) controls.set(element.id, element);
	}
	let downloaded;
	const document = elements.get(root);
	document.getElementById = (id) => controls.get(id);
	document.createElement = () => ({ click() {} });
	runInNewContext(textContent(scripts[0]), {
		document,
		Blob: globalThis.Blob,
		URL: {
			createObjectURL(blob) {
				downloaded = blob;
			},
			revokeObjectURL() {}
		},
		setTimeout(callback) {
			callback();
		}
	});
	const sections = document.querySelectorAll('section');
	const [repairs, missing] = sections;
	const pages = sections.find(
		(section) => section.querySelector('h2').textContent === 'Reader pages'
	);
	const find = controls.get('find'),
		save = controls.get('save');
	assert.equal(save.disabled, true);
	find.value = 'LATEST/A.MD';
	find.input();
	assert.equal(repairs.hidden, false);
	assert.equal(missing.hidden, true);
	repairs.querySelector('select').value = 'Approve';
	find.value = '';
	controls.get('group').value = pages.id;
	document.change();
	assert.equal(repairs.hidden, true);
	assert.equal(pages.hidden, false);
	pages.querySelector('input').checked = true;
	controls.get('pending').checked = true;
	document.change();
	assert.equal(pages.querySelector('article').hidden, true);
	assert.equal(save.disabled, false);
	assert.match(controls.get('progress').textContent, /2 of .+ reviewed · 2 shown/);
	find.value = 'SECRET';
	find.input();
	save.click();
	const decisions = await downloaded.text();
	assert.match(decisions, /Approve · \/docs\/ → \/latest\//);
	assert.match(decisions, /Checked · index.md/);
	assert.doesNotMatch(decisions, /SECRET|manual\/intro|latest\/b.md/);
});

test('review controls compile for prerendering and client rendering without warnings', () => {
	const filename = 'ReaderReview.svelte';
	const source = readFileSync(
		new globalThis.URL('../src/website/' + filename, import.meta.url),
		'utf8'
	);
	for (const generate of ['client', 'server'])
		assert.deepEqual(compile(source, { filename, generate }).warnings, []);
});

test('checkout advice compares independent matches and uses only safe, known GitHub folders', async () => {
	const { readerSession } = await import('../src/website/try-session.js');
	const folder = 'docs/source/user-guide';
	const link = 'https://github.com/account/repo/tree/main/' + folder;
	const start = '[A](/old/a) [B](/old/b)\n\n';
	async function read(count) {
		return readerSession('', '', async () => ({
			source: { url: link, commit: 'a'.repeat(40) },
			prefix: folder + '/',
			explicit: true,
			files: [
				file('project/index.md', start + '[Next](/commands/docs/next?token=SECRET) '.repeat(count)),
				file('project/a.md', '# A'),
				file('project/b.md', '# B')
			]
		}))({ github: link });
	}
	const many = await read(4);
	const one = await read(1);
	for (const format of [reviewText, reviewHtml]) {
		const report = format(many.review);
		assert.match(report, /Check the matching checkout first/);
		assert.match(report, /4 references may depend/);
		assert.match(
			report,
			/--repository \.\.\/upstream --repository-path docs\/source\/user-guide --guide --dry-run/
		);
		assert.doesNotMatch(report, /SECRET|github\.com|account\/repo/);
		assert.match(format(one.review), /Review the local repair first/);
		for (const repositoryPath of [
			'../oops',
			'docs/;id',
			'docs/$(echo SECRET)',
			'--token',
			'a b',
			'docs/\nabc'
		]) {
			assert.doesNotMatch(
				format({ ...many.review, repositoryPath }),
				/--repository \.\.\/upstream --repository-path|SECRET/
			);
		}
	}
});
