import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { URL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { parseDocument } from 'htmlparser2';
import { findAll, findOne, innerText } from 'domutils';
import { collectContentFiles, compileDocs, createDocsCompiler } from '../scripts/compile-docs.mjs';
import { collectReferences } from '../scripts/automatic-repairs.mjs';
import { individualLinks, sourceAnchors } from '../scripts/link-suggestions.mjs';
import { reviewHtml } from '../src/lib/server/review.js';
import { redirectHtml } from '../scripts/redirects.mjs';
import { createSearch } from '../src/lib/search.js';
import { visibilityReason } from '../src/lib/visibility.js';
import { load as loadExample } from '../src/website/home.server.js';
import prettierConfig from '../examples/prettier/markstatic.config.mjs';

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

test('only plain drafts can be previewed, including drafts identified by path', async (t) => {
	assert.equal(
		visibilityReason({ hidden: false, private: false, published: true, draft: false }),
		undefined
	);
	assert.equal(visibilityReason({ private: true, draft: true }), 'private');
	assert.equal(visibilityReason({ hidden: true }, 'draft.md'), 'hidden');
	assert.equal(visibilityReason({ published: false, draft: true }), 'unpublished');
	assert.equal(visibilityReason({ published: 'false' }), 'invalid published');
	const options = await fixture(t, {
		'README.markdown': '---\nprivate: false\nhidden: false\npublished: true\n---\n# Home',
		'working.markdown': '---\ndraft: true\n---\n# Working',
		'notes/page.DRAFT.md': '# Draft notes',
		'AGENTS.md': 'OMIT_INSTRUCTIONS',
		'notes/CLAUDE.markdown': 'OMIT_INSTRUCTIONS',
		'_drafts/deep/file.md': '# Draft folder',
		'unlisted.md': '---\ndraft: true\nhidden: true\n---\n# OMIT_HIDDEN',
		'drafts/plans.markdown': '---\nprivate: true\n---\n# OMIT_PRIVATE',
		'upcoming.mdx': '---\npublished: false\n---\n# OMIT_MDX',
		'folder/index.markdown':
			'---\nprivate: true\ntitle: OMIT_TITLE\nslug: omit-slug\n---\n# OMIT_LANDING',
		'folder/child.MARKDOWN': '# Public child\n\n[Home](../README.markdown)'
	});
	for (const includeDrafts of [false, true]) {
		const result = await compileDocs({ ...options, includeDrafts, config: { staticMdx: true } });
		assert.deepEqual(result.errors, []);
		assert.deepEqual(
			result.manifest.pages.filter((p) => !p.draft).map((p) => p.route),
			['/', '/content/folder/child']
		);
		assert.equal(result.manifest.pages.filter((p) => p.draft).length, includeDrafts ? 3 : 0);
		assert.doesNotMatch(JSON.stringify([result.manifest, ...result.html]), /OMIT_|omit-slug/);
	}
	await assert.rejects(
		compileDocs({ ...options, contentDir: 'docs/_drafts' }),
		/No Markdown content pages/
	);
});

test('invalid or incomplete visibility metadata never becomes public, even in a draft preview', async (t) => {
	const options = await fixture(t, { 'index.md': '# Safe' });
	const file = path.join(options.rootDir, 'docs/choice.markdown');
	const compile = createDocsCompiler({ ...options, includeDrafts: true });
	for (const header of [
		'---\nprivate: "false"\n---',
		'---\nhidden: 0\n---',
		'---\npublished:\n---',
		'---\nprivate: [true]\n---',
		'---\ndraft: true\nhidden: OMIT_VALUE\n---',
		'---\nprivate:true\n---',
		'---\n{private:true}\n---',
		'---\nhidden: false\nHidden: true\n---',
		'---\n"published ": false\n---',
		'---\nprivate: true\nprivate: false\n---',
		'---json\n{"hidden":true,"hidden":false}\n---',
		'---\nprivate: true',
		'---\n  published: false',
		'---json\n{"hidden":true}'
	]) {
		await fs.writeFile(file, header + '\n# OMIT_BODY');
		await assert.rejects(compile([file]), (error) => {
			assert.match(error.message, /^choice\.markdown: .*frontmatter/);
			assert.doesNotMatch(error.message, /OMIT_/);
			return true;
		});
	}
	await fs.writeFile(file, '\uFEFF---\r\nprivate: true\r\n...\r\n# OMIT_BODY');
	assert.equal((await compile([file])).manifest.pages.length, 1);
});

test('private sources stay out of transforms, includes and incremental search and assets', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Start\n\n{{#include note.markdown}}',
		'note.markdown': '# Formerly public\n\n![Photo](photo.png)',
		'photo.png': 'image',
		'../plugins/transform.mjs': `export default { transformMarkdown(text) {
			if (text.includes('OMIT_')) throw Error('private text reached plugin');
			return text.replace('Restricted by plugin', '---\\nhidden: true\\n---\\n# Transformed');
		} };`,
		'custom.md': 'Restricted by plugin'
	});
	const file = path.join(options.rootDir, 'docs/note.markdown');
	const compile = createDocsCompiler({
		...options,
		includeDrafts: true,
		config: { plugins: ['./plugins/transform.mjs'] }
	});
	const first = await compile();
	assert.match(first.html.get('/'), /Formerly public/);
	assert.equal(first.assets.size, 1);
	assert.equal(first.manifest.pages.length, 1);
	for (const flag of ['private: true', 'published: false', 'hidden: true']) {
		await fs.writeFile(file, '---\n' + flag + '\n---\n# OMIT_CONTENT\n\n![Photo](photo.png)');
		const next = await compile([file]);
		assert.match(next.errors.join(), /cannot include excluded Markdown/);
		assert.equal(next.assets.size, 0);
		assert.doesNotMatch(
			JSON.stringify([next.manifest, ...next.html]),
			/Formerly public|OMIT_|Transformed/
		);
	}
});

test('standalone .markdown articles and included excerpts remain distinct across live edits', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Start\n\n{{#include a/topic.markdown:1}}',
		'a/topic.markdown': '# Heading\n\nOutside selected excerpt',
		'manual/index.markdown': '# Manual\n\n[Next](Next.MARKDOWN) [Clean](Next)',
		'manual/Next.markdown': '# Next\n\n[Up](index.markdown)'
	});
	const compile = createDocsCompiler(options);
	const first = await compile();
	assert.deepEqual([...first.errors, ...first.warnings], []);
	assert.equal(first.manifest.pages.length, 3);
	assert.doesNotMatch(JSON.stringify([first.manifest, ...first.html]), /Outside selected excerpt/);
	assert.equal(
		first.html.get('/content/manual').match(/href="\/manual\/content\/manual\/next"/g).length,
		2
	);
	const index = path.join(options.rootDir, 'docs/index.md');
	await fs.writeFile(index, '# Start\n\n[Topic](a/topic.markdown)');
	const next = await compile([index]);
	assert.equal(next.manifest.pages.length, 4);
	assert.match(next.html.get('/content/a/topic'), /Outside selected excerpt/);
	await fs.writeFile(index, '# Start\n\n{{#include a/topic.markdown:1}}');
	assert.deepEqual((await compile([index])).html, first.html);
});

test('a different spelling of an included excerpt never exposes the whole file', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Start\n\n{{#include a/TOPIC.markdown:1}}',
		'a/topic.markdown': 'Public excerpt\n\nOMIT_REMAINDER'
	});
	const file = path.join(options.rootDir, 'docs/a/topic.markdown');
	const compile = createDocsCompiler(options);
	const first = await compile();
	assert.equal(first.manifest.pages.length, 1);
	assert.doesNotMatch(JSON.stringify([first.manifest, ...first.html]), /OMIT_REMAINDER/);
	if (first.warnings.length) {
		// Case-sensitive disks cannot resolve the reference.
		assert.match(first.warnings.join(), /missing or unsafe include/);
	} else {
		assert.match(first.html.get('/'), /Public excerpt/);
	}
	await fs.writeFile(file, '---\nprivate: true\n---\nOMIT_PRIVATE');
	const next = await compile([file]);
	assert.doesNotMatch(JSON.stringify([next.manifest, ...next.html]), /Public excerpt|OMIT_/);
});

test('review suggestions stay in the edition and leave generated sections to import', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Start',
			'[Install](old/install.md) [Hints](old/tips.md)',
			'[Example](examples/index.md#modal)',
			'[Read more](language.md#further-reading)'
		].join('\n\n'),
		'examples/index.md':
			'---\ntitle: Examples\n---\n<ClientOnly>\n  <ExampleRepl />\n</ClientOnly>',
		'language.md': '---\nfurther_reading: [https://example.com/learn]\n---\n# Language',
		'guide/install.md': '# Install',
		'fr/install.md': '# Installation',
		'fr/tips.md': '# Tips'
	});
	const { evidence, hooks } = collectReferences();
	const result = await compileDocs({
		...options,
		config: { locales: ['en', 'fr'] },
		preview: true,
		...hooks
	});
	const links = individualLinks(
		path.join(options.rootDir, 'docs'),
		{ ...result, ...evidence },
		sourceAnchors(evidence)
	);
	assert.deepEqual(
		links.filter((link) => link.suggestion).map((link) => link.suggestion.to),
		['/content/guide/install']
	);
	assert.equal(links.filter((link) => link.action?.includes('generatedRepairs')).length, 2);
	const report = reviewHtml(result.unresolved, '/manual', 'Docs', [], links);
	assert.match(report, /inspect generatedRepairs/);
	assert.doesNotMatch(report, /Use page without section|\/fr\//);
	assert.match(report, /href="\/manual\/content\/guide\/install"/);
});

test('one website file can repair separate image and download references with distinct conflicts', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Manual\n\n![Logo](old/logo.svg) [Download](old/logo.svg) ![Current](assets/logo.svg)',
		'assets/logo.svg': '<svg/>'
	});
	const { evidence, hooks } = collectReferences();
	const result = await compileDocs({ ...options, preview: true, ...hooks });
	const links = individualLinks(
		path.join(options.rootDir, 'docs'),
		{ ...result, ...evidence },
		sourceAnchors(evidence),
		''
	);
	const image = links.find((l) => l.kind === 'image');
	const download = links.find((l) => l.kind === 'link');
	const report = reviewHtml(result.unresolved, '/manual', 'Docs', [], links, {
		websites: links,
		options: [
			{
				id: 'mapping-123',
				setting: 'externalLinks',
				from: 'old/*',
				to: 'https://docs.example.org/old/',
				source: 'index.md',
				occurrences: 1,
				evidence: 'Example',
				links: [['index.md', 'old/logo.svg']]
			}
		]
	});
	assert.match(report, /Review 1 website destination/);
	assert.match(report, /data-asset="image"/);
	assert.match(report, /Embed image/);
	assert.match(report, /Link to file/);
	assert.ok(
		report.includes('value="' + image.website.id + '" data-conflicts="' + image.suggestion.id + '"')
	);
	assert.ok(report.includes('value="' + download.website.id + '" data-conflicts="mapping-123"'));
	assert.doesNotMatch(report, /<img\b|id="website-bulk"/i);
});

test('website folders count distinct paths and collapse redundant parent folders', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'[A](api/sdk/a#open) [B](api/sdk/a#close) [C](api/sdk/b/) [D](api/sdk/b/)',
			'[Other](api-v2/ref) [Legacy](../client.html) [One](one) [Two](two)',
			'![Logo](images/logo.svg) [File](images/download.pdf)'
		].join('\n\n')
	});
	const { evidence, hooks } = collectReferences();
	const result = await compileDocs({ ...options, preview: true, ...hooks });
	const websites = individualLinks(
		path.join(options.rootDir, 'docs'),
		{ ...result, ...evidence },
		sourceAnchors(evidence),
		''
	).filter((link) => link.website);
	const report = reviewHtml(result.unresolved, '/manual', 'Docs', [], [], { websites });
	const folders = findOne(
		(node) => node.attribs.id === 'website-folder',
		parseDocument(report).children
	);
	assert.deepEqual(
		findAll((node) => node.name === 'option', folders.children)
			.map((option) => [option.attribs.value, innerText(option)])
			.sort(),
		[
			['', 'All paths'],
			['/', 'Root files only · 2 paths'],
			['api/sdk/', 'api/sdk/ · 2 paths'],
			['images/', 'images/ · 2 paths']
		]
	);
	assert.match(report, /data-uses="2"/);
	assert.match(report, /id="website-approve"[^>]+disabled/);
	assert.doesNotMatch(report, /<img\b/i);
});

function reviewControls() {
	function field(value) {
		return {
			value,
			defaultValue: value,
			setAttribute() {},
			addEventListener(event, fn) {
				this[event] = fn;
			}
		};
	}
	const handlers = {};
	const listen = (event, fn) => {
		handlers[event] = fn;
	};
	const controls = {
		button: { addEventListener: listen },
		select: { addEventListener: listen },
		output: {}
	};
	const items = ['warning', 'error'].map((severity, i) => ({
		value: '1234567890123456789' + i,
		checked: false,
		classList: { contains: (name) => name === severity }
	}));
	const section = { querySelectorAll: () => items };
	const result = {};
	const anchor = {
		click() {
			result.downloaded = JSON.parse(anchor.href);
		}
	};
	const command = {
		textContent: 'npx mark-static import ./docs --review-file mark-static-repairs.json --dry-run'
	};
	const elements = {
		'#selection': { querySelector: (key) => controls[key] },
		'#check-selection': field(),
		'#review-steps': {},
		'#local-save': {},
		'#review-command': command,
		'#copy-review': field()
	};
	const document = {
		querySelector: (key) => elements[key],
		querySelectorAll: (key) => (key === 'section' ? [section] : items),
		documentElement: { classList: { add() {} } },
		addEventListener: listen,
		createElement: () => anchor
	};
	const window = {
		addEventListener: listen,
		Blob: class {
			constructor([json]) {
				this.json = json;
			}
		},
		URL: { createObjectURL: (blob) => blob.json },
		navigator: {
			clipboard: {
				writeText(text) {
					result.clipboard = text;
				}
			}
		},
		clearTimeout() {},
		setTimeout() {}
	};
	// Filter and checkbox changes have separate handlers.
	controls.select.addEventListener = (_, fn) => {
		handlers.filter = fn;
	};
	return { controls, handlers, elements, items, command, field, anchor, document, window, result };
}

test('the review download keeps compatible selections across filters and clears edited destinations', async () => {
	const { bindReview } = await import('../src/lib/review-selection.js');
	const { controls, handlers, elements, items, command, field, anchor, document, window, result } =
		reviewControls();
	bindReview(document, window);
	assert.ok(controls.button.disabled);
	assert.equal(elements['#check-selection'].hidden, true);
	handlers.click();
	assert.equal(result.downloaded, undefined);
	items[0].checked = true;
	handlers.change();
	assert.equal(controls.button.disabled, false);
	assert.equal(elements['#check-selection'].hidden, false);
	elements['#check-selection'].click();
	assert.equal(elements['#review-steps'].open, true);
	await elements['#copy-review'].click();
	assert.equal(result.clipboard, command.textContent);
	assert.doesNotMatch(result.clipboard, /--website|--verify-website|--write/);
	assert.equal(controls.output.textContent, '1 selected');
	controls.select.value = 'error';
	handlers.filter();
	assert.ok(items[0].hidden);
	assert.equal(items[1].hidden, false);
	handlers.click();
	assert.equal(anchor.download, 'mark-static-repairs.json');
	assert.deepEqual(result.downloaded, { version: 1, repairs: [items[0].value] });

	const project = {
		value: 'mapping-01234567890123456789',
		dataset: { covers: items[0].value },
		classList: { contains: (name) => name === 'project' }
	};
	items.push(project);
	bindReview(document, window);
	assert.equal(project.disabled, true);
	items[0].checked = false;
	handlers.change();
	assert.equal(project.disabled, false);
	project.checked = true;
	handlers.change();
	assert.equal(items[0].disabled, true);
	handlers.click();
	assert.deepEqual(result.downloaded, { version: 2, repairs: [], recovery: [project.value] });
	items[1].checked = true;
	handlers.change();
	controls.select.value = 'project';
	handlers.filter();
	assert.ok(items[1].hidden);
	assert.equal(project.hidden, false);
	assert.equal(controls.output.textContent, '2 selected');
	handlers.click();
	assert.deepEqual(result.downloaded, {
		version: 2,
		repairs: [items[1].value],
		recovery: [project.value]
	});
	// Reuse the same download control with a third-party website selected
	// alongside the existing local and project choices.
	const base = field('');
	const path = field('news/feed.xml');
	const preview = {
		removeAttribute(name) {
			delete this[name];
		}
	};
	const groupButton = field();
	const websiteChoices = [items[0], project, null].map((conflict, i) => ({
		value: 'abcdef1234567890123' + i,
		dataset: { conflicts: conflict?.value ?? '' }
	}));
	const group = {
		querySelector: (key) =>
			({ 'input[type="text"]': path, 'button:not(.exclude)': groupButton, a: preview, span: {} })[
				key
			],
		querySelectorAll: () => websiteChoices
	};
	const list = { querySelectorAll: () => [group] };
	const panel = {
		querySelector: (key) => ({ '#website-base': base, details: list, 'p[role="alert"]': {} })[key]
	};
	const online = {};
	const verify = {};
	const scope = {};
	Object.assign(elements, {
		'#website': panel,
		'#website-command': online,
		'#verify-command': verify,
		'#website-scope': scope,
		'#copy-verify': field()
	});
	bindReview(document, window);
	assert.equal(list.hidden, true);
	base.value = 'https://docs.example.org/v1';
	base.input();
	assert.equal(list.hidden, false);
	assert.equal(preview.href, 'https://docs.example.org/v1/news/feed.xml');
	assert.ok(websiteChoices[1].disabled);
	groupButton.click();
	assert.equal(controls.output.textContent, '4 selected · 1 URL to verify');
	assert.equal(online.hidden, false);
	assert.equal(elements['#local-save'].hidden, true);
	assert.match(scope.textContent, /1 unverified website destination · 1 batch of up to 32/);
	await elements['#copy-verify'].click();
	assert.equal(result.clipboard, command.textContent + ' --verify-website');
	assert.match(
		result.clipboard,
		/--dry-run --website https:\/\/docs.example.org\/v1\/ --verify-website$/
	);
	await elements['#copy-review'].click();
	assert.doesNotMatch(result.clipboard, /--verify-website|--write/);
	handlers.click();
	assert.deepEqual(result.downloaded, {
		version: 3,
		repairs: [items[1].value],
		recovery: [project.value],
		website: {
			base: base.value + '/',
			links: [{ id: websiteChoices[0].value }, { id: websiteChoices[2].value }]
		}
	});
	assert.match(command.textContent, /--website https:\/\/docs.example.org\/v1\//);
	path.value = '//other.example.org';
	path.input();
	assert.equal(preview.href, undefined);
	assert.ok(groupButton.disabled);
	assert.equal(controls.output.textContent, '2 selected');
	assert.doesNotMatch(command.textContent, /--website/);
	assert.equal(online.hidden, true);
	assert.equal(elements['#local-save'].hidden, false);
	assert.equal(verify.textContent, '');
	assert.equal(scope.textContent, '');
	project.checked = false;
	handlers.change();
	path.value = 'new#section';
	path.input();
	groupButton.click();
	assert.ok(project.disabled);
	assert.ok(items[0].disabled);
	controls.select.value = 'error';
	handlers.filter();
	assert.ok(panel.hidden);
	assert.equal(online.hidden, false);
	assert.match(verify.textContent, /--verify-website$/);
	handlers.click();
	assert.deepEqual(
		result.downloaded.website.links,
		websiteChoices.map(({ value }) => ({ id: value, path: path.value }))
	);
	groupButton.click();
	assert.equal(items[0].disabled, false);
	groupButton.click();
	base.value = 'https://example.org/';
	base.input();
	assert.equal(controls.output.textContent, '1 selected');
	assert.equal(websiteChoices[0].checked, false);
	assert.equal(online.hidden, true);
	assert.doesNotMatch(command.textContent, /docs.example.org/);
	handlers.click();
	assert.equal(result.downloaded.version, 2);

	path.dataset = { asset: 'image' };
	path.defaultValue = 'images/demo.gif';
	for (const value of ['book.pdf', 'guide#icon', 'demo.gif#frag', 'demo.gif?token=x']) {
		path.value = value;
		path.input();
		assert.ok(groupButton.disabled);
		assert.equal(preview.href, undefined);
	}
	path.value = 'media/demo.webp';
	path.input();
	assert.equal(preview.href, base.value + path.value);
	groupButton.click();
	handlers.click();
	assert.deepEqual(
		result.downloaded.website.links,
		websiteChoices.map(({ value }) => ({ id: value, path: path.value }))
	);
});

test('bulk website approval preserves exceptions, local repairs and manual choices across scopes', async () => {
	const { bindReview } = await import('../src/lib/review-selection.js');
	const { handlers, elements, items, field, document, window, result } = reviewControls();
	const base = field('https://docs.example.org/guide/');
	const folder = field('');
	const minimum = Object.assign(field('1'), { validity: { valid: true } });
	const find = field('');
	const exceptions = field();
	const counts = {},
		samples = {};
	const approve = field(),
		clear = field();
	const groups = [];
	let id = 0;
	function group(name, ...conflicts) {
		const path = field(name);
		const all = conflicts.length > 1 ? field() : undefined;
		const exclude = field();
		const choices = conflicts.map((other) =>
			Object.assign(field(String(++id).padStart(20, '0')), {
				dataset: { conflicts: other?.value ?? '' }
			})
		);
		const item = {
			path,
			all,
			exclude,
			choices,
			querySelector: (key) =>
				({
					'input[type="text"]': path,
					'button:not(.exclude)': all,
					'.exclude': exclude,
					a: { removeAttribute() {} },
					span: {}
				})[key],
			querySelectorAll: () => choices
		};
		groups.push(item);
		return item;
	}
	const project = { value: 'mapping-01234567890123456789', dataset: { covers: '' }, checked: true };
	items.push(project);
	items[0].checked = true;
	const first = group('api/ref/a#open', null, null, items[0], project);
	first.choices[0].dataset.uses = '3';
	const second = group('api/ref/a#close', null);
	const third = group('api/ref/b', null, null);
	const other = group('api/image.svg', null);
	other.path.dataset = { asset: 'image' };
	const edited = group('api/old', null);
	const sibling = group('api-v2/other', null);
	group('API/ref/c', null);
	group('', null);
	const root = group('logo.svg', null);
	const inputs = {
		'#website-base': base,
		details: { querySelectorAll: () => groups },
		'p[role="alert"]': {},
		'#website-folder': folder,
		'#website-min': minimum,
		'#website-find': find,
		'#website-exceptions': exceptions,
		'#website-counts': counts,
		'#website-samples': samples,
		'#website-approve': approve,
		'#website-clear': clear
	};
	elements['#website'] = { querySelector: (key) => inputs[key], ownerDocument: document };
	bindReview(document, window);
	function toggle(choice) {
		choice.checked = !choice.checked;
		choice.change();
		handlers.change();
	}
	function download(...choices) {
		handlers.click();
		assert.deepEqual(result.downloaded, {
			version: 3,
			repairs: [items[0].value],
			recovery: [project.value],
			website: { base: base.value, links: choices.map(({ value }) => ({ id: value })) }
		});
	}
	assert.ok(approve.disabled);
	folder.value = 'api/ref/';
	handlers.change();
	assert.match(counts.textContent, /2 covered by local or project repairs/);
	assert.match(samples.textContent, /5 sources to approve · 2 URLs · 1 verification batch/);
	assert.ok(samples.textContent.includes(base.value + 'api/ref/a#open'));
	assert.ok(other.hidden && sibling.hidden);
	second.exclude.click();
	assert.equal(second.exclude.textContent, 'Allow bulk approval');
	minimum.value = '5';
	minimum.input();
	assert.ok(approve.disabled);
	minimum.value = '4';
	minimum.input();
	approve.click();
	download(...first.choices.slice(0, 2));
	toggle(first.choices[1]);
	minimum.value = '1';
	minimum.input();
	approve.click();
	download(first.choices[0], ...third.choices);
	second.exclude.click();
	assert.ok(!second.choices[0].checked);
	approve.click();
	third.all.click();
	download(first.choices[0], ...second.choices);
	exceptions.checked = true;
	handlers.change();
	assert.ok(approve.disabled && clear.disabled && second.hidden);
	assert.match(counts.textContent, /3 excluded/);
	exceptions.checked = false;
	folder.value = 'api/';
	edited.path.value = 'api/replacement';
	edited.path.input();
	approve.click();
	download(first.choices[0], ...second.choices, ...other.choices);
	assert.ok(approve.disabled);
	find.value = base.value + 'api/ref/b';
	find.input();
	assert.ok(!third.hidden && first.hidden);
	third.all.click();
	find.value = '';
	find.input();
	clear.click();
	download(...third.choices);
	approve.click();
	download(first.choices[0], ...second.choices, ...third.choices, ...other.choices);
	other.path.value = 'api/file.pdf';
	other.path.input();
	assert.ok(other.choices[0].disabled);
	folder.value = '/';
	handlers.change();
	approve.click();
	download(first.choices[0], ...second.choices, ...third.choices, ...root.choices);
	base.value = 'https://other.example.org/';
	base.input();
	assert.equal(folder.value, '');
	assert.ok(approve.disabled);
	handlers.click();
	assert.equal(result.downloaded.version, 2);
	assert.equal(first.choices[1].dataset.excluded, undefined);
});

test('automatic repairs track changed targets without reparsing or rerendering unchanged pages', async (t) => {
	const signature = '## client.send(body: string) {#send-body}';
	const options = await fixture(t, {
		'index.md': '# Manual\n\n[client.send()](api.md?mode=x#send)',
		'api.md': 'Client\n\n' + signature,
		'other.md': '# Unrelated'
	});
	const api = path.join(options.rootDir, 'docs/api.md');
	const diagnostics = [];
	const compile = createDocsCompiler({
		...options,
		autoRepair: { projectRoot: options.rootDir },
		preview: true,
		onDiagnostic: (issue) => diagnostics.push(issue)
	});
	const first = await compile();
	assert.deepEqual(first.repairs, {
		fallbackTitles: { 'api.md': 'Api' },
		fragmentAliases: { 'api.md#send': '#send-body' }
	});
	assert.deepEqual(diagnostics, []);
	assert.equal(first.manifest.pages.find((page) => page.route === '/content/api').title, 'Api');
	assert.match(first.html.get('/'), /href="\/manual\/content\/api\?mode=x#send-body"/);
	assert.deepEqual(first.stats, { parsed: 3, rendered: 3 });
	const unchanged = await compile();
	assert.deepEqual(unchanged.repairs, first.repairs);
	assert.deepEqual(unchanged.stats, { parsed: 0, rendered: 0 });

	await fs.writeFile(
		api,
		'# Client\n\n' + signature + '\n\n## client.send(data: number) {#number}'
	);
	const ambiguous = await compile([api]);
	assert.deepEqual(ambiguous.repairs, {});
	assert.deepEqual(ambiguous.stats, { parsed: 1, rendered: 2 });
	assert.equal(ambiguous.errors.length, 1);
	assert.equal(diagnostics.length, 1);
	assert.match(ambiguous.html.get('/'), /data-ms-unresolved="link"/);
	await fs.writeFile(api, '# Client\n\n' + signature + '\n\n## Send');
	const restored = await compile([api]);
	assert.deepEqual(restored.repairs, {});
	assert.deepEqual(restored.errors, []);
	assert.match(restored.html.get('/'), /href="\/manual\/content\/api\?mode=x#send"/);
	assert.equal(restored.unresolved.size, 0);
});

test('automatic repairs leave ambiguous, protected and unconfirmed destinations unresolved', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'[Guide](/guide) [Draft](/hidden) [Ambiguous](/many) [Typo](gude.md)',
			'[One](/v3/guide) [Two](/v3/other) [Site](https://example.com/guide)',
			'![Chart](/chart.png) ![Unsafe](/.hidden/../safe.png) ![Vector](/vector.svg)',
			'[Demo](/example/demo.html) [Relative](example/demo.html) [Encoded](/example%2Ftest.html)'
		].join('\n\n'),
		'guide.md': '---\nredirect_from: /many\n---\n# Guide',
		'other.md': '---\nredirect_from: [/guide, /many, /hidden]\n---\n# Other',
		'hidden.md': '---\ndraft: true\nredirect_from: /v3/guide\n---\n# Hidden',
		'../website/static/chart.png': 'one',
		'../public/chart.png': 'two',
		'../public/safe.png': 'three',
		'../public/vector.svg': '<svg/>',
		'../example/demo.html': 'demo',
		'../example/test.html': 'test'
	});
	const result = await compileDocs({
		...options,
		config: { site: { repositoryPath: 'docs', repositoryUrl: 'https://github.com/acme/manual' } },
		autoRepair: { projectRoot: options.rootDir, repositoryRoot: options.rootDir }
	});
	assert.deepEqual(result.repairs, {});
	assert.match(result.html.get('/'), /href="\/manual\/content\/guide">Guide/);
	assert.match(result.html.get('/'), /href="https:\/\/example.com\/guide"/);
	assert.doesNotMatch(result.html.get('/'), /github\.com/);
	assert.equal(result.errors.length, 11);
	assert.equal(result.assets.size, 0);
});

test('checkout links only recover literal root project documents while local articles take priority', async (t) => {
	const options = await fixture(t, {
		'index.md': '--8<-- "CONTRIBUTING.md"',
		'SECURITY.md': '---\ndraft: true\n---\n# Hidden',
		'../CONTRIBUTING.md':
			'# Contribute\n\n[Changes](/CHANGELOG.md#v1) [Relative](CHANGELOG.md) [Draft](/SECURITY.md) [Other](/internal.md) [Unsafe](/private/../CHANGELOG.md)',
		'../CHANGELOG.md': '# Releases',
		'../SECURITY.md': '# Security',
		'../internal.md': '# Internal'
	});
	const compile = createDocsCompiler({
		...options,
		config: {
			site: { repositoryPath: 'docs', repositoryUrl: 'https://github.com/acme/manual' },
			repositoryIncludes: { dir: '..', files: ['CONTRIBUTING.md'] }
		},
		autoRepair: { projectRoot: options.rootDir, repositoryRoot: options.rootDir }
	});
	const first = await compile();
	assert.equal(first.errors.length, 4);
	assert.deepEqual(first.repairs.linkRepairs, [
		{
			source: 'index.md',
			kind: 'link',
			from: '/CHANGELOG.md#v1',
			to: 'https://github.com/acme/manual/blob/HEAD/CHANGELOG.md#v1'
		}
	]);
	assert.equal(first.assets.size, 0);
	const local = path.join(options.rootDir, 'docs/CHANGELOG.md');
	await fs.writeFile(local, '# Releases\n\n## V1');
	const next = await compile([local]);
	assert.equal(next.repairs.linkRepairs, undefined);
	assert.match(next.html.get('/'), /href="\/manual\/content\/changelog#v1">Changes/);
});

test('VuePress sibling resources stay literal, inert and inside the designated folders', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'@[code](@snippets/example.nu)',
			'```md\n@[code](@snippets/unused.sh)\n```',
			'![Local](../assets/local.png) ![Plot](../assets/plot.png?v=2#view)',
			'![Vector](../assets/unsafe.svg) ![Linked](../assets/link.png)',
			'![Hidden](../assets/private/../plot.png) ![Nested](../assets/sub/plot.png)',
			'[Download](../assets/plot.png) ![Absolute](/assets/plot.png)',
			'@[code](@snippets/../secret.sh)',
			'@[code](@snippets/sub/hidden.sh)'
		].join('\n\n'),
		'assets/local.png': 'local',
		'../assets/local.png': 'other',
		'../assets/plot.png': 'chart',
		'../assets/unsafe.svg': '<svg/>',
		'../assets/sub/.git': 'gitdir: ../other',
		'../assets/sub/plot.png': 'private',
		'../snippets/example.nu': 'print "<script>literal</script>"',
		'../snippets/unused.sh': 'private',
		'../snippets/sub/.git': 'gitdir: ../other',
		'../snippets/sub/hidden.sh': 'private',
		'secret.sh': 'private'
	});
	const root = options.rootDir;
	await fs.symlink(path.join(root, 'assets/plot.png'), path.join(root, 'assets/link.png'));
	const compiled = await compileDocs({
		...options,
		config: { includeRoots: { '@snippets': '../snippets' }, siblingAssets: '../assets' }
	});
	assert.deepEqual([...compiled.companionFiles], [path.join(root, 'snippets/example.nu')]);
	assert.equal(compiled.assets.get('assets/local.png'), path.join(root, 'docs/assets/local.png'));
	assert.equal(compiled.assets.get('assets/plot.png'), path.join(root, 'assets/plot.png'));
	assert.equal(compiled.assets.size, 2);
	const html = compiled.html.get('/');
	assert.match(html, /&lt;script&gt;literal/);
	assert.doesNotMatch(html, /<script>|>private</);
	assert.match(html, /unused\.sh/);
	assert.match(html, /src="\/manual\/content\/assets\/plot\.png\?v=2#view"/);
	assert.equal(compiled.errors.length, 7, compiled.errors.join('\n'));
	assert.match(compiled.warnings.join(' '), /missing or unsafe include/);
});

test('sibling media stays inside its root and resolves only literal raster image references', async (t) => {
	const blocked = [
		'![Path](../../media/sub/../plot.png)',
		'![Encoded](../../media/sub%2Fplot.png)',
		'![Traversal](../../../media/plot.png)',
		'![Alias](../../%6Dedia/plot.png)',
		'![Hidden](../../media/.private/plot.png)',
		'![Nested](../../media/nested/plot.png)',
		'![Link](../../media/link.png)',
		'![Linked folder](../../media/linked/plot.png)',
		'![Vector](../../media/plot.svg)',
		'![Audio](../../media/clip.wav)',
		'[Download](../../media/plot.png)',
		'![Absolute](/media/plot.png)'
	];
	const options = await fixture(t, {
		'guide/start.md': [
			'# Start',
			'![Local](../../media/local.png)',
			'![Chart](../../media/sub/my%20chart.png?size=2#view)',
			...blocked
		].join('\n\n'),
		'media/local.png': 'local',
		'../media/local.png': 'shadow',
		'../media/plot.png': 'plot',
		'../media/sub/plot.png': 'sub',
		'../media/sub/my chart.png': 'chart',
		'../media/.private/plot.png': 'hidden',
		'../media/nested/.git': 'gitdir: ../other',
		'../media/nested/plot.png': 'private',
		'../media/plot.svg': '<svg/>',
		'../media/clip.wav': 'audio',
		'../outside/plot.png': 'outside'
	});
	const root = options.rootDir;
	await fs.symlink('../outside/plot.png', path.join(root, 'media/link.png'));
	await fs.symlink('../outside', path.join(root, 'media/linked'));
	const config = { siblingMedia: { dir: '../media' } };
	const project = { source: path.join(root, 'docs'), projectRoot: root };
	const result = await compileDocs({ ...options, config, importProject: project });
	assert.equal(result.errors.length, blocked.length, result.errors.join('\n'));
	assert.deepEqual(
		[...result.siblingImages],
		[['media/sub/my chart.png', path.join(root, 'media/sub/my chart.png')]]
	);
	assert.equal(result.assets.get('media/local.png'), path.join(root, 'docs/media/local.png'));
	assert.equal(result.assets.size, 2);
	assert.match(
		result.html.get('/content/guide/start'),
		/src="\/manual\/content\/media\/sub\/my%20chart\.png\?size=2#view"/
	);
	await assert.rejects(compileDocs({ ...options, config }), /siblingMedia/);
	config.siblingMedia.files = ['../outside/plot.png'];
	await assert.rejects(compileDocs({ ...options, config }), /siblingMedia/);
	config.siblingMedia.files = ['sub/my chart.png'];
	await fs.rename(path.join(root, 'media'), path.join(root, 'moved'));
	await fs.symlink('moved', path.join(root, 'media'));
	await assert.rejects(compileDocs({ ...options, config }), /without symlinks/);
});

test('automatic sibling links refresh when anchors, drafts and local pages change', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Start\n\n[See](/reference/guide#install) [Second](../reference/guide.md#install)',
		'../reference/guide.md': '# Guide\n\n## Install'
	});
	const config = {
		site: { repositoryPath: 'docs', repositoryUrl: 'https://github.com/acme/docs' }
	};
	const watched = new Set();
	const compile = createDocsCompiler({
		...options,
		config,
		autoRepair: { projectRoot: options.rootDir, repositoryRoot: options.rootDir },
		watchImage: (name) => watched.add(name)
	});
	const guide = path.join(options.rootDir, 'reference/guide.md');
	const first = await compile();
	assert.equal(first.repairs.linkRepairs.length, 2);
	assert.deepEqual(first.errors, []);
	assert.ok(watched.has(guide));
	assert.match(first.html.get('/'), /blob\/HEAD\/reference\/guide.md#install/);
	await fs.writeFile(guide, '# Guide\n\n## Uninstall');
	assert.equal((await compile([guide])).errors.length, 2);
	for (const flag of ['draft: true', 'hidden: true', 'private: true', 'published: false']) {
		await fs.writeFile(guide, '---\n' + flag + '\n---\n# Install');
		assert.equal((await compile([guide])).errors.length, 2);
	}
	await fs.writeFile(guide, '# Install');
	const local = path.join(options.rootDir, 'docs/reference/guide.md');
	await fs.mkdir(path.dirname(local));
	await fs.writeFile(local, '# Install');
	const restored = await compile([path.dirname(local), local, guide]);
	assert.deepEqual(restored.errors, []);
	assert.match(restored.html.get('/'), /href="\/manual\/content\/reference\/guide#install"/);
	assert.equal(restored.repairs.linkRepairs.length, 1);
});

test('sibling discovery rejects unsafe paths, drafts, nested checkouts and competing landings', async (t) => {
	const bad = [
		'/manual/hidden.md',
		'/manual/partial',
		'/manual/either',
		'/manual/both/',
		'/manual/gone.md',
		'/manual/bad.md',
		'/manual/linked.md',
		'/sub/docs/page.md',
		'/manual%2Fpublic.md',
		'/manual/sub/../public.md',
		'/manual/.hidden.md',
		'/manual/public.md#missing',
		'/manual/home.md#hello',
		'/manual/draft.md',
		'/manual/other.md',
		'../manual/missing.md',
		'../manual/sub/../public.md',
		'../manual/hidden.md',
		'/internal',
		'/internal.md'
	];
	const options = await fixture(t, {
		'index.md': '# Start\n\n' + bad.map((url) => '[Target](' + url + ')').join(' '),
		'../manual/public.md': '# Public',
		'../manual/home.md': '---\nlayout: home\nhero:\n  name: Hello\n---\n',
		'../manual/hidden.md': '---\ndraft: true\n---\n# Draft',
		'../manual/bad.md': '---\ninvalid: [\n---\n# Invalid',
		'../manual/.hidden.md': '# Hidden',
		'../manual/partial.md': '# A',
		'../manual/partial.mdx': '# B',
		'../manual/either.md': '# A',
		'../manual/either/index.md': '# B',
		'../manual/both/README.md': '# A',
		'../manual/both/index.md': '# B',
		'../sub/.git': 'gitdir: ../other',
		'../sub/docs/page.md': '# Nested',
		'manual/draft.md': '---\ndraft: true\n---\n# Draft',
		'../manual/draft.md': '# Remote',
		'../manual/other.md': '# Linked',
		'../internal.md': '# Internal'
	});
	const target = path.join(options.rootDir, 'manual/public.md');
	await fs.symlink(target, path.join(options.rootDir, 'manual/linked.md'));
	await fs.symlink(target, path.join(options.rootDir, 'docs/manual/other.md'));
	const result = await compileDocs({
		...options,
		config: { site: { repositoryPath: 'docs', repositoryUrl: 'https://github.com/acme/docs' } },
		autoRepair: { projectRoot: options.rootDir, repositoryRoot: options.rootDir }
	});
	assert.deepEqual(result.repairs, {});
	assert.equal(result.errors.length, bad.length, result.errors.join('\n'));
	assert.equal(result.assets.size, 0);
});

test('MyST labels, document roles and automatic captions follow the current edition and live edits', async (t) => {
	const start = [
		'# Start',
		'[See policy](labels/policy) {ref}`labels/policy` :ref:`Details <LABELS/Policy>`',
		'{doc}`./guide/topic` {doc}`Explicit title </guide/topic>`'
	].join('\n\n');
	const topic =
		'# Chapter\n\n(labels/policy)=\n(second)=\n\n## _Right_ place\n\n{ref}`second` {doc}`../index`';
	const options = await fixture(t, {
		'index.md': start,
		'guide/topic.md': topic,
		'fr/index.md': start,
		'fr/guide/topic.md': topic.replace('_Right_ place', 'Détails')
	});
	const compile = createDocsCompiler({ ...options, config: { locales: ['en', 'fr'] } });
	const first = await compile();
	assert.deepEqual([...first.errors, ...first.warnings], []);
	const html = first.html.get('/');
	assert.equal(html.match(/href="\/manual\/content\/guide\/topic#labels\/policy"/g).length, 3);
	assert.match(html, /href="\/manual\/content\/guide\/topic">Chapter<\/a>/);
	assert.match(html, />Explicit title<\/a>/);
	assert.match(first.html.get('/content/guide/topic'), /id="labels-policy"/);
	assert.match(first.html.get('/content/guide/topic'), /id="labels\/policy"/);
	assert.match(first.html.get('/content/guide/topic'), /href="#second">Right place<\/a>/);
	assert.match(
		first.html.get('/content/fr'),
		/href="\/manual\/content\/fr\/guide\/topic#labels\/policy">D&#233;tails/
	);
	assert.match(first.manifest.pages.find((p) => p.route === '/').searchText, /Right place Details/);
	const file = path.join(options.rootDir, 'docs/guide/topic.md');
	await fs.writeFile(file, topic.replace('Chapter', 'Renamed').replace('_Right_', 'New'));
	const second = await compile([file]);
	assert.match(second.html.get('/'), />Renamed<\/a>/);
	assert.match(second.html.get('/'), />New place<\/a>/);
	assert.doesNotMatch(second.html.get('/'), /Right place|data-ms-myst/);
	assert.equal(second.stats.parsed, 1);
	assert.match(second.manifest.pages.find((p) => p.route === '/').searchText, /New place/);
	assert.equal((await compile()).stats.rendered, 0);
});

test('MyST empty links use published document, section and label titles in HTML and search', async (t) => {
	const start = [
		'# Manual',
		'Read [](install.md "Open it"). See [](guide/setup), [](guide:config) or [](#guide:config).',
		'[Custom *label*](guide:config) and [][setup].',
		'Go to [](install.md#TOOLS), <project:install.md#tools> and [](#local).',
		'From the root [](/install.md).',
		'## Local heading {#local}',
		'[setup]: guide:config'
	].join('\n\n');
	const install = [
		'---\nslug: how-to\n---',
		'# Install the CLI',
		'(guide/setup)=\n## Local setup',
		'(guide:config)=\n## Configure **A** & B',
		'## Tools and tips {#tools}',
		'Back to [](index.md) and [](guide:config).'
	].join('\n\n');
	const options = await fixture(t, {
		'index.md': start,
		'install.md': install,
		'fr/index.md': start,
		'fr/install.md': install
			.replace('Install the CLI', 'Installer')
			.replace('Configure', 'Configurer')
	});
	const compile = createDocsCompiler({ ...options, config: { locales: ['en', 'fr'] } });
	const first = await compile();
	assert.deepEqual([...first.errors, ...first.warnings, ...first.contentIssues], []);
	const html = first.html.get('/');
	assert.match(html, /href="\/manual\/content\/how-to" title="Open it">Install the CLI<\/a>/);
	assert.match(html, /href="\/manual\/content\/how-to#guide\/setup">Local setup<\/a>/);
	assert.equal(
		html.match(/href="\/manual\/content\/how-to#guide:config">Configure A &amp; B<\/a>/g).length,
		3
	);
	assert.match(html, />Custom <em>label<\/em><\/a>/);
	assert.equal(html.match(/href="\/manual\/content\/how-to#tools">Tools and tips<\/a>/g).length, 2);
	assert.match(html, /href="#local">Local heading<\/a>/);
	assert.match(first.html.get('/content/how-to'), /href="#guide:config">Configure A &amp; B/);
	assert.match(
		first.html.get('/content/fr'),
		/From the root <a href="\/manual\/content\/fr\/how-to">Installer/
	);
	assert.match(
		first.html.get('/content/fr'),
		/href="\/manual\/content\/fr\/how-to#guide:config">Configurer A/
	);
	assert.match(
		first.manifest.pages.find((p) => p.route === '/').searchText,
		/Read Install the CLI\. See Local setup, Configure A & B/
	);
	const file = path.join(options.rootDir, 'docs/install.md');
	await fs.writeFile(
		file,
		install.replace('Install the CLI', 'Quick start').replace('Configure', 'Set up')
	);
	const refreshed = await compile([file]);
	assert.match(refreshed.html.get('/'), />Quick start<\/a>/);
	assert.match(refreshed.html.get('/'), />Set up A &amp; B<\/a>/);
	assert.doesNotMatch(refreshed.html.get('/'), /Configure|Install the CLI|data-ms-myst/);
	assert.match(refreshed.manifest.pages.find((p) => p.route === '/').searchText, /Set up A & B/);
	assert.equal((await compile()).stats.rendered, 0);
});

test('MyST implicit links keep real local pages, external links, linked images and examples intact', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'[](topic) [](<a file.md>) [](https://example.org/) [Mail](mailto:me@example.com)',
			'[](logo.png) [](other.md#topic-extra)',
			'[![Logo](logo.png)](topic.md) [![More](logo.png)](topic:extra)',
			'`[](topic:fake)` \\[](topic:fake)',
			'```md\n[](topic:fake)\n(topic:fake)=\n```',
			'[]() [](javascript:alert) [unsafe](data:text/html) [](//example.org)',
			'<a data-ms-myst="forged" href="topic.md">Kept</a>'
		].join('\n\n'),
		'topic.md': '# Actual page',
		'a file.md': '# Reading & writing',
		'logo.png': 'logo',
		'other.md': '# Other\n\n(topic)=\n(logo.png)=\n(javascript:alert)=\n(topic:extra)=\n## Extra'
	});
	const result = await compileDocs(options);
	assert.deepEqual(result.errors, []);
	const html = result.html.get('/');
	assert.match(html, /href="\/manual\/content\/topic">Actual page/);
	assert.match(html, />Reading &amp; writing<\/a>/);
	assert.match(html, /rel="noopener noreferrer">https:\/\/example.org\/<\/a>/);
	assert.match(html, /href="mailto:me@example.com">Mail/);
	assert.match(html, /href="\/manual\/content\/logo.png">logo.png<\/a>/);
	assert.match(html, /href="\/manual\/content\/other#topic-extra">Extra<\/a>/);
	assert.match(html, /href="\/manual\/content\/topic"><img /);
	assert.match(html, /href="\/manual\/content\/other#topic:extra"><img /);
	assert.match(html, /<code>\[\]\(topic:fake\)<\/code>/);
	assert.match(html, /href="\/manual\/content\/topic">Kept/);
	assert.deepEqual(result.contentIssues, [
		{ source: 'index.md', kind: 'empty-link', occurrences: 3 }
	]);
	assert.equal(result.warnings.length, 1);
	assert.match(result.warnings[0], /no text or usable destination/);
	assert.doesNotMatch(
		html,
		/data-ms-myst|href="(?:javascript:|data:|\/\/)|href="[^"]*#javascript:|href="[^"]*#topic:fake/
	);
});

test('missing or ambiguous MyST destinations stay readable without bypassing normal link checks', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n[](topic:lost) [](topic:lost) [](topic:twice) [](topic:draft) [](topic:foreign) [](missing.md)',
		'one.md': '# One\n\n(topic:twice)=\n## First',
		'two.md': '# Two\n\n(TOPIC:TWICE)=\n## Second',
		'draft.md': '---\ndraft: true\n---\n(topic:draft)=\n# Draft',
		'fr/index.md': '(topic:foreign)=\n# Another edition'
	});
	const result = await compileDocs({
		...options,
		config: { locales: ['en', 'fr'] },
		preview: true
	});
	assert.equal(result.errors.length, 1);
	assert.match(result.errors[0], /missing.md/);
	const html = result.html.get('/');
	assert.match(html, /<span>topic:lost<\/span>/);
	assert.doesNotMatch(html, /href="[^"]*topic:|Draft|Another edition|>First<|>Second</);
	assert.deepEqual(
		result.contentIssues.filter((i) => i.kind === 'myst-reference').map((i) => i.occurrences),
		[2, 1, 1, 1]
	);
});

test('MyST roles do not link drafts, unsafe targets, duplicate names or another edition', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Start',
			'[Real page](guide) {ref}`guide` {ref}`conflict`',
			'{ref}`genindex` {ref}`genindex` {ref}`secret` {doc}`javascript:alert(1)`',
			'{doc}`../outside` {doc}`/fr/some` {ref}`foreign`',
			'<span data-ms-myst="not-real" id="secret"></span>',
			'```markdown\n(example)=\n{doc}`example`\n```',
			'    (fake)=\n    {ref}`indented`',
			'\\{doc}`escaped` and ``{ref}`literal` ``'
		].join('\n\n'),
		'guide.md': '# Guide',
		'one.md': '# One\n\n(guide)=\n\n## A different target\n\n(conflict)=\n\nhello',
		'two.md': '# Two\n\n(Conflict)=\n\n## Another',
		'hidden.md': '---\ndraft: true\n---\n(secret)=\n# Hidden',
		'fr/some.md': '(foreign)=\n# Other edition'
	});
	const result = await compileDocs({
		...options,
		config: { locales: ['en', 'fr'] },
		preview: true
	});
	assert.deepEqual(result.errors, []);
	const html = result.html.get('/');
	assert.match(html, /href="\/manual\/content\/guide">Real page/);
	assert.match(html, /href="\/manual\/content\/one#guide">A different target/);
	assert.doesNotMatch(
		html,
		/data-ms-myst|href="javascript:|href="[^"]*#conflict|href="[^"]*\/fr\//
	);
	assert.deepEqual(
		result.contentIssues
			.filter((i) => i.kind === 'myst-reference')
			.map((i) => [i.target, i.occurrences]),
		[
			['{ref} conflict', 1],
			['{ref} genindex', 2],
			['{ref} secret', 1],
			['{doc} javascript:alert(1)', 1],
			['{doc} ../outside', 1],
			['{doc} /fr/some', 1],
			['{ref} foreign', 1]
		]
	);
	assert.equal(result.contentIssues.filter((i) => i.kind === 'myst-label').length, 2);
});

test('MyST directives render nested Markdown, named admonitions and code without activating examples', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'::::{admonition} Read **first**\n:class: warning\n:name: message\n\n{doc}`license`\n\n```{note}\nA [link](license.md) in a note\n```\n::::',
			'```{rubric} Further _reading_\n```',
			'~~~{image} logo.png\n:alt: The logo\n:width: 75px\n:target: license.md\n~~~',
			'````{code-block} markdown\n```{include} ../README.md\n```\n````',
			'```{tip}\n---\nname: hint\n---\n\nUse {ref}`Message <message>`.\n```',
			'```markdown\n:::{include} ../README.md\n:::\n```',
			'    ```{program-output} whoami\n    ```'
		].join('\n\n'),
		'logo.png': 'logo',
		'license.md': '# License'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	const html = result.html.get('/');
	assert.match(html, /data-ms-notice="warning"><strong>Read <strong>first/);
	assert.match(html, /data-ms-notice="note"/);
	assert.equal(html.match(/href="\/manual\/content\/license"/g).length, 3);
	assert.match(html, /href="#message">Message/);
	assert.match(html, /id="hint"/);
	assert.match(html, /src="\/manual\/content\/logo.png" alt="The logo" width="75"/);
	assert.match(html, /Further <em>reading/);
	assert.match(html, /program-output/);
	assert.match(result.manifest.pages[0].searchText, /A link in a note/);
});

test('MyST list tables render captions, scoped headers, named targets and nested Markdown', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Topics',
			'See [](guide:options).',
			'::::{list-table} Available **options**',
			':name: guide:options',
			':width: 100%',
			':widths: 1, 3',
			':align: center',
			':header-rows: 1',
			':stub-columns: 1',
			'',
			'*   - Key',
			'    - Details',
			'*   - `theme`',
			'    - See [](theme:settings) or {doc}`theme`.',
			'',
			'      Second paragraph with [a **link**][more] and ![Logo](logo.png).',
			'*   - Tools',
			'    - - First | second',
			'      - Third',
			'*   - Empty',
			'    -',
			'::::',
			'',
			'[more]: theme.md'
		].join('\n'),
		'theme.md': '# Configure\n\n(theme:settings)=\n## Color palette\n\nSee {ref}`guide:options`.',
		'logo.png': 'logo'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	const html = result.html.get('/');
	assert.match(html, /href="#guide:options">Available options<\/a>/);
	assert.match(
		result.html.get('/content/theme'),
		/href="\/manual\/#guide:options">Available options/
	);
	assert.match(
		html,
		/<table data-ms-align="center" width="100%"><caption>Available <strong>options<\/strong><\/caption>/
	);
	assert.match(html, /<colgroup><col width="25%"><col width="75%"><\/colgroup>/);
	assert.match(
		html,
		/<thead><tr><th scope="col">Key<\/th><th scope="col">Details<\/th><\/tr><\/thead>/
	);
	assert.match(html, /<tbody><tr><th scope="row"><code>theme<\/code><\/th><td><p>See /);
	assert.match(html, /href="\/manual\/content\/theme#theme:settings">Color palette/);
	assert.match(
		html,
		/<p>Second paragraph with <a href="\/manual\/content\/theme">a <strong>link<\/strong>/
	);
	assert.match(html, /<img src="\/manual\/content\/logo.png" alt="Logo"/);
	assert.match(html, /<li>First \| second<\/li>/);
	assert.match(html, /<th scope="row">Empty<\/th><td><\/td>/);
	assert.match(
		result.manifest.pages.find((p) => p.route === '/').searchText,
		/Key Details theme See Color palette or Configure\. Second paragraph/
	);
});

test('MyST list tables retain literal code, include checks and missing links inside cells', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Examples',
			'`````{list-table}',
			'---',
			'widths: auto',
			'---',
			'- * ````md',
			'    ```{include} missing.txt',
			'    ```',
			'    [](made:up)',
			'    ````',
			'  * ```{include} partial.markdown',
			'    ```',
			'- * [Bad link](missing.md)',
			'  * <script>alert(1)</script><b onclick="bad()">Safe</b>',
			'`````'
		].join('\n'),
		'partial.markdown': 'Included *text* with [](guide.md).',
		'guide.md': '# A real page'
	});
	const result = await compileDocs({ ...options, preview: true });
	assert.equal(result.errors.length, 1);
	assert.match(result.errors[0], /missing.md/);
	assert.deepEqual(result.warnings, []);
	const html = result.html.get('/');
	assert.match(html, /<table><tbody><tr><td><pre><code class="hljs language-md">/);
	assert.match(html, /missing.txt/);
	assert.match(html, /Included <em>text<\/em> with <a href="\/manual\/content\/guide">A real page/);
	assert.match(html, /data-ms-unresolved="link"/);
	assert.doesNotMatch(html, /<thead>|<script|onclick|alert\(1\)|Include unavailable/);
});

test('malformed MyST list tables stay literal without activating links, includes or labels', async (t) => {
	const invalid = [
		'* - One\n  - Two\n* - ```{include} missing.txt\n    ```',
		'* - [Link](missing.md)\n\nTrailing text',
		'* Only one list level',
		'1. - Ordered',
		':header-rows: 1\n* - Just a header',
		':stub-columns: -1\n* - Text',
		':widths: 10 20\n* - Text',
		':width: 1" onclick="alert(1)\n* - Text',
		':unknown: option\n* - Text'
	];
	const options = await fixture(t, {
		'index.md': [
			'# Bad tables',
			...invalid.map((body) => '````{list-table}\n:name: invalid\n' + body + '\n````'),
			'````md\n```{list-table}\n* - [](missing.md)\n```\n````',
			':::{list-table}\n* - Unfinished'
		].join('\n\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual(result.errors, []);
	assert.deepEqual(result.contentIssues, [
		{
			source: 'index.md',
			kind: 'myst-directive',
			target: 'list-table',
			occurrences: invalid.length + 1
		}
	]);
	assert.doesNotMatch(result.html.get('/'), /<table|<a |id="invalid"|Include unavailable/);
	assert.match(result.html.get('/'), /Trailing text/);
});

test('MyST includes respect selectors, update search and keep literal includes inert', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'```{include} ./partials/page.markdown\n:start-after: BEGIN\n:end-before: END\n```',
			'```{literalinclude} src/main.py\n:language: python\n:lines: 2,4-5\n```',
			':::{include} excerpt.txt\n:literal:\n:start-line: 1\n:end-line: 2\n:::'
		].join('\n\n'),
		'partials/page.markdown':
			'Preamble\nBEGIN\n# Guide\n\n```{include} inner.markdown\n```\nEND\nPrivate epilogue',
		'partials/inner.markdown': '## Welcome\n\nRead {doc}`other`',
		'other.md': '# Installation',
		'src/main.py': 'secret\nprint("ok")\nsecret\n{ref}`fake`\n```{include} private.md',
		'excerpt.txt': 'skip\nverbatim\nskip'
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const html = result.html.get('/');
	assert.equal(result.manifest.pages.find((p) => p.route === '/').title, 'Guide');
	assert.match(html, /href="\/manual\/content\/other">Installation/);
	assert.match(html, /verbatim/);
	assert.doesNotMatch(html, /secret|skip|Private|Preamble/);
	assert.match(
		innerText(parseDocument(html)),
		/print\("ok"\)\n\{ref\}`fake`\n```\{include\} private.md/
	);
	const file = path.join(options.rootDir, 'docs/partials/inner.markdown');
	await fs.writeFile(file, '## Changed\n\nNew information');
	const next = await compile([file]);
	assert.match(next.html.get('/'), /id="changed"/);
	assert.match(next.manifest.pages.find((p) => p.route === '/').searchText, /New information/);
});

test('MyST directives guard file boundaries and report inert or unsupported content', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Start',
			...[
				'../private.md',
				'../../README.md',
				'../readme.md',
				'hidden.markdown',
				'loop.markdown',
				'.env',
				'linked/file.md',
				'nested/file.txt',
				'https://example.com/data.md',
				'../README.md\n:start-after: missing'
			].map((name) => '```{include} ' + name + '\n```'),
			'~~~{literalinclude} binary.py\n~~~',
			'```{include} ../README.md\n:unsupported: option\n```',
			'```{program-output} rm something\n```',
			':::{program-output} echo something\n:::',
			'```{include} ../README.md'
		].join('\n\n'),
		'../README.md': 'secret',
		'../private.md': 'secret',
		'../outside/file.md': 'secret',
		'loop.markdown': ':::{include} loop.markdown\n:::',
		'hidden.markdown': '---\ndraft: true\n---\nsecret',
		'.env': 'secret',
		'nested/.git/config': '',
		'nested/file.txt': 'secret',
		'binary.py': 'secret\0'
	});
	await fs.symlink('../outside', path.join(options.rootDir, 'docs/linked'));
	const result = await compileDocs({
		...options,
		config: { repositoryIncludes: { dir: '..', files: ['README.md'] } }
	});
	assert.match(result.errors.join(), /cannot include a draft/);
	assert.match(result.errors.join(), /unsupported include path/);
	assert.match(result.errors.join(), /circular include/);
	assert.match(result.errors.join(), /invalid include range/);
	assert.match(result.errors.join(), /expected a UTF-8/);
	assert.doesNotMatch(result.html.get('/'), /secret/);
	assert.equal(
		result.contentIssues.find((i) => i.kind === 'myst-directive' && i.target === 'program-output')
			.occurrences,
		2
	);
	assert.equal(
		result.contentIssues.find((i) => i.kind === 'myst-directive' && i.target === 'include')
			.occurrences,
		2
	);
});

test('Sphinx toctrees order nested chapters and contents uses real local headings', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Manual\n\n```{toctree}\n---\ncaption: User guide\nmaxdepth: 2\nincludehidden:\n---\n\nBegin <z/index>\na\nProject <https://example.com>\n```',
		'z/index.md': '# Overview\n\n:::{toctree}\n:hidden:\n\nsecond\nfirst\n/index\n:::',
		'z/first.md':
			'# First\n\n```{contents} Topics\n:local:\n:depth: 1\n```\n\n## An _example_ {#custom}\n\n### Details\n\n## Second topic',
		'z/second.md': '# Second',
		'a.md': '# Appendix'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.deepEqual(
		result.manifest.pages.map((p) => p.title),
		['Manual', 'Overview', 'Second', 'First', 'Appendix']
	);
	assert.deepEqual(
		result.manifest.pages[2].breadcrumb.map((b) => b.title),
		['User guide', 'Begin', 'Second']
	);
	assert.match(result.html.get('/'), /href="\/manual\/content\/z">Begin/);
	assert.match(result.html.get('/'), /href="\/manual\/content\/a">Appendix/);
	assert.match(result.html.get('/'), /href="https:\/\/example.com"/);
	assert.doesNotMatch(result.html.get('/content/z'), /href=|toctree/);
	const contents = result.html.get('/content/z/first');
	assert.match(contents, /<strong>Topics<\/strong>/);
	assert.match(contents, /href="#custom">An example/);
	assert.match(contents, /href="#second-topic"/);
	assert.doesNotMatch(contents, /href="#details"|data-ms-myst/);
});

test('missing Sphinx toctree entries are reported even in hidden trees', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Home\n\n```{toctree}\n:hidden:\n\nmissing\n```\n\n```{toctree}\n:glob:\n\nother/*\n```'
	});
	const result = await compileDocs(options);
	assert.deepEqual(
		result.contentIssues.map((i) => [i.kind, i.target]),
		[
			['myst-reference', '{doc} missing'],
			['myst-directive', 'toctree']
		]
	);
});

test('MyST reports unsupported roles, preserves escaped arguments and keeps cyclic titles stable', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Manual\n\n{py:func}`<script>unsafe()</script>` {py:func}`second`\n\n```markdown\n{py:func}`literal`\n```',
		'a.md': '# A\n\n(left)=\n## See {ref}`right`',
		'b.md': '# B\n\n(right)=\n## See {ref}`left`',
		'c.md': '# C\n\n:::{note}\n:doc:`index`\n:::'
	});
	const compile = createDocsCompiler(options);
	const first = await compile();
	assert.deepEqual(first.contentIssues, [
		{ source: 'index.md', kind: 'myst-role', target: 'py:func', occurrences: 2 }
	]);
	assert.match(first.html.get('/'), /&lt;script&gt;unsafe\(\)&lt;\/script&gt;/);
	assert.match(first.html.get('/content/c'), /href="\/manual\/">Manual/);
	const again = await compile();
	assert.equal(again.stats.rendered, 0);
	assert.equal(first.html.get('/content/a'), again.html.get('/content/a'));
});

test('Sphinx version notices, literal roles, PEP links and MyST tabs preserve nested links and examples', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'```{versionadded} 2.0\nSee {pep}`440` and {file}`config.ini`.{sup}`1`\n```',
			':::{deprecated} 4.0\nUse {doc}`new`.\n:::',
			'```{tab} Unix\nType {kbd}`Ctrl+C`\n```',
			'```{tab} Windows\nSee [setup](new.md)\n```',
			'::::{tab-set}\n:::{tab-item} JS\nOne\n:::\n:::{tab-item} Python\n:selected:\n:sync: py\n\nTwo\n:::\n::::'
		].join('\n\n'),
		'new.md': '# Current release'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const html = result.html.get('/');
	assert.match(html, /Added in version 2\.0/);
	assert.match(html, /Deprecated since version 4\.0/);
	assert.match(html, /href="https:\/\/peps.python.org\/pep-0440\/"/);
	assert.match(html, /<code>config.ini<\/code>\.<sup>1<\/sup>/);
	assert.match(html, /<kbd>Ctrl\+C<\/kbd>/);
	assert.equal(html.match(/data-ms-tabs\b/g).length, 2);
	assert.equal(html.match(/data-ms-panel=/g).length, 4);
	assert.equal(html.match(/href="\/manual\/content\/new"/g).length, 2);
	assert.match(html, /data-ms-panel="py" data-ms-default="true"/);
	assert.match(result.manifest.pages[0].searchText, /Windows/);
});

test('footnotes resolve on the article, preserve links and report missing, duplicate and unused definitions', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Acorn[^tip]',
			'!!! warning "Before you begin"\n\n    WipeMarker will delete existing files.',
			'=== "Linux"\n\n    RunLinuxMarker',
			'=== "Windows"\n\n    RunWindowsMarker[^tip]',
			'[^tip]: TipMarker\n\n    See [more](install.md#quick-start).'
		].join('\n\n'),
		'install.md': '# Installation\n\n## Quick start'
	});
	const compile = createDocsCompiler(options);
	const first = await compile();
	assert.deepEqual([...first.errors, ...first.warnings, ...first.contentIssues], []);
	const html = first.html.get('/');
	assert.match(html, /data-ms-notice="warning"/);
	assert.match(html, /RunLinuxMarker[\s\S]*RunWindowsMarker/);
	assert.match(html, /href="\/manual\/content\/install#quick-start"/);
	assert.equal(html.match(/role="doc-backlink"/g).length, 2);
	assert.equal(first.manifest.pages[0].title, 'Acorn');
	assert.match(first.manifest.pages[0].searchText, /TipMarker/);
	const file = path.join(options.rootDir, 'docs/index.md');
	await fs.writeFile(
		file,
		[
			'# Guide',
			'See[^a][^a][^b][^empty][^?token=SECRET].',
			'[^b]: FirstMarker',
			'[^b]: DuplicateMarker',
			'[^unused]: OrphanMarker',
			'[^empty]: <script>NEVER_RUN()</script>'
		].join('\n\n')
	);
	const next = await compile([file]);
	assert.deepEqual(next.errors, []);
	assert.equal(next.linkWarnings.length, 5);
	assert.deepEqual(
		next.contentIssues.map(({ kind, target, occurrences }) => [kind, target, occurrences]),
		[
			['duplicate-footnote', 'b', 1],
			['missing-footnote', 'a', 2],
			['missing-footnote', undefined, 1],
			['unused-footnote', 'unused', 1],
			['empty-footnote', 'empty', 1]
		]
	);
	assert.doesNotMatch(JSON.stringify([next.contentIssues, next.warnings]), /SECRET|NEVER_RUN/);
	assert.match(next.html.get('/'), /\[\^a\]\[\^a\]/);
	for (const text of ['FirstMarker', 'DuplicateMarker', 'OrphanMarker'])
		assert.ok(next.html.get('/').includes(text));
	assert.doesNotMatch(next.html.get('/'), /TipMarker|NEVER_RUN/);
});

test('shared Markdown merges framework sections before indexing, rendering and live updates', async (t) => {
	const marker = "[//]: # 'Example'";
	const empty = "[//]: # 'Remove'";
	const common = [
		'---',
		'title: Original title',
		'slug: original',
		'---',
		'## React Setup',
		'',
		'React package 5.8',
		'',
		'~~~md',
		marker,
		'Literal marker',
		marker,
		'~~~',
		'',
		marker,
		'',
		'Original code',
		'',
		marker,
		'',
		empty,
		'',
		'Optional text',
		'',
		empty,
		'',
		'[Read](./guide.md#start)',
		'',
		'Try useQuery(options)'
	].join('\n');
	const variant = [
		'---',
		'title: Local title',
		'slug: custom',
		'description: Local description',
		'ref: docs/framework/react/getting-started.md',
		'replace:',
		'  React: Vue',
		"  'useQuery[(]': 'useQuery(() => '",
		"  'package \\d+\\.\\d+': 'package current'",
		'---',
		marker,
		'',
		'~~~ts',
		'React is literal in my example',
		'~~~',
		'',
		marker,
		empty,
		empty,
		'',
		'Extra Vue notes.'
	].join('\r\n');
	const options = await fixture(t, {
		'framework/react/getting-started.md': common,
		'framework/react/guide.md': '---\nslug: how-to\n---\n# Guide\n\n## Start',
		'framework/vue/getting-started.md': variant,
		'framework/vue/other.md': '# Other\n\n[Setup](./getting-started.md#vue-setup)'
	});
	const watched = new Set();
	const compile = createDocsCompiler({
		...options,
		autoRepair: { projectRoot: options.rootDir },
		watchImage: (f) => watched.add(f)
	});
	const result = await compile();
	assert.deepEqual(result.errors, []);
	assert.deepEqual(result.warnings, []);
	const route = '/content/framework/vue/custom';
	const page = result.manifest.pages.find((p) => p.route === route);
	assert.equal(page.title, 'Local title');
	assert.equal(page.description, 'Local description');
	assert.match(page.searchText, /Vue package current/);
	assert.match(page.searchText, /Extra Vue notes/);
	assert.doesNotMatch(page.searchText, /Optional text|Original code/);
	const text = innerText(parseDocument(result.html.get(route)));
	assert.match(text, /React is literal in my example/);
	assert.match(text, /Literal marker/);
	assert.match(text, /useQuery\(\(\) => options\)/);
	assert.match(result.html.get(route), /href="\/manual\/content\/framework\/react\/how-to#start"/);
	const file = path.join(options.rootDir, 'docs/framework/react/getting-started.md');
	assert.ok(watched.has(file));
	assert.deepEqual(result.repairs.sharedMarkdown, {
		'docs/framework/react/getting-started.md': { file: 'framework/react/getting-started.md' }
	});
	const local = path.join(options.rootDir, 'docs/framework/vue/guide.md');
	await fs.writeFile(local, '# Local\n\n## Start');
	await fs.writeFile(file, common.replace('React package', 'Updated React package'));
	const updated = await compile([file, local]);
	assert.match(updated.html.get(route), /Updated Vue package/);
	assert.match(updated.html.get(route), /href="\/manual\/content\/framework\/vue\/guide#start"/);
	const saved = await compileDocs({ ...options, config: result.repairs });
	assert.equal(saved.html.get(route), updated.html.get(route));
	const plain = await compileDocs(options);
	assert.doesNotMatch(plain.html.get(route), /Vue package/);
});

test('shared Markdown exports local source files and images and respects individual repairs', async (t) => {
	const options = await fixture(t, {
		'common/article.markdown': '## Topic\n\n![Plot](./plot.png)\n\n[Guide](./guide)',
		'common/plot.png': 'Shared chart',
		'common/guide.md': '# Guide',
		'custom.md': '# Custom',
		'vue/start.md': '---\ntitle: Local\nref: common/article.markdown\n---\n'
	});
	const site = { ...options, autoRepair: {} };
	const result = await compileDocs(site);
	assert.deepEqual(result.errors, []);
	const route = '/content/vue/start';
	assert.match(result.html.get(route), /src="\/manual\/content\/common\/plot.png"/);
	assert.match(result.html.get(route), /href="\/manual\/content\/common\/guide"/);
	const content = path.join(options.rootDir, 'docs');
	const files = await collectContentFiles(options.rootDir, content, result.repairs);
	assert.equal(files.get('common/article.markdown'), path.join(content, 'common/article.markdown'));
	assert.equal(files.get('common/plot.png'), path.join(content, 'common/plot.png'));
	const linkRepairs = [{ source: 'vue/start.md', kind: 'link', from: './guide', to: 'custom.md' }];
	await fs.writeFile(path.join(content, 'vue/plot.png'), 'Local chart');
	const local = await compileDocs({ ...site, config: { linkRepairs } });
	assert.match(local.html.get(route), /src="\/manual\/content\/vue\/plot.png"/);
	assert.match(local.html.get(route), /href="\/manual\/content\/custom"/);
});

test('shared Markdown refuses hidden, draft, cyclic, symlinked and oversized sources', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Manual',
		'../.git/config': '',
		'../private.md': '# Private outside',
		'../docs/framework/react/draft.md': '---\ndraft: true\n---\nPrivate draft',
		'../docs/framework/react/internal.markdown': '---\nprivate: true\n---\nPrivate guide',
		'../docs/framework/react/preview.md': '---\npublished: false\n---\nPrivate preview',
		'../docs/framework/react/other.md': '---\nref: docs/framework/vue/index.md\n---\nPrivate cycle',
		'../docs/framework/react/.hidden.md': 'Private hidden',
		'../docs/framework/react/large.md': 'X'.repeat(1024 * 1024 + 1),
		'../docs/framework/react/nested/.git': '',
		'../docs/framework/react/nested/page.md': 'Private nested project',
		'../docs/framework/react/name.md': 'Private case',
		'../docs/framework/react/invalid.md': '---\ndraft: [\n---\nPrivate parse error',
		'../docs/framework/vue/index.md': '# Home'
	});
	const contentDir = path.join(options.rootDir, 'docs/framework/vue');
	const source = path.join(contentDir, 'index.md');
	const parent = path.dirname(contentDir);
	await fs.symlink(path.join(options.rootDir, 'private.md'), path.join(parent, 'react/link.md'));
	const compile = createDocsCompiler({
		...options,
		contentDir,
		autoRepair: { projectRoot: options.rootDir, source: contentDir }
	});
	for (const ref of [
		'../private.md',
		'private.md',
		'docs/framework/react/../../private.md',
		'docs/framework/react/%2e%2e/private.md',
		'docs/framework/react/internal.markdown',
		'docs/framework/react/preview.md',
		...['draft', 'other', '.hidden', 'large', 'nested/page', 'Name', 'invalid', 'link'].map(
			(name) => 'docs/framework/react/' + name + '.md'
		)
	]) {
		await fs.writeFile(source, '---\nref: ' + ref + '\n---\n# Local fallback');
		const result = await compile([source]);
		assert.equal(result.repairs.sharedMarkdown, undefined, ref);
		assert.equal(result.contentIssues[0]?.kind, 'shared-markdown', ref);
		assert.doesNotMatch([...result.html.values()].join(''), /Private/);
	}
	await assert.rejects(
		compileDocs({
			...options,
			contentDir,
			config: { sharedMarkdown: { 'a.md': { file: '../private.md' } } }
		}),
		/Invalid sharedMarkdown/
	);
});

test('shared Markdown keeps local text on invalid overrides and limits replacement growth', async (t) => {
	const options = await fixture(t, {
		'base.md': "# Base\n\n[//]: # 'Panel'\n\nDefault\n\n[//]: # 'Panel'\n\n" + 'a'.repeat(1024),
		'bad.md': "---\nref: base.md\n---\n# Local\n\n[//]: # 'Panel'\n\nNo closing marker",
		'unknown.md':
			"---\nref: base.md\n---\n# Keep me\n\n[//]: # 'Unknown'\n\nHello\n\n[//]: # 'Unknown'",
		'large.md': "---\nref: base.md\nreplace: {a: '" + 'x'.repeat(1025) + "'}\n---\n# Fallback",
		'map.md': '---\nref: base.md\nreplace: {a: {bad: value}}\n---\n# Invalid map',
		'literal.md': "---\nref: base.md\nreplace: {'(a+)+$': forbidden, 'Default': '$& works'}\n---\n"
	});
	const result = await compileDocs({ ...options, autoRepair: {} });
	assert.deepEqual(result.errors, []);
	assert.equal(result.contentIssues.filter((item) => item.kind === 'shared-markdown').length, 4);
	assert.match(result.html.get('/content/bad'), /No closing marker/);
	assert.match(result.html.get('/content/unknown'), /Keep me/);
	assert.match(result.html.get('/content/large'), /Fallback/);
	assert.match(result.html.get('/content/map'), /Invalid map/);
	assert.match(innerText(parseDocument(result.html.get('/content/literal'))), /\$& works/);
	assert.doesNotMatch(result.html.get('/content/literal'), /forbidden/);
});

test('framework examples follow the linking guide and refresh when local destinations change', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guides',
		'framework/react/guides/start.md': '# Start\n\n[Try](../examples/simple/?mode=a#usage)',
		'framework/vue/start.md': '# Start\n\n[Try](./examples/simple)',
		'../examples/react/simple/index.js': 'private',
		'../examples/vue/simple/index.js': 'private'
	});
	const site = { repositoryPath: 'docs', repositoryUrl: 'https://github.com/acme/manual' };
	const watched = new Set();
	const compile = createDocsCompiler({
		...options,
		preview: true,
		config: { site },
		autoRepair: { projectRoot: options.rootDir, repositoryRoot: options.rootDir },
		watchImage: (file) => watched.add(file)
	});
	const first = await compile();
	const url = site.repositoryUrl + '/tree/HEAD/examples/';
	assert.deepEqual(first.errors, []);
	assert.deepEqual(first.repairs.linkRepairs, [
		{
			source: 'framework/react/guides/start.md',
			kind: 'link',
			from: '../examples/simple/?mode=a#usage',
			to: url + 'react/simple?mode=a#usage'
		},
		{
			source: 'framework/vue/start.md',
			kind: 'link',
			from: './examples/simple',
			to: url + 'vue/simple'
		}
	]);
	assert.equal(first.assets.size, 0);
	assert.equal(first.companionFiles.size, 0);
	const target = path.join(options.rootDir, 'examples/vue/simple');
	assert.ok(watched.has(target));
	await fs.rename(target, target + '-old');
	const missing = await compile([target]);
	assert.equal(missing.errors.length, 1);
	assert.match(missing.errors[0], /framework\/vue\/start.md/);
	await fs.rename(target + '-old', target);
	const local = path.join(options.rootDir, 'docs/framework/react/examples/simple.md');
	await fs.mkdir(path.dirname(local));
	await fs.writeFile(local, '# Simple\n\n## Usage');
	const restored = await compile([target, path.dirname(local), local]);
	assert.deepEqual(restored.errors, []);
	assert.deepEqual(restored.repairs.linkRepairs, first.repairs.linkRepairs.slice(1));
	assert.match(
		restored.html.get('/content/framework/react/guides/start'),
		/href="\/manual\/content\/framework\/react\/examples\/simple\?mode=a#usage"/
	);
});

test('framework examples keep local pages and explicit destinations ahead of automatic links', async (t) => {
	const source = 'framework/react/start.md';
	const options = await fixture(t, {
		[source]: '# Start\n\n[Local](examples/local) [Chosen](examples/chosen) [Auto](examples/auto)',
		'framework/react/examples/local.md': '# Local',
		'../examples/react/local/app.js': 'private',
		'../examples/react/chosen/app.js': 'private',
		'../examples/react/auto/app.js': 'private'
	});
	const site = { repositoryPath: 'docs', repositoryUrl: 'https://github.com/acme/manual' };
	const link = { source, kind: 'link', from: 'examples/chosen', to: 'https://example.org/demo' };
	const result = await compileDocs({
		...options,
		config: { site, linkRepairs: [link] },
		autoRepair: { projectRoot: options.rootDir, repositoryRoot: options.rootDir }
	});
	assert.deepEqual(result.errors, []);
	assert.deepEqual(
		result.repairs.linkRepairs.map((repair) => repair.from),
		['examples/auto']
	);
	const html = result.html.get('/content/framework/react/start');
	assert.match(html, /href="\/manual\/content\/framework\/react\/examples\/local"/);
	assert.match(html, /href="https:\/\/example.org\/demo"/);
	assert.match(html, /tree\/HEAD\/examples\/react\/auto/);
});

test('framework examples require a literal, unambiguous directory in the same checkout', async (t) => {
	const rejected = [
		'./examples/missing',
		'./examples/wrong-case',
		'./examples/empty',
		'./examples/nested',
		'./examples/linked',
		'./examples/file',
		'./examples/shared',
		'./examples/hidden',
		'./examples/skipped',
		'./examples/.private',
		'./examples/node_modules',
		'./examples/sub/../simple',
		'./examples%2Fsimple',
		'./examples/%2e%2e/examples/simple',
		'./examples/simple/page',
		'./examples/simple.js',
		'./other/simple',
		'../vue/examples/simple',
		'/examples/simple'
	];
	const options = await fixture(t, {
		'frameworks/react/start.md':
			'# Start\n\n' + rejected.map((url) => '[Try](' + url + ')').join(' '),
		'frameworks/react/examples/hidden.md': '---\ndraft: true\n---\n# Hidden',
		'frameworks/react/examples/skipped.mdx': '# Skipped',
		'other/react/start.md': '# Other\n\n[Try](./examples/simple)',
		'../examples/react/hidden/index.js': 'hidden',
		'../examples/react/skipped/index.js': 'skipped',
		'../examples/react/simple/page/index.js': 'nested',
		'../examples/react/simple.js/index.js': 'extension',
		'../examples/react/.private/index.js': 'private',
		'../examples/react/node_modules/index.js': 'dependency',
		'../examples/react/nested/.git': 'gitdir: ../other',
		'../examples/react/nested/index.js': 'nested',
		'../examples/react/file': 'file',
		'../examples/react/Wrong-Case/index.js': 'case',
		'../examples/react/shared/index.js': 'framework',
		'../examples/shared/index.js': 'generic',
		'../examples/vue/simple/index.js': 'vue',
		'../examples/vue/missing/index.js': 'vue'
	});
	const root = options.rootDir;
	await fs.mkdir(path.join(root, 'examples/react/empty'));
	await fs.symlink(
		path.join(root, 'examples/vue/simple'),
		path.join(root, 'examples/react/linked'),
		'junction'
	);
	const result = await compileDocs({
		...options,
		config: { site: { repositoryPath: 'docs', repositoryUrl: 'https://github.com/acme/manual' } },
		autoRepair: { projectRoot: root, repositoryRoot: root }
	});
	assert.deepEqual(result.repairs, {});
	assert.equal(result.errors.length, rejected.length + 1, result.errors.join('\n'));
});

test('automatic repairs use an indexed demo only while directory links agree', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Manual\n\n[Try](./demo/) [Clear](/demo/?text=)',
		'demo/index.html': 'demo'
	});
	const compile = createDocsCompiler({
		...options,
		config: { site: { repositoryPath: 'docs', repositoryUrl: 'https://github.com/acme/manual' } },
		autoRepair: { projectRoot: options.rootDir, repositoryRoot: options.rootDir }
	});
	const first = await compile();
	assert.deepEqual(first.repairs.repositoryLinks, { demo: 'docs/demo/' });
	assert.match(first.html.get('/'), /tree\/HEAD\/docs\/demo\?text="/);
	assert.equal(first.assets.size, 0);
	const other = path.join(options.rootDir, 'demo');
	await fs.mkdir(other);
	const conflict = await compile([other]);
	assert.deepEqual(conflict.repairs, {});
	assert.equal(conflict.errors.length, 2);
});

test('automatic image recovery rechecks local priority, ambiguity and protected paths', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Manual\n\n![Chart](/chart.png) ![Hidden](/.hidden/../chart.png) ![Linked](/link.png)',
		'../website/static/chart.png': 'site',
		'../website/static/link.png': 'unavailable',
		'../public/unused.png': 'unused',
		'public/other.png': 'other'
	});
	const { rootDir } = options;
	const local = path.join(rootDir, 'docs/public/chart.png');
	const other = path.join(rootDir, 'public/chart.png');
	const watched = new Set();
	await fs.symlink(local, path.join(rootDir, 'docs/link.png'));
	const compile = createDocsCompiler({
		...options,
		autoRepair: { projectRoot: rootDir },
		watchImage: (file) => watched.add(file)
	});
	const first = await compile();
	assert.equal(first.repairs.imageRoot, '../website/static');
	assert.equal(first.errors.length, 2);
	assert.deepEqual([...first.assets.keys()], ['chart.png']);
	assert.ok(watched.has(other));
	assert.ok(!watched.has(path.join(rootDir, 'website/static/link.png')));
	await fs.writeFile(other, 'conflict');
	const ambiguous = await compile([other]);
	assert.equal(ambiguous.repairs.imageRoot, undefined);
	assert.equal(ambiguous.errors.length, 3);
	await fs.writeFile(local, 'local');
	const preferred = await compile([local]);
	assert.equal(preferred.repairs.imageRoot, 'public');
	assert.equal(preferred.assets.get('chart.png'), local);
	assert.equal(preferred.errors.length, 2);
});

test('the first paint respects saved or system theme before loading styles without saving a default', async () => {
	const template = await fs.readFile('src/app.html', 'utf8');
	const beforeStyles = template.slice(0, template.indexOf('rel="stylesheet"'));
	const script = beforeStyles.match(/<script>([\s\S]*?)<\/script>/)?.[1];
	assert.ok(script);
	assert.match(beforeStyles, /html\.dark\)[^{]*\{\s*color-scheme: dark;/);
	for (const [saved, system, expected] of [
		['dark', false, true],
		['light', true, false],
		[null, true, true],
		[null, false, false],
		['invalid', true, true],
		['blocked', true, true],
		['blocked', false, false]
	]) {
		const calls = [];
		runInNewContext(script, {
			localStorage: {
				getItem(key) {
					if (saved === 'blocked') throw new Error('Storage disabled');
					return key === 'theme' ? saved : null;
				},
				setItem: (...args) => calls.push(args)
			},
			window: {
				matchMedia: (query) => ({ matches: query === '(prefers-color-scheme: dark)' && system })
			},
			document: { documentElement: { classList: { toggle: (...args) => calls.push(args) } } }
		});
		assert.deepEqual(calls, [['dark', expected]]);
	}
});

test('public homepage pairs the example files with compiled articles and searchable pages', async () => {
	const { files, searchIndex } = await loadExample();
	const pages = new Map(files.map((file) => [file.route, file]));
	assert.equal(pages.size, 3);
	const home = pages.get('/');
	assert.equal(home.sourcePath, 'index.md');
	assert.match(home.article, /src="\/content\/alpine.svg"/);
	for (const { sourcePath, source, article } of files) {
		const markdown = await fs.readFile(path.join('src/website/example/docs', sourcePath), 'utf8');
		assert.equal(innerText(parseDocument(source)), markdown.trimEnd());
		assert.doesNotMatch(article, /<h1\b/);
		const links = findAll((node) => node.name === 'a', parseDocument(article).children);
		assert.ok(links.length);
		for (const link of links) {
			assert.ok(
				files.some((file) => link.attribs.href === '#' + file.id),
				link.attribs.href
			);
		}
	}
	const [match] = createSearch(searchIndex)('jacket');
	const gear = pages.get(match.entry.route);
	assert.equal(gear.sourcePath, 'gear.md');
	assert.ok(home.article.includes('href="#' + gear.id + '"'));
	assert.match(gear.article, /Waterproof jacket/);
});

test('homepage recovery previews only the selected repairs and keeps navigation local', async () => {
	const { recovery, files } = await loadExample();
	assert.equal(recovery.source, 'index.md');
	assert.deepEqual(recovery.link, { from: 'old-route.md', to: 'lake.md' });
	assert.deepEqual(recovery.image, {
		from: 'alpine.svg',
		to: 'https://trailbook.example/alpine.svg'
	});

	for (const [html, issues, hasLink, hasImage] of [
		[recovery.original, ['image', 'link'], false, false],
		[recovery.linkOnly, ['image'], true, false],
		[recovery.imageOnly, ['link'], false, true],
		[recovery.repaired, [], true, true]
	]) {
		const nodes = parseDocument(html).children;
		const markers = findAll((node) => node.attribs['data-example-issue'], nodes);
		assert.deepEqual(
			markers.map((node) => node.attribs['data-example-issue']),
			issues
		);
		const links = findAll((node) => node.name === 'a', nodes);
		assert.deepEqual(
			links.map((node) => node.attribs.href),
			hasLink ? ['#recovery-preview'] : []
		);
		const images = findAll((node) => node.name === 'img', nodes);
		assert.deepEqual(
			images.map((node) => node.attribs.src),
			hasImage ? ['/content/alpine.svg'] : []
		);
		assert.doesNotMatch(html, /data-ms-unresolved|<h[12]\b|https?:/);
	}
	assert.match(recovery.destination, /<h3 [^>]+>Lake loop<\/h3>/);
	assert.match(recovery.destination, /href="#recovery-preview">Back to the weekend guide/);
	const ids = findAll(
		(node) => node.attribs.id,
		parseDocument(
			files.find((file) => file.sourcePath === 'trails.md').article + recovery.destination
		).children
	).map((node) => node.attribs.id);
	assert.equal(new Set(ids).size, ids.length);
});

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

test('assets use the casing of shared route directories and retain source paths for export', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Manual\n\n[Install](Handbook/Guides/Install.md)\n\n![Repaired](missing.png)',
		'Handbook/Guides/Install.md':
			'# Install\n\n![Diagram](./Images/Flow%20Chart.svg?v=2#light)\n\n[PDF](../PDFs/Manual.PDF)',
		'Handbook/Guides/Images/Flow Chart.svg': 'diagram',
		'Handbook/Guides/Deploy/content.md': '# Deploy\n\n![Diagram](Demo.png)',
		'Handbook/Guides/Deploy/Demo.png': 'demo',
		'Handbook/PDFs/Manual.PDF': 'manual'
	});
	options.config = {
		linkRepairs: [
			{
				source: 'index.md',
				kind: 'image',
				from: 'missing.png',
				to: 'Handbook/Guides/Deploy/Demo.png'
			}
		]
	};
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const home = result.html.get('/');
	assert.match(home, /href="\/manual\/content\/handbook\/guides\/install"/);
	assert.match(home, /src="\/manual\/content\/handbook\/guides\/deploy\/Demo.png"/);
	const install = result.html.get('/content/handbook/guides/install');
	assert.match(
		install,
		/src="\/manual\/content\/handbook\/guides\/Images\/Flow%20Chart.svg\?v=2#light"/
	);
	assert.match(install, /href="\/manual\/content\/handbook\/PDFs\/Manual.PDF"/);
	const page = result.manifest.pages.find((p) => p.route === '/content/handbook/guides/deploy');
	assert.equal(page.assetsBase, '/content/handbook/guides/deploy');
	assert.equal(page.contentFile, '/content/Handbook/Guides/Deploy/content.md');
	const docs = path.join(options.rootDir, 'docs');
	const exported = await collectContentFiles(options.rootDir, docs, options.config);
	for (const [published, source] of [
		['handbook/guides/Images/Flow Chart.svg', 'Handbook/Guides/Images/Flow Chart.svg'],
		['handbook/guides/deploy/Demo.png', 'Handbook/Guides/Deploy/Demo.png'],
		['handbook/PDFs/Manual.PDF', 'Handbook/PDFs/Manual.PDF']
	]) {
		assert.equal(result.assets.get(published), path.join(docs, source));
		assert.equal(exported.get(source), path.join(docs, source));
		assert.ok(!exported.has(published));
	}
});

test('asset filenames use one spelling for links, images, reviewed choices and exports', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Start',
			'![Logo](./guides/images/logo%20one.png?v=2#dark) ![Other](Guides/Images/Logo%20One.PNG)',
			'[Download](/docs/GUIDES/manual.pdf) ![Reviewed](Guides/Images/logo%20one.png)'
		].join('\n\n'),
		'Guides/index.md': '# Guides',
		'Guides/Images/Logo One.PNG': 'logo',
		'Guides/Manual.PDF': 'manual',
		'Other.svg': '<svg/>',
		'Draft.md': '---\ndraft: true\n---\n# Draft\n\n![Photo](photo.jpg)',
		'Photo.JPG': 'photo'
	});
	options.config = {
		linkRepairs: [
			{ source: 'index.md', kind: 'image', from: 'Guides/Images/logo%20one.png', to: 'other.svg' }
		]
	};
	const { html, assets, errors } = await compileDocs(options);
	assert.deepEqual(errors, []);
	assert.match(html.get('/'), /src="\/manual\/content\/guides\/Images\/Logo%20One.PNG\?v=2#dark"/);
	assert.match(html.get('/'), /src="\/manual\/content\/guides\/Images\/Logo%20One.PNG"/);
	assert.match(html.get('/'), /href="\/manual\/content\/guides\/Manual.PDF"/);
	assert.match(html.get('/'), /src="\/manual\/content\/Other.svg"/);
	assert.deepEqual(
		[...assets.keys()],
		['guides/Images/Logo One.PNG', 'guides/Manual.PDF', 'Other.svg']
	);
	const docs = path.join(options.rootDir, 'docs');
	const exported = await collectContentFiles(options.rootDir, docs, options.config);
	assert.deepEqual([...exported.keys()].sort(), [
		'Draft.md',
		'Guides/Images/Logo One.PNG',
		'Guides/Manual.PDF',
		'Guides/index.md',
		'Other.svg',
		'Photo.JPG',
		'index.md'
	]);
});

test('asset case recovery stays in the requested public directory and refreshes on edits', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Start',
			'![Live](./img/logo.png) ![Other](other/logo.png) ![Alias](alias.png)',
			'![Encoded](img%2Flogo.png) ![Normalized](private/../img/logo.png) ![Hidden](.img/logo.png)'
		].join('\n\n'),
		'Img/Logo.PNG': 'logo',
		'.img/Logo.PNG': 'hidden'
	});
	const docs = path.join(options.rootDir, 'docs');
	await fs.symlink('Img/Logo.PNG', path.join(docs, 'Alias.PNG'));
	const compile = createDocsCompiler({ ...options, preview: true });
	const initial = await compile();
	assert.deepEqual([...initial.assets.keys()], ['Img/Logo.PNG']);
	assert.equal(initial.errors.length, 5);
	const before = path.join(docs, 'Img/Logo.PNG');
	const after = path.join(docs, 'Img/LOGO.png');
	await fs.rename(before, after);
	const updated = await compile([before, after]);
	assert.deepEqual([...updated.assets.keys()], ['Img/LOGO.png']);
	assert.match(updated.html.get('/'), /src="\/manual\/content\/Img\/LOGO.png"/);
	await fs.unlink(after);
	const removed = await compile([after]);
	assert.equal(removed.assets.size, 0);
	assert.equal(removed.errors.length, 6);
});

test('asset paths follow route additions and removals during live preview', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Manual\n\n![Logo](Guides/Logo.png)',
		'Guides/Logo.png': 'logo'
	});
	const compile = createDocsCompiler({ ...options, preview: true });
	const initial = await compile();
	assert.deepEqual([...initial.assets.keys()], ['Guides/Logo.png']);
	const file = path.join(options.rootDir, 'docs/Guides/Intro.md');
	await fs.writeFile(file, '# Intro');
	const added = await compile([file]);
	assert.deepEqual([...added.assets.keys()], ['guides/Logo.png']);
	assert.match(added.html.get('/'), /src="\/manual\/content\/guides\/Logo.png"/);
	await fs.unlink(file);
	const removed = await compile([file]);
	assert.deepEqual(removed.assets, initial.assets);
	assert.equal(removed.html.get('/'), initial.html.get('/'));
});

test('validates rendered URLs after sanitization and reference resolution in both modes', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'[**Bad link**](https://bad.example:port/docs)',
			'<img src="http://bad%5C%60/logo" alt="Logo">',
			'[Reference](broken)',
			'[broken]: https://example.org:90000/',
			'[Mail](mailto:me@example.org) [Phone](tel:+123) [IPv6](http://[::1]:8080/)',
			'[Valid](https://example.org/path%5C%60?q=1#fragment)',
			'`https://example.org:port` [Removed](javascript:alert)',
			'~~~md\n![sample](https://invalid:port/)\n~~~'
		].join('\n\n'),
		'draft.md': '---\ndraft: true\n---\n# Draft\n\n[Draft](https://draft:port/)'
	});
	const normal = await compileDocs(options);
	assert.deepEqual(normal.errors, [
		'index.md: Invalid link URL: https://bad.example:port/docs',
		'index.md: Invalid image URL: http://bad%5C%60/logo',
		'index.md: Invalid link URL: https://example.org:90000/'
	]);
	assert.deepEqual(normal.warnings, []);
	const preview = await compileDocs({ ...options, preview: true });
	assert.deepEqual(preview.errors, normal.errors);
	assert.deepEqual(preview.reviewErrors, []);
	assert.equal(preview.unresolved.get('/').issues.length, 3);
	assert.match(preview.html.get('/'), /data-ms-unresolved="link"[^>]*><strong>Bad link<\/strong>/);
	assert.match(innerText(parseDocument(preview.html.get('/'))), /Missing image — Logo/);
	assert.equal(preview.unresolved.get('/').issues.at(-1).url, 'https://example.org:90000/');
	for (const { html } of [normal, preview]) {
		const page = html.get('/');
		assert.doesNotMatch(page, /(?:src|href)="(?:https?:\/\/bad|https:\/\/example.org:90000)/);
		assert.match(page, /href="mailto:me@example.org"/);
		assert.match(page, /href="tel:\+123"/);
		assert.ok(page.includes('href="http://[::1]:8080/"'));
		assert.ok(page.includes('href="https://example.org/path%5C%60?q=1#fragment"'));
	}
});

test('rejects undecodable HTML anchors before prerendering, even without inbound links', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'<a id="percent%"></a> <a name="bad%FF"></a>',
			'<span id="valid%20anchor">OK</span> <a name="valid%E2%82%AC"></a>',
			'`<a id="code%">` <script id="stripped%"></script>'
		].join('\n\n')
	});
	for (const preview of [true, false]) {
		const { errors, reviewErrors } = await compileDocs({ ...options, preview });
		assert.deepEqual(reviewErrors, errors);
		assert.deepEqual(errors, [
			'index.md: Invalid percent encoding in anchor: percent%',
			'index.md: Invalid percent encoding in anchor: bad%FF'
		]);
	}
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

test('chooses a useful start without inventing source pages or reordering navigation', async (t) => {
	const options = await fixture(t, {
		'advanced.md': '# Advanced',
		'api.md': '# API',
		'blog/quick-start.md': '# Getting started',
		'faq.md': '# Frequently asked questions',
		'guides/GettingStarted.md':
			'---\nslug: setup\ndescription: Set up a workspace.\n---\n# First run',
		'install.md': '# Installation',
		'legacy.md': '# Old',
		'more.md': '# Other topics',
		'quick-start.md': '---\ndraft: true\n---\n# Private draft',
		'usage.md': '# Usage'
	});
	options.config = { site: { name: 'Toolbox', description: 'Small tools' } };
	const { manifest, html, errors } = await compileDocs(options);
	assert.deepEqual(errors, []);
	const edition = manifest.editions[0];
	assert.equal(edition.firstPageRoute, '/content/guides/setup');
	assert.equal(manifest.firstPageRoute, edition.firstPageRoute);
	assert.equal(manifest.navigation[0].route, '/content/advanced');
	assert.equal(edition.overview.title, 'Toolbox');
	assert.equal(edition.overview.description, 'Small tools');
	assert.deepEqual(edition.overview.links[0], {
		title: 'First run',
		description: 'Set up a workspace.',
		route: edition.firstPageRoute
	});
	assert.equal(edition.overview.links.length, 7);
	const routes = new Set(edition.overview.links.map((item) => item.route));
	assert.equal(routes.size, 7);
	assert.ok([...routes].every((route) => html.has(route)));
	assert.equal(manifest.pages.length, 9);
	assert.equal(manifest.searchIndex.length, 9);
	assert.equal(html.has('/'), false);
	assert.doesNotMatch(JSON.stringify(manifest), /Private draft/);

	for (const homepage of [{ title: 'Custom splash' }, { useFirstPage: true }]) {
		const custom = await compileDocs({ ...options, config: { homepage } });
		assert.equal(custom.manifest.editions[0].overview, undefined);
		assert.equal(custom.manifest.editions[0].useFirstPage, homepage.useFirstPage);
		assert.equal(custom.manifest.firstPageRoute, edition.firstPageRoute);
	}
});

test('a single article opens directly and a draft landing never supplies homepage text', async (t) => {
	const options = await fixture(t, {
		'README.md': '---\ndraft: true\ntitle: Secret\nhero:\n  tagline: Private\n---\n<Home />',
		'guide.md': '# Guide\n\nRead this.'
	});
	const compile = createDocsCompiler({ ...options, config: { site: { name: 'Public' } } });
	const single = (await compile()).manifest.editions[0];
	assert.equal(single.firstPageRoute, '/content/guide');
	assert.equal(single.useFirstPage, true);
	assert.equal(single.overview, undefined);
	const next = path.join(options.rootDir, 'docs/intro.md');
	await fs.writeFile(next, '# Introduction');
	const { manifest } = await compile([next]);
	assert.equal(manifest.editions[0].overview.title, 'Public');
	assert.equal(manifest.firstPageRoute, '/content/intro');
	assert.doesNotMatch(JSON.stringify(manifest), /Secret|Private|README/);
});

test('honors author ordering and validates an explicit start against published sources', async (t) => {
	const options = await fixture(t, {
		'01.Concepts.md': '# Read me first',
		'api.md': '---\nslug: reference\n---\n# API',
		'start.md': '# Getting Started',
		'draft.md': '---\ndraft: true\n---\n# Unpublished',
		'empty.md': '---\ntitle: Empty\n---\n<Home />'
	});
	const build = async (startPage) => {
		const homepage = startPage === undefined ? undefined : { startPage };
		const { manifest } = await compileDocs({ ...options, config: { homepage } });
		return manifest.editions[0];
	};
	assert.equal((await build()).firstPageRoute, '/content/concepts');
	const chosen = await build('api.md');
	assert.equal(chosen.firstPageRoute, '/content/reference');
	assert.equal(chosen.overview.links[0].route, chosen.firstPageRoute);
	for (const invalid of ['missing.md', 'draft.md', 'empty.md', '../api.md', 'https://example.org'])
		await assert.rejects(build(invalid), /homepage.startPage/);
	await fs.writeFile(path.join(options.rootDir, 'docs/last.md'), '---\norder: 0\n---\n# First');
	assert.equal((await build()).firstPageRoute, '/content/last');
	await fs.writeFile(path.join(options.rootDir, 'docs/README.md'), '# Welcome\n\nWritten by hand.');
	const authored = await build('api.md');
	assert.equal(authored.overview, undefined);
	assert.equal(authored.firstPageRoute, '/content/reference');
});

test('an empty component homepage follows live changes without leaking draft or cached links', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'---\ntitle: Acme\ntitleTemplate: The manual\n---\n<script setup>unsafe()</script>\n\n<Home />',
		'start.md': '---\ntitle: Getting Started\n---\n<!-- empty -->',
		'guide/intro.md': '# Introduction\n\nRead this.',
		'api.md': '# API'
	});
	options.config = {};
	const compile = createDocsCompiler(options);
	const { manifest, html } = await compile();
	const home = manifest.editions[0].overview;
	assert.equal(home.title, 'Acme');
	assert.equal(home.description, 'The manual');
	assert.deepEqual(
		home.links.map((item) => item.route),
		['/content/guide/intro', '/content/api']
	);
	assert.doesNotMatch(html.get('/'), /unsafe|Home/);
	const intro = path.join(options.rootDir, 'docs/guide/intro.md');
	await fs.writeFile(intro, '---\ndraft: true\n---\n# Secret');
	const edited = await compile([intro]);
	assert.equal(edited.stats.parsed, 1);
	assert.equal(edited.manifest.firstPageRoute, '/content/api');
	assert.doesNotMatch(JSON.stringify(edited.manifest), /Secret|guide\/intro/);
	assert.deepEqual(edited.manifest, (await compileDocs(options)).manifest);
	const index = path.join(options.rootDir, 'docs/index.md');
	for (const body of [
		'# Written\n\nRead this.',
		'![Logo](logo.png)',
		'---\nlayout: home\nhero:\n  name: Docs\n  tagline: Hello!\n---'
	]) {
		await fs.writeFile(index, body);
		const result = await compile([index]);
		assert.equal(result.manifest.editions[0].overview, undefined);
		assert.equal(result.manifest.firstPageRoute, '/');
	}
	await fs.rm(index);
	const missing = await compile([index]);
	assert.equal(missing.manifest.editions[0].overview.links[0].route, '/content/api');
	assert.deepEqual(missing.manifest, (await compileDocs(options)).manifest);
});

test('each edition chooses its own starting article and keeps recommendations local', async (t) => {
	const options = await fixture(t, {
		'intro.md': '# Introduction',
		'graphql/quick-start.md': '# Quick start',
		'de/_index.md': '---\ntitle: Handbuch\ndescription: Ein Beispiel\n---',
		'de/api.md': '# API',
		'de/los.md': '# Erste Schritte',
		'v1/advanced.md': '# Advanced',
		'v1/guide.md': '# Installation'
	});
	const config = { locales: ['en', 'de'], versions: ['current', 'v1'] };
	const { manifest } = await compileDocs({ ...options, config });
	const [main, de, old] = manifest.editions;
	assert.equal(main.firstPageRoute, '/content/intro');
	assert.equal(de.overview.route, '/content/de');
	assert.equal(de.overview.description, 'Ein Beispiel');
	assert.equal(de.firstPageRoute, '/content/de/los');
	assert.deepEqual(
		de.overview.links.map((item) => item.route),
		['/content/de/los', '/content/de/api']
	);
	assert.equal(old.firstPageRoute, '/content/v1/guide');
	assert.equal(old.overview, undefined);
	await assert.rejects(
		compileDocs({ ...options, config: { ...config, homepage: { startPage: 'de/los.md' } } }),
		/homepage.startPage/
	);
});

test('recovers original homepage fragments without replacing a generated overview', async (t) => {
	const options = await fixture(t, {
		'01.intro.md': [
			'---\nslug: /\n---\n# Introduction',
			'## Zero Allocation',
			'<Reference id="limit">Limit</Reference>'
		].join('\n\n'),
		'01.intro/details.md': '# Details\n\n[Back](../#limit)',
		'api/page.md': [
			'# API',
			'[Home](../) [Start](/) [Section](../?mode=a#Zero-Allocation)',
			'[Reference](/#limit) [Direct](../01.intro.md#limit)'
		].join('\n\n'),
		'untitled.md': '# Other'
	});
	const managed = { ...options, config: {}, autoRepair: { projectRoot: options.rootDir } };
	const result = await compileDocs(managed);
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.equal(result.manifest.editions[0].overview.route, '/');
	assert.ok(result.html.has('/content/intro'));
	assert.ok(result.html.has('/content/untitled'));
	assert.match(result.html.get('/content/intro/details'), /href="\/manual\/content\/intro#limit"/);
	const page = result.html.get('/content/api/page');
	assert.match(page, /href="\/manual\/">Home/);
	assert.match(page, /href="\/manual\/">Start/);
	assert.match(page, /href="\/manual\/content\/intro\?mode=a#zero-allocation"/);
	assert.equal(page.match(/href="\/manual\/content\/intro#limit"/g).length, 2);
	const preview = await compileDocs({ ...managed, preview: true });
	assert.equal(preview.html.get('/content/api/page'), page);
	assert.equal(preview.unresolved.size, 0);
});

test('requires a single published root declaration and a real fragment after edits', async (t) => {
	const intro = '---\nslug: /\n---\n# Start\n\n## Overview';
	const options = await fixture(t, {
		'intro.md': intro,
		'other.md': '---\nslug: /\n---\n# Other',
		'api/page.md': '# API\n\n[Jump](../#overview)',
		'de/intro.md': intro,
		'de/guide.md': '# Guide\n\n[Other edition](/#overview)'
	});
	const compile = createDocsCompiler({
		...options,
		config: { locales: ['en', 'de'] },
		preview: true
	});
	const ambiguous = await compile();
	assert.equal(ambiguous.errors.length, 2);
	const other = path.join(options.rootDir, 'docs/other.md');
	await fs.writeFile(other, '---\nslug: /\ndraft: true\n---\n# Private');
	const recovered = await compile([other]);
	assert.equal(recovered.errors.length, 1);
	assert.match(recovered.errors[0], /de\/guide.md/);
	assert.match(recovered.html.get('/content/api/page'), /href="\/manual\/content\/intro#overview"/);
	const file = path.join(options.rootDir, 'docs/intro.md');
	for (const text of ['---\nslug: /\n---\n# Start', '# Start\n\n## Overview']) {
		await fs.writeFile(file, text);
		const changed = await compile([file]);
		assert.equal(changed.errors.length, 2);
		assert.equal(changed.unresolved.get('/content/api/page').issues[0].url, '../#overview');
	}
});

test('keeps real homepages, explicit repairs and non-root fragments out of root recovery', async (t) => {
	const options = await fixture(t, {
		'intro.md': '---\nslug: /\n---\n# Introduction\n\n## Topic',
		'api/page.md': '# API\n\n[Root](/#topic) [Relative](../#topic)',
		'alternative.md': '# Alternative\n\n## Topic'
	});
	const config = {
		linkRepairs: ['/#topic', '../#topic'].map((from) => ({
			source: 'api/page.md',
			kind: 'link',
			from,
			to: 'alternative.md#topic'
		}))
	};
	const repaired = await compileDocs({ ...options, config });
	assert.deepEqual(repaired.errors, []);
	assert.equal(repaired.html.get('/content/api/page').match(/alternative#topic/g).length, 2);
	const first = await compileDocs({
		...options,
		config: { homepage: { useFirstPage: true, startPage: 'alternative.md' } }
	});
	assert.equal(first.html.get('/content/api/page').match(/href="\/manual\/#topic"/g).length, 2);
	const index = path.join(options.rootDir, 'docs/index.md');
	await fs.writeFile(index, '# Manual\n\n## Topic');
	const authored = await compileDocs(options);
	assert.equal(authored.html.get('/content/api/page').match(/href="\/manual\/#topic"/g).length, 2);
	await fs.writeFile(index, '# Manual');
	assert.equal((await compileDocs(options)).errors.length, 2);
	await fs.writeFile(index, '---\ntitle: Manual\n---\n<Home />');
	const empty = await compileDocs(options);
	assert.equal(empty.html.get('/content/api/page').match(/intro#topic/g).length, 2);
	for (const overrides of [
		{ fragmentAliases: { 'index.md#topic': 'alternative.md#topic' } },
		{ linkRepairs: config.linkRepairs.map((entry) => ({ ...entry, kind: 'heading' })) }
	]) {
		const explicit = await compileDocs({ ...options, config: overrides });
		assert.equal(explicit.html.get('/content/api/page').match(/alternative#topic/g).length, 2);
	}
	await fs.writeFile(
		path.join(options.rootDir, 'docs/api/page.md'),
		'# API\n\n[Hidden](/.hidden/../#topic) [Encoded](/%2e/#topic) [List](/content#topic) [Here](#topic)'
	);
	const ignored = await compileDocs({ ...options, preview: true });
	assert.equal(ignored.unresolved.get('/content/api/page').issues.length, 4);
});

test('previews mark missing generated homepage fragments and keep first-article headings', async (t) => {
	const options = await fixture(t, {
		'guide.md': '# Guide\n\n## Sponsors',
		'more.md': '# More\n\n[Home](/) [Support](/?source=blog#sponsors) [Invalid](/content#gone)'
	});
	const managed = { ...options, config: {}, autoRepair: { projectRoot: options.rootDir } };
	const generated = await compileDocs(managed);
	const preview = await compileDocs({ ...managed, preview: true });
	assert.deepEqual(preview.errors, generated.errors);
	assert.equal(preview.errors.length, 2);
	assert.deepEqual(preview.reviewErrors, []);
	assert.match(preview.html.get('/content/more'), /href="\/manual\/">Home/);
	assert.deepEqual(
		preview.unresolved.get('/content/more').issues.map(({ url }) => url),
		['/?source=blog#sponsors', '/content#gone']
	);
	const first = await compileDocs({
		...options,
		config: { homepage: { useFirstPage: true, startPage: 'guide.md' } },
		preview: true
	});
	assert.equal(first.errors.length, 1);
	assert.match(first.html.get('/content/more'), /href="\/manual\/\?source=blog#sponsors"/);
	const repaired = await compileDocs({
		...options,
		config: {
			linkRepairs: [
				{ source: 'more.md', kind: 'link', from: '/?source=blog#sponsors', to: 'guide.md#sponsors' }
			]
		},
		preview: true
	});
	assert.match(
		repaired.html.get('/content/more'),
		/href="\/manual\/content\/guide\?source=blog#sponsors"/
	);
	assert.equal(repaired.unresolved.get('/content/more').issues.length, 1);
});

test('live preview marks unresolved resources without changing validation, assets or search', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual {#ms-unresolved-1}',
			'[**Missing**](lost.md) [PDF](missing.pdf) [Other](guide.md#gone) [Here](#gone) [Again](#gone)',
			'<a id="bookmark" name="legacy" href="draft.md" target="_blank">Draft</a>',
			'<img src="absent.png" alt="&lt;img src=x onerror=alert(1)&gt;" width="10">',
			'<a href="missing&quot;&gt;&lt;script&gt;bad&lt;/script&gt;">Unsafe</a>',
			'[![Nested](missing.png)](guide.md) ![](fallback.png) ![](empty.png)',
			'[Hugo]({{< relref "guide#old" >}}) [Source](example.js) [Alias](#invalid)',
			'[Guide](guide.md#guide) [Jump](#legacy) ![Visible](ok.png) [Web](https://example.org)',
			'[Mapped](remote.md) [Fixed](#previous) [Word](#ms-unresolved-1-)'
		].join('\n\n'),
		'guide.md': '# Guide',
		'draft.md': '---\ndraft: true\n---\n# Hidden text',
		'example.js': 'secret()',
		'ok.png': 'image'
	});
	options.config = {
		fallbackImageAlts: { 'index.md': { 'fallback.png': 'Diagram' } },
		externalLinks: { 'remote.md': 'https://example.org/page' },
		fragmentAliases: {
			'index.md#invalid': 'draft.md#secret',
			'index.md#previous': 'guide.md#guide'
		}
	};
	const normal = await compileDocs(options);
	const preview = await compileDocs({ ...options, preview: true });
	for (const key of ['errors', 'warnings', 'linkWarnings', 'assets', 'manifest'])
		assert.deepEqual(preview[key], normal[key]);
	assert.equal(normal.unresolved.size, 0);
	assert.doesNotMatch(normal.html.get('/'), /data-ms-unresolved/);
	assert.equal(preview.unresolved.size, 1);
	const { source, issues } = preview.unresolved.get('/');
	assert.equal(source, 'index.md');
	assert.equal(issues.filter((issue) => issue.url === '#gone').length, 2);
	assert.equal(issues.filter((issue) => issue.severity === 'error').length, normal.errors.length);
	assert.equal(issues[0].id, 'ms-unresolved-1-');
	assert.equal(issues.at(-1).url, '#ms-unresolved-1-');
	assert.deepEqual([...preview.assets.keys()], ['ok.png']);
	const page = preview.html.get('/');
	const nodes = parseDocument(page).children;
	const markers = findAll((node) => node.attribs['data-ms-unresolved'], nodes);
	assert.deepEqual(
		markers.map((node) => node.attribs.id),
		issues.map((issue) => issue.id)
	);
	assert.equal(new Set(markers.map((node) => node.attribs.id)).size, markers.length);
	assert.equal(markers[0].children[0].name, 'strong');
	assert.match(page, /name="legacy"[^>]+id="bookmark"/);
	assert.doesNotMatch(page, /<script|<img src=x|Hidden text|secret\(|draft.md#secret/);
	assert.equal(findAll((tag) => tag.name === 'img', nodes).length, 1);
	assert.match(page, /src="\/manual\/content\/ok.png"/);
	assert.deepEqual(
		findAll((node) => node.attribs.href, nodes).map((node) => node.attribs.href),
		[
			'/manual/content/guide',
			'/manual/content/guide',
			'/manual/content/guide#guide',
			'#legacy',
			'https://example.org',
			'https://example.org/page',
			'/manual/content/guide#guide'
		]
	);
	const images = markers.filter((tag) => tag.attribs['data-ms-unresolved'] === 'image');
	assert.equal(images.length, 4);
	assert.match(innerText(images[0]), /<img src=x onerror=alert\(1\)>/);
	assert.match(innerText(images[2]), /Missing image.*Diagram/);
	assert.match(innerText(images[3]), /Missing image.*empty.png/);
	assert.doesNotMatch(
		JSON.stringify(preview.manifest.searchIndex),
		/target not found|Missing image/
	);
});

test('review builds only tolerate unresolved resources after the final repair pass', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'[client.send()](api.md#send) [Old](api.md#gone) [Missing](lost.md) ![Image](lost.png)',
			'[Local](#gone) [Example](example.js)',
			'{{#include index.md}}'
		].join('\n\n'),
		'api.md': '# API\n\n## client.send(body: string) {#send-body}',
		'example.js': 'secret'
	});
	const diagnostics = [];
	const result = await compileDocs({
		...options,
		preview: true,
		autoRepair: { projectRoot: options.rootDir },
		onDiagnostic: (issue) => diagnostics.push(issue)
	});
	assert.deepEqual(
		result.errors,
		diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)
	);
	assert.equal(result.errors.length, 4);
	assert.equal(result.reviewErrors.length, 1);
	assert.match(result.reviewErrors[0], /circular include/);
	assert.match(result.html.get('/'), /href="\/manual\/content\/api#send-body"/);
	assert.equal(result.unresolved.get('/').issues.length, 5);
	const configured = await compileDocs({
		...options,
		preview: true,
		config: { fragmentAliases: { 'api.md#gone': '#missing' } }
	});
	assert.equal(configured.reviewErrors.length, 2);
	assert.match(configured.reviewErrors.join(), /Invalid fragment alias/);
});

test('live preview reuses marked pages and follows additions, renames and deletions', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home\n\n[Setup](topic.md#setup) ![Logo](logo.png)',
		'other.md': '# Other'
	});
	const compile = createDocsCompiler({ ...options, preview: true });
	const topic = path.join(options.rootDir, 'docs/topic.md');
	const image = path.join(options.rootDir, 'docs/logo.png');
	const start = await compile();
	assert.equal(start.unresolved.get('/').issues.length, 2);
	assert.equal((await compile()).stats.rendered, 0);
	await fs.writeFile(topic, '# Topic');
	const partial = await compile([topic]);
	assert.match(partial.html.get('/'), /heading link target not found/);
	assert.doesNotMatch(partial.html.get('/'), /href=/);
	await fs.writeFile(topic, '# Topic\n\n## Setup');
	await fs.writeFile(image, 'logo');
	const fixed = await compile([topic, image]);
	assert.equal(fixed.unresolved.size, 0);
	assert.equal(fixed.stats.parsed, 1);
	assert.equal(fixed.stats.rendered, 2);
	assert.deepEqual(fixed.html, (await compileDocs(options)).html);
	await fs.unlink(topic);
	await fs.unlink(image);
	const removed = await compile([topic, image]);
	assert.deepEqual(removed.html, start.html);
	assert.deepEqual(removed.unresolved, start.unresolved);
	assert.equal(removed.assets.size, 0);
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

test('keeps escaped URL delimiters identical in headings, navigation and search', async (t) => {
	const options = await fixture(t, {
		'guide.md': '# Visit \\`https://example.org\\`'
	});
	const { manifest, errors } = await compileDocs(options);
	assert.deepEqual(errors, []);
	const title = 'Visit `https://example.org`';
	assert.equal(manifest.pages[0].headings[0].title, title);
	assert.equal(manifest.navigation[0].title, title);
	assert.equal(manifest.searchIndex[0].title, title);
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

test('checks visible prose after sanitization while keeping code, media and generated overviews valid', async (t) => {
	const options = await fixture(t, {
		'index.md': '---\ntitle: Library\n---\n<Home />',
		'guide.md': [
			'# Guide',
			'{{ install(extras=["foo"]) }} and {{ install() }}',
			'**{{ docs.start() }}**',
			'{{ variable }} and `{{ literal() }}`',
			'<pre>{{ pre() }}</pre> <kbd>{{ key() }}</kbd> <code>{{ code() }}</code>',
			'<script>{{ script() }}</script>\n\n<style>{{ style() }}</style>',
			'<!-- {{ comment() }} -->',
			'<a title="{{ attr() }}">See details</a>',
			'~~~md\n{{ fenced() }}\nInclude unavailable: example.py\n~~~'
		].join('\n\n'),
		'blank.md': '---\ntitle: Blank\n---\n<script setup>run()</script>\n\n<Demo />',
		'image.md': '---\ntitle: Map\n---\n![Map](map.png)',
		'map.png': 'image',
		'code.md': '---\ntitle: Example\n---\n~~~js\n{{ example() }}\n~~~',
		'draft.md': '---\ndraft: true\n---\n{{ secret() }}'
	});
	const result = await compileDocs(options);
	assert.deepEqual(result.errors, []);
	assert.equal(result.warnings.length, 2);
	assert.match(result.warnings.join('\n'), /blank.md: empty article/);
	assert.match(
		result.warnings.join('\n'),
		/guide.md: unexpanded template call: install\(\), docs.start\(\)/
	);
	assert.deepEqual(result.contentIssues, [
		{ source: 'blank.md', kind: 'empty-article', occurrences: 1 },
		{ source: 'guide.md', kind: 'template-call', target: 'install', occurrences: 2 },
		{ source: 'guide.md', kind: 'template-call', target: 'docs.start', occurrences: 1 }
	]);
	assert.match(result.html.get('/content/guide'), /install\(extras=/);
	assert.doesNotMatch(JSON.stringify(result.manifest), /contentIssues|unexpanded template/);
});

test('counts actual link removals, page fallbacks and include placeholders once per rendering', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'[First](#gone) [Again](#gone) [Source](../README.md)',
			'[Topic]({{< ref "topic.md#old" >}})',
			'{{#include missing.txt}}',
			'{{#include missing.txt}}',
			'~~~rust\n{{#include ../examples/demo.rs}}\n~~~',
			'`Include unavailable: fake.txt`'
		].join('\n\n'),
		'topic.md': '# Topic'
	});
	const compile = createDocsCompiler(options);
	const original = await compile();
	const expected = [
		{ source: 'index.md', kind: 'unavailable-include', target: 'missing.txt', occurrences: 2 },
		{
			source: 'index.md',
			kind: 'unavailable-include',
			target: '../examples/demo.rs',
			occurrences: 1
		},
		{ source: 'index.md', kind: 'removed-link', target: '#gone', occurrences: 2 },
		{ source: 'index.md', kind: 'removed-link', target: '../README.md', occurrences: 1 },
		{ source: 'index.md', kind: 'page-fallback', target: 'topic.md#old', occurrences: 1 }
	];
	assert.deepEqual(original.contentIssues, expected);
	assert.deepEqual((await compile()).contentIssues, expected);
	const preview = await compileDocs({ ...options, preview: true });
	assert.deepEqual(preview.contentIssues, expected);
	assert.deepEqual(preview.warnings, original.warnings);
	assert.match(original.html.get('/'), /href="\/manual\/content\/topic"/);
	const file = path.join(options.rootDir, 'docs/missing.txt');
	await fs.writeFile(file, 'recovered');
	const fixed = await compile([file]);
	assert.deepEqual(fixed.contentIssues, expected.slice(1));
	assert.match(fixed.html.get('/'), /recovered/);
	const restored = await compileDocs({
		...options,
		config: {
			site: { repositoryUrl: 'https://github.com/acme/demo' },
			fragmentAliases: { 'index.md#gone': '#manual', 'topic.md#old': '#topic' }
		}
	});
	assert.deepEqual(restored.contentIssues, [expected[1]]);
});

test('hides leading imports only for fully supported component anchors', async (t) => {
	const declaration = "import Reference from '@site/src/components/reference';";
	const other = "import Other from '@site/src/components/other';";
	const reference = '<Reference id="count">Count</Reference>';
	const options = await fixture(t, {
		'api.md': [declaration, '# API', reference, '~~~js\n' + declaration + '\n~~~'].join('\n\n'),
		'page.mdx': [declaration + '\n' + other, '# Page', reference].join('\n\n')
	});
	const compile = createDocsCompiler({ ...options, config: { staticMdx: true } });
	const result = await compile();
	assert.doesNotMatch(result.html.get('/content/api'), /<p>import Reference/);
	assert.match(result.html.get('/content/api'), /<pre><code[^]*@site\/src\/components\/reference/);
	assert.doesNotMatch(result.html.get('/content/page'), /import Reference/);
	assert.match(result.html.get('/content/page'), /import Other/);
	assert.deepEqual(result.contentIssues, [
		{ source: 'page.mdx', kind: 'mdx-import', occurrences: 1 }
	]);
	const page = path.join(options.rootDir, 'docs/page.mdx');
	await fs.writeFile(
		page,
		[declaration, '# Page', reference, '<Reference id={prop} />'].join('\n\n')
	);
	const mixed = await compile([page]);
	assert.match(mixed.html.get('/content/page'), /import Reference/);
	assert.match(mixed.html.get('/content/page'), /<span id="count">Count<\/span>/);
	assert.deepEqual(mixed.contentIssues, result.contentIssues);
});

test('rechecks static MDX imports and template calls after edits without diagnosing supported tabs', async (t) => {
	const options = await fixture(t, {
		'page.mdx': [
			'import Tabs from "@theme/Tabs"',
			'import TabItem from "@theme/TabItem"',
			'import {\n  DatabaseTab,\n  DatabaseTabs,\n} from "@site/components"',
			'# Guide',
			'{{ start() }}',
			'~~~js\nimport Other from "unrelated"\n~~~'
		].join('\n\n')
	});
	const compile = createDocsCompiler({ ...options, config: { staticMdx: true } });
	const page = path.join(options.rootDir, 'docs/page.mdx');
	const original = await compile();
	assert.deepEqual(original.contentIssues, [
		{ source: 'page.mdx', kind: 'template-call', target: 'start', occurrences: 1 },
		{ source: 'page.mdx', kind: 'mdx-import', occurrences: 1 }
	]);
	assert.match(original.warnings.join('\n'), /page.mdx: MDX import visible/);
	await fs.writeFile(page, '# Guide\n\n`{{ start() }}`');
	const changed = await compile([page]);
	assert.deepEqual(changed.contentIssues, []);
	assert.deepEqual(changed.warnings, []);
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
	const { errors, warnings, contentIssues } = await compileDocs(await fixture(t, files));
	assert.deepEqual(errors, []);
	assert.deepEqual(
		contentIssues.map((item) => item.source),
		['comment.md', 'empty.md']
	);
	assert.equal(warnings.length, Object.keys(files).length + 2);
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

test('Python nested class and member headings retain case without masking duplicate prose', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Reference\n\n## ::: pkg.Job\n\n## Status\n\n## status',
		'pkg/__init__.py': 'class Job:\n    class Status: pass\n    def status(self): pass'
	});
	const result = await compileDocs(options);
	assert.deepEqual(result.warnings, ['index.md: duplicate level 2 heading: status']);
	assert.match(result.html.get('/'), /id="pkg.Job.Status"/);
	assert.match(result.html.get('/'), /id="pkg.Job.status"/);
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

test('links to component IDs in Markdown tables and static MDX across live edits', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Start\n\n[Field](api.md?mode=all#bodylimit) [Other](more.mdx#other)',
		'api.md': [
			'# API',
			'',
			'| Key | Description |',
			'| --- | --- |',
			'| <Reference id="BodyLimit">BodyLimit</Reference> | [See also](#BodyLimit) |'
		].join('\n'),
		'more.mdx': '# More\n\n<Bookmark id="other" />'
	});
	const compile = createDocsCompiler({ ...options, config: { staticMdx: true }, preview: true });
	const original = await compile();
	assert.deepEqual([...original.errors, ...original.warnings], []);
	assert.match(original.html.get('/'), /href="\/manual\/content\/api\?mode=all#BodyLimit"/);
	assert.match(original.html.get('/'), /href="\/manual\/content\/more#other"/);
	assert.match(
		original.html.get('/content/api'),
		/<td><span id="BodyLimit">BodyLimit<\/span><\/td>/
	);
	assert.match(original.html.get('/content/api'), /href="#BodyLimit"/);
	const api = path.join(options.rootDir, 'docs/api.md');
	await fs.writeFile(api, '# API\n\n<Reference id={value}>BodyLimit</Reference>');
	const changed = await compile([api]);
	assert.equal(changed.errors.length, 1);
	assert.equal(changed.unresolved.get('/').issues[0].url, 'api.md?mode=all#bodylimit');
	await fs.writeFile(api, '# API\n\n<Field id="bodylimit">BodyLimit</Field>');
	const restored = await compile([api]);
	assert.deepEqual(restored.errors, []);
	assert.match(restored.html.get('/'), /href="\/manual\/content\/api\?mode=all#bodylimit"/);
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

test('resolves unique short names across directories and checks the actual destination', async (t) => {
	const options = await fixture(t, {
		'01-guide/start.md': [
			'# Start',
			'[State](%24state?mode=all#Deep-state) [Render](@render) [Full](07-@render.md)',
			'[Options](options.html#old) [Alias](settings) [MDX](options.mdx)',
			'[Folder](resources) [Unicode](%E5%85%A5%E9%97%A8) [Broken](options#gone)'
		].join('\n\n'),
		'02-runes/01-$state.md': '# State\n\n## Deep state',
		'03-template/07-@render.md': '# Render',
		'api/02-Options.mdx': '---\nslug: settings\n---\n# Options\n\n## Configure',
		'api/04-resources/README.md': '# Resources',
		'api/入门.md': '# Welcome'
	});
	options.config = {
		staticMdx: true,
		fragmentAliases: { 'api/02-Options.mdx#old': '#configure' }
	};
	const missing = [];
	const { html, errors } = await compileDocs({ ...options, onMissing: (r) => missing.push(r) });
	const article = html.get('/content/guide/start');
	assert.match(article, /href="\/manual\/content\/runes\/state\?mode=all#deep-state"/);
	assert.equal(article.match(/href="\/manual\/content\/template\/render"/g).length, 2);
	assert.match(article, /href="\/manual\/content\/api\/settings#configure"/);
	assert.equal(article.match(/href="\/manual\/content\/api\/settings"/g).length, 2);
	assert.match(article, /href="\/manual\/content\/api\/resources"/);
	assert.ok(
		findOne(
			(node) => node.attribs.href === '/manual/content/api/入门',
			parseDocument(article).children
		)
	);
	assert.deepEqual(errors, ['01-guide/start.md: heading link target not found: options#gone']);
	assert.deepEqual(
		missing.map((r) => r.target),
		['api/02-Options.mdx']
	);
});

test('short names respect local files, explicit destinations and path boundaries', async (t) => {
	const options = await fixture(t, {
		'guide/start.md': [
			'# Start',
			'[Sibling](local) [File](asset) [Site](remote) [Old](old) [Source](code)',
			'[Legacy](moved.md#old) [Reference](reference)',
			'[Draft](private) [MDX](skip) [Link](linked) [Directory](empty)',
			'[Relative](./topic) [Wrong](wrong/topic) [Root](/topic) [Encoded](wrong%2Ftopic)',
			'[Index](README) [Different format](topic.mdx) ![Image](topic)',
			'[reference]: https://example.org/ref'
		].join('\n\n'),
		'guide/asset': 'File',
		'guide/local.md': '# Sibling',
		'guide/private.md': '---\ndraft: true\n---\n# Draft',
		'guide/skip.mdx': '# Skipped',
		'guide/empty/child.md': '# Child',
		'api/topic.md': '# Topic',
		'api/README.md': '# API',
		...Object.fromEntries(
			[
				'local',
				'asset',
				'remote',
				'old',
				'code',
				'moved',
				'reference',
				'private',
				'skip',
				'linked',
				'empty'
			].map((name) => ['api/' + name + '.md', '# ' + name])
		)
	});
	await fs.symlink('../api/topic.md', path.join(options.rootDir, 'docs/guide/linked'));
	options.config = {
		site: { repositoryUrl: 'https://github.com/acme/manual' },
		externalLinks: { 'guide/remote': 'https://example.org/remote' },
		repositoryLinks: { 'guide/code': 'examples/' },
		redirects: { '/guide/old': 'guide/local.md' },
		fragmentAliases: { 'guide/moved.md#old': 'guide/local.md#sibling' }
	};
	const { html, errors } = await compileDocs(options);
	const article = html.get('/content/guide/start');
	assert.equal(article.match(/href="\/manual\/content\/guide\/local"/g).length, 2);
	assert.match(article, /href="\/manual\/content\/guide\/local#sibling"/);
	assert.match(article, /href="\/manual\/content\/guide\/asset"/);
	assert.match(article, /href="https:\/\/example.org\/remote"/);
	assert.match(article, /href="https:\/\/example.org\/ref"/);
	assert.match(article, /href="https:\/\/github.com\/acme\/manual\/tree\/HEAD\/examples"/);
	assert.doesNotMatch(article, /href="\/manual\/content\/api/);
	assert.equal(errors.length, 11);
	assert.match(errors.join(), /Image target not found: topic/);
});

test('short names stay in one edition and become ambiguous or resolve again on edits', async (t) => {
	const options = await fixture(t, {
		'guide/start.md': '# Start\n\n[Setup](setup) [Other](nur)',
		'api/01-setup.md': '# Setup',
		'de/guide/start.md': '# Anfang\n\n[Setup](setup)',
		'de/info/02-setup.md': '# Einrichten',
		'de/info/nur.md': '# Nur',
		'v1/guide/start.md': '# Older\n\n[Setup](setup)'
	});
	options.config = { locales: ['en', 'de'], versions: ['current', 'v1'] };
	const compile = createDocsCompiler({ ...options, preview: true });
	const first = await compile();
	const route = '/content/guide/start';
	assert.match(first.html.get(route), /href="\/manual\/content\/api\/setup"/);
	assert.match(
		first.html.get('/content/de/guide/start'),
		/href="\/manual\/content\/de\/info\/setup"/
	);
	assert.equal(first.errors.length, 2);
	const collision = path.join(options.rootDir, 'docs/guide/02-SETUP.md');
	await fs.writeFile(collision, '---\nslug: other\n---\n# Conflict');
	const conflict = await compile([collision]);
	assert.equal(conflict.errors.length, 3);
	assert.doesNotMatch(conflict.html.get(route), /href="\/manual\/content\/api\/setup"/);
	assert.deepEqual(
		conflict.unresolved.get(route).issues.map((r) => r.url),
		['setup', 'nur']
	);
	await fs.unlink(collision);
	const restored = await compile([collision]);
	assert.equal(restored.html.get(route), first.html.get(route));
});

test('clean URLs keep assets and landings and never guess the first page in a directory', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Manual\n\n[File](/docs/notice) [Landing](guide) [Topic](topic/) [Missing](api/) ![Picture](/docs/topic)',
		notice: 'text',
		'notice.md': '---\nslug: notice-page\n---\n# Notice',
		'guide/index.md': '# Landing',
		'guide.md': '---\nslug: guide-page\n---\n# Guide',
		'api/client.md': '# Client',
		'topic.md': '# Topic'
	});
	const { html, assets, errors } = await compileDocs(options);
	assert.deepEqual([...assets.keys()], ['notice']);
	assert.match(html.get('/'), /href="\/manual\/content\/guide">Landing/);
	assert.match(html.get('/'), /href="\/manual\/content\/topic">Topic/);
	assert.equal(errors.length, 2);
	assert.match(errors.join(), /link target not found: api\//);
	assert.match(errors.join(), /Image target not found: \/docs\/topic/);
});

test('a renamed checkout copy preserves the original guide prefix unless a local folder owns it', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Home\n\n[Install](/guide/index.html?mode=all#install) [API](/guide/api.md)\n\n## Install',
		'api.md': '# Reference'
	});
	options.config = { site: { repositoryPath: 'packages/guide' } };
	const { errors, html } = await compileDocs(options);
	assert.deepEqual(errors, []);
	assert.match(html.get('/'), /href="\/manual\/\?mode=all#install">Install/);
	assert.match(html.get('/'), /href="\/manual\/content\/api">API/);
	const guide = path.join(options.rootDir, 'docs/guide');
	await fs.mkdir(guide);
	await fs.writeFile(path.join(guide, 'api.md'), '# Local');
	const local = await compileDocs(options);
	assert.match(local.html.get('/'), /href="\/manual\/content\/guide\/api">API/);
	assert.equal(local.errors.length, 1);
	assert.match(local.errors[0], /guide\/index\.html/);
});

test('resolves clean URLs and directory indexes through published pages and anchors', async (t) => {
	const options = await fixture(t, {
		'_index.md': [
			'# Home',
			'[Guide](guide/index.html?mode=all#Setup) [Section](/docs/guide/index/)',
			'[Chapter](/guide/first%20steps/#old) [Output](/content/manual/start/index.html)',
			'[Version](/docs/release-v1.2/) [Contents](/content/)',
			'[Contact](contact/index.html) [Root](/docs/#home) [Slug](/manual/start/)'
		].join('\n\n'),
		'guide/README.md': '---\nslug: manual\n---\n# Guide\n\n## Setup\n\n[Home](../index.html)',
		'guide/first steps.md':
			'---\nslug: start\n---\n# Start\n\n## New\n\n[Up](./index.html#setup) [Root](/docs)',
		'release-v1.2.md': '# Release',
		'contact.md': '# Contact'
	});
	options.config = { fragmentAliases: { 'guide/first steps.md#old': '#new' } };
	const { html, errors, warnings, redirects, assets } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	assert.equal(redirects.size, 0);
	assert.equal(assets.size, 0);
	const home = html.get('/');
	assert.match(home, /href="\/manual\/content\/manual\?mode=all#setup">Guide/);
	assert.match(home, /href="\/manual\/content\/manual">Section/);
	assert.match(home, /href="\/manual\/content\/manual\/start#new">Chapter/);
	assert.match(home, /href="\/manual\/content\/manual\/start">Output/);
	assert.match(home, /href="\/manual\/content\/manual\/start">Slug/);
	assert.match(home, /href="\/manual\/content\/release-v1-2">Version/);
	assert.match(home, /href="\/manual\/content">Contents/);
	assert.match(home, /href="\/manual\/content\/contact">Contact/);
	assert.match(home, /href="\/manual\/#home">Root/);
	assert.match(html.get('/content/manual'), /href="\/manual\/">Home/);
	assert.match(html.get('/content/manual/start'), /href="\/manual\/content\/manual#setup">Up/);
	assert.match(html.get('/content/manual/start'), /href="\/manual\/">Root/);
});

test('missing landing filenames use the published folder and validate its actual headings', async (t) => {
	const options = await fixture(t, {
		'README.md': '# Manual\n\n[Guide](/docs/CI%20guide/index.md?mode=all#Setup)',
		'CI guide/README.md': '---\nslug: checks\n---\n# Integration\n\n## Setup',
		'CI guide/topic.md': [
			'# Topic',
			'[Home](../index.md#manual) [Local](./_index.md#setup) [Wrong](index.md#gone)',
			'[Other](../api/README.md) [MDX](../extra/content.md)'
		].join('\n\n'),
		'api/index.md': '# API',
		'extra/_index.mdx': '# Extra'
	});
	options.config = { staticMdx: true };
	const missing = [];
	const result = await compileDocs({ ...options, onMissing: (item) => missing.push(item) });
	assert.match(result.html.get('/'), /href="\/manual\/content\/checks\?mode=all#setup"/);
	const topic = result.html.get('/content/checks/topic');
	assert.match(topic, /href="\/manual\/#manual">Home/);
	assert.match(topic, /href="\/manual\/content\/checks#setup">Local/);
	assert.match(topic, /href="\/manual\/content\/api">Other/);
	assert.match(topic, /href="\/manual\/content\/extra">MDX/);
	assert.deepEqual(result.errors, [
		'CI guide/topic.md: heading link target not found: index.md#gone'
	]);
	assert.deepEqual(
		missing.map(({ target }) => target),
		['CI guide/README.md']
	);
});

test('landing recovery respects explicit destinations and inaccessible or missing pages', async (t) => {
	const options = await fixture(t, {
		'README.md': [
			'# Home',
			'[Moved](index.md) [Hosted](guide/index.md) [Edited](guide/content.md)',
			'[Draft](planned/index.md) [Disabled](guide/index.mdx) [Symlink](guide/_index.md)',
			'[Empty](bare/index.md) [Unknown](missing/index.md) [Encoded](planned%2FREADME.md)',
			'[Private](.hidden/../_index.md) [Outside](../../index.md)'
		].join('\n\n'),
		'guide/README.md': '# Guide',
		'guide/index.mdx': '# Skipped',
		'planned/content.md': '# Public',
		'planned/index.md': '---\ndraft: true\n---\n# Secret',
		'bare/child.md': '# Child',
		'new.md': '# Replacement'
	});
	await fs.symlink('../new.md', path.join(options.rootDir, 'docs/guide/_index.md'));
	options.config = {
		fragmentAliases: { 'index.md': 'new.md#replacement' },
		externalLinks: { 'guide/index.md': 'https://example.org/guide' },
		linkRepairs: [{ source: 'README.md', kind: 'link', from: 'guide/content.md', to: 'new.md' }]
	};
	const { html, errors } = await compileDocs(options);
	assert.match(html.get('/'), /href="\/manual\/content\/new#replacement">Moved/);
	assert.match(html.get('/'), /href="https:\/\/example.org\/guide">Hosted/);
	assert.match(html.get('/'), /href="\/manual\/content\/new">Edited/);
	assert.deepEqual(
		errors.map((msg) => msg.split('not found: ')[1]),
		[
			'planned/index.md',
			'guide/index.mdx',
			'guide/_index.md',
			'bare/index.md',
			'missing/index.md',
			'planned%2FREADME.md',
			'.hidden/../_index.md',
			'../../index.md'
		]
	);
});

test('landing aliases respect case variants of other pages and drafts on every filesystem', async (t) => {
	const options = await fixture(t, {
		'README.md': '# Home',
		'topic.md': '# Topic\n\n[Home](readme.md) [Other](api/readme.md) [Draft](hidden/INDEX.md)',
		'api/index.md': '# API',
		'api/README.md': '# Other',
		'hidden/content.md': '# Visible',
		'hidden/index.md': '---\ndraft: true\n---\n# Private'
	});
	const result = await compileDocs(options);
	assert.match(result.html.get('/content/topic'), /href="\/manual\/">Home/);
	assert.deepEqual(result.errors, [
		'topic.md: link target not found: api/readme.md',
		'topic.md: link target not found: hidden/INDEX.md'
	]);
});

test('preview switches between the actual file and a folder landing on edits', async (t) => {
	const options = await fixture(t, {
		'start.md': '# Start\n\n[Guide](guide/index.md)',
		'guide/README.md': '---\nslug: intro\n---\n# Guide'
	});
	const compile = createDocsCompiler({ ...options, preview: true });
	const index = path.join(options.rootDir, 'docs/guide/index.md');
	const route = '/content/start';
	const initial = await compile();
	assert.match(initial.html.get(route), /href="\/manual\/content\/intro"/);
	await fs.writeFile(index, '# Actual');
	assert.match((await compile([index])).html.get(route), /href="\/manual\/content\/guide"/);
	await fs.writeFile(index, '---\ndraft: true\n---\n# Private');
	assert.equal((await compile([index])).unresolved.get(route).issues[0].url, 'guide/index.md');
	await fs.unlink(index);
	assert.equal((await compile([index])).html.get(route), initial.html.get(route));
});

test('clean links track new landings, file collisions and removed indexes on edits', async (t) => {
	const options = await fixture(t, {
		'README.md':
			'# Home\n\n[Folder](guide/) [Index](guide/index.html) [File](guide.html) [Site](/guide/)',
		'guide.md': '# Overview',
		'guide/child.md': '# Child\n\n[Parent](index.html)',
		'other.md': '# Redirect'
	});
	options.config = { redirects: { '/guide': 'other.md' } };
	const compile = createDocsCompiler(options);
	const original = await compile();
	assert.match(original.html.get('/content/guide/child'), /href="\/manual\/content\/other"/);
	const landing = path.join(options.rootDir, 'docs/guide/_index.md');
	await fs.writeFile(landing, '# Landing');
	const next = await compile([landing]);
	assert.deepEqual(next.errors, []);
	assert.match(next.html.get('/'), /href="\/manual\/content\/guide">Folder/);
	assert.match(next.html.get('/'), /href="\/manual\/content\/other">Index/);
	assert.match(next.html.get('/'), /href="\/manual\/content\/other">Site/);
	assert.match(next.html.get('/'), /href="\/manual\/content\/other">File/);
	delete options.config.redirects;
	const local = await compile();
	assert.match(local.html.get('/'), /href="\/manual\/content\/guide-overview">File/);
	assert.match(local.html.get('/'), /href="\/manual\/content\/guide">Index/);
	assert.match(local.html.get('/content/guide/child'), /href="\/manual\/content\/guide">Parent/);
	await fs.unlink(landing);
	const restored = await compile([landing]);
	assert.deepEqual(restored.html, (await compileDocs(options)).html);
	assert.deepEqual(restored.errors, []);
});

test('clean URL fallbacks protect drafts, ambiguous stems, real HTML and missing anchors', async (t) => {
	const options = await fixture(t, {
		'README.md': [
			'# Home',
			'[Hidden](api/private/index.html) [Unknown](api/missing/index.html)',
			'[Ambiguous](item/) [HTML](real/index.html) [Static](/public/index.html)',
			'[Missing](real/#missing) ![Image](real/index.html) [Docs](/docs/)'
		].join('\n\n'),
		'api/private/_index.md': '---\ndraft: true\n---\n# Secret',
		'item.md': '---\nslug: first\n---\n# First',
		'item.mdx': '---\nslug: second\n---\n# Second',
		'real/README.md': '# Real',
		'real/index.html': 'HTML',
		'public/README.md': '# Public',
		'../static/public/index.html': 'Static',
		'docs.md': '# Nested docs'
	});
	options.config = { staticMdx: true, externalLinks: { 'api/*': 'https://example.org/api/' } };
	const { errors, html, assets } = await compileDocs(options);
	assert.match(html.get('/'), /href="\/manual\/content\/docs">Docs/);
	assert.match(html.get('/'), /href="https:\/\/example.org\/api\/missing\/index.html"/);
	assert.doesNotMatch(html.get('/'), /example.org\/api\/private/);
	assert.equal(errors.length, 6);
	assert.match(errors.join(), /link target not found: api\/private\/index.html/);
	assert.match(errors.join(), /link target not found: item\//);
	assert.match(errors.join(), /link target not found: real\/index.html/);
	assert.match(errors.join(), /link target not found: \/public\/index.html/);
	assert.match(errors.join(), /heading link target not found: real\/#missing/);
	assert.match(errors.join(), /Image target not found: real\/index.html/);
	assert.equal(assets.size, 0);
});

test('recovers complete Markdown filenames before looking for unrelated short names', async (t) => {
	const options = await fixture(t, {
		'configuration/remotes.md': [
			'# Remotes',
			'[Local](./scripts.md) [Bare](scripts.md) [Absolute](/CONFIGURATION/scripts.MD)',
			'[Root](/docs/Configuration/SCRIPTS.md?mode=all#Setup)',
			'[Other](../API/first%20steps.mDx#old) [Broken](./scripts.md#gone)'
		].join('\n\n'),
		'configuration/Scripts.md': '---\nslug: tasks\n---\n# Scripts\n\n## Setup',
		'elsewhere/scripts.md': '# Other scripts',
		'api/First Steps.MDX': '# First Steps\n\n## Install'
	});
	options.config = {
		staticMdx: true,
		fragmentAliases: { 'api/First Steps.MDX#old': '#install' }
	};
	const missing = [];
	const result = await compileDocs({ ...options, onMissing: (link) => missing.push(link) });
	const article = result.html.get('/content/configuration/remotes');
	assert.equal(article.match(/href="\/manual\/content\/configuration\/tasks"/g)?.length, 3);
	assert.match(article, /href="\/manual\/content\/configuration\/tasks\?mode=all#setup"/);
	assert.match(article, /href="\/manual\/content\/api\/first-steps#install"/);
	assert.deepEqual(result.errors, [
		'configuration/remotes.md: heading link target not found: ./scripts.md#gone'
	]);
	assert.deepEqual(
		missing.map((link) => link.target),
		['configuration/Scripts.md']
	);
});

test('filename recovery distinguishes the standalone content tree from unrelated static files', async (t) => {
	const options = await fixture(t, {
		'../static/content/index.md':
			'# Start\n\n[Guide](/content/guide/readme.md) [Other](/other.md) [MDX](./Guide/Intro.MDX)',
		'../static/content/Guide/README.md': '# Guide',
		'../static/content/Guide/Intro.md': '---\nslug: overview\n---\n# Overview',
		'../static/content/Guide/intro.mdx': '# Intro',
		'../static/content/Other.md': '# Other',
		'../static/other.md': 'Unrelated'
	});
	const result = await compileDocs({
		...options,
		contentDir: 'static/content',
		config: { staticMdx: true }
	});
	assert.match(result.html.get('/'), /href="\/manual\/content\/guide">Guide/);
	assert.match(result.html.get('/'), /href="\/manual\/content\/guide\/intro">MDX/);
	assert.deepEqual(result.errors, ['index.md: link target not found: /other.md']);
});

test('filename recovery keeps explicit choices and never guesses a different extension or directory', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Start',
			'[Exact](Guide/Install.md) [Reviewed](guide/install.md) [Hosted](guide/INSTALL.md)',
			'[Alias](guide/install.MD#old) [Renamed](/old.md)',
			'[MDX](./guide/install.mdx) [Scoped](./install.md) [Wrong](wrong/install.md)'
		].join('\n\n'),
		'Guide/Install.md': '# Install',
		'Old.md': '# Old',
		'new.md': '# New'
	});
	const repair = { source: 'index.md', kind: 'link', to: 'new.md' };
	options.config = {
		linkRepairs: [
			{ ...repair, from: 'guide/install.md' },
			{ ...repair, from: 'Guide/Install.md' }
		],
		externalLinks: { 'guide/INSTALL.md': 'https://example.org/install' },
		fragmentAliases: { 'guide/install.MD#old': 'new.md#new' },
		redirects: { '/old.md': 'new.md' }
	};
	const { html, errors } = await compileDocs(options);
	assert.match(html.get('/'), /href="\/manual\/content\/guide\/install">Exact/);
	assert.match(html.get('/'), /href="\/manual\/content\/new">Reviewed/);
	assert.match(html.get('/'), /href="https:\/\/example.org\/install">Hosted/);
	assert.match(html.get('/'), /href="\/manual\/content\/new#new">Alias/);
	assert.match(html.get('/'), /href="\/manual\/content\/new">Renamed/);
	assert.deepEqual(
		errors.map((error) => error.split('not found: ')[1]),
		['./guide/install.mdx', './install.md', 'wrong/install.md']
	);
});

test('filename recovery excludes private, skipped and normalized paths on every filesystem', async (t) => {
	const links = [
		'./private.md',
		'./disabled.mdx',
		'./jump/page.md',
		'./linked.md',
		'.hidden/../page.md',
		'other/../page.md',
		'api%2Fpage.md',
		'%2e/page.md'
	];
	const options = await fixture(t, {
		'index.md':
			'# Start\n\n[Outside](../page.md) ' + links.map((url) => '[Link](' + url + ')').join(' '),
		'Private.md': '---\ndraft: true\n---\n# Private',
		'Disabled.mdx': '# Skipped',
		'Page.md': '# Page',
		'api/Page.md': '# More',
		'elsewhere/private.md': '# Unrelated'
	});
	const docs = path.join(options.rootDir, 'docs');
	await fs.symlink('Page.md', path.join(docs, 'Linked.md'));
	await fs.symlink('api', path.join(docs, 'Jump'));
	const { errors, linkWarnings } = await compileDocs(options);
	assert.match(linkWarnings.join(), /outside the documentation folder.*\.\.\/page\.md/);
	assert.deepEqual(
		errors.map((error) => error.split('not found: ')[1]),
		links
	);
});

test('filename recovery never chooses between case-colliding files or a draft', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Start\n\n[Exact](Guide.md) [Ambiguous](./guide.md) [Bare](guide.md)',
		'Guide.md': '---\nslug: original\n---\n# Original'
	});
	const docs = path.join(options.rootDir, 'docs');
	if (await fs.stat(path.join(docs, 'guide.md')).catch(() => undefined))
		return t.skip('Requires a filesystem supporting two case variants in one directory');
	const compile = createDocsCompiler(options);
	const collision = path.join(docs, 'GUIDE.md');
	assert.deepEqual((await compile()).errors, []);
	for (const text of ['---\nslug: other\n---\n# Other', '---\ndraft: true\n---\n# Private']) {
		await fs.writeFile(collision, text);
		const result = await compile([collision]);
		assert.match(result.html.get('/'), /href="\/manual\/content\/original">Exact/);
		assert.deepEqual(result.errors, [
			'index.md: link target not found: ./guide.md',
			'index.md: link target not found: guide.md'
		]);
	}
	await fs.unlink(collision);
	assert.deepEqual((await compile([collision])).errors, []);
});

test('filename recovery tracks case-only renames and draft changes in preview', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Start\n\n[Guide](./guide.md#start)',
		'Guide.md': '# Start'
	});
	const compile = createDocsCompiler({ ...options, preview: true });
	const before = path.join(options.rootDir, 'docs/Guide.md');
	const after = path.join(options.rootDir, 'docs/GUIDE.md');
	assert.match((await compile()).html.get('/'), /href="\/manual\/content\/guide#start"/);
	await fs.rename(before, after);
	await fs.writeFile(after, '---\nslug: updated\n---\n# Start');
	assert.match(
		(await compile([before, after])).html.get('/'),
		/href="\/manual\/content\/updated#start"/
	);
	await fs.writeFile(after, '---\ndraft: true\n---\n# Start');
	assert.equal((await compile([after])).unresolved.get('/').issues[0].url, './guide.md#start');
	await fs.writeFile(after, '# Start');
	assert.deepEqual((await compile([after])).html, (await compileDocs(options)).html);
});

test('a single watch event after a case-only directory rename drops the old spelling', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Start\n\n[Guide](guides/topic.md) ![Logo](guides/logo.png)',
		'Guides/Topic.md': '# Guide',
		'Guides/Logo.png': 'logo'
	});
	const compile = createDocsCompiler({ ...options, preview: true });
	const before = path.join(options.rootDir, 'docs/Guides');
	const after = path.join(options.rootDir, 'docs/GUIDES');
	assert.deepEqual((await compile()).errors, []);
	await fs.rename(before, after);
	await fs.writeFile(path.join(after, 'Topic.md'), '# Updated');
	const result = await compile([after]);
	assert.deepEqual(result.errors, []);
	assert.deepEqual(result.assets, (await compileDocs(options)).assets);
	await fs.rename(after, before);
	const restored = await compile([path.join(before, 'Topic.md')]);
	assert.deepEqual(restored.html, (await compileDocs(options)).html);
	assert.deepEqual(restored.errors, []);
});

test('matches case variants of complete clean paths only when unambiguous', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'[Advanced](/using_advanced/#options) [Folder](/api_docs/index.html)',
			'[Exact](Client_Info/) [Ambiguous](client_info/) [Draft](draft_page/)',
			'[Wrong directory](other/using_advanced/)'
		].join('\n\n'),
		'USING_ADVANCED.md': '# Advanced\n\n## Options',
		'API_Docs/_index.md': '# API',
		'Client_Info.md': '---\nslug: first\n---\n# First',
		'CLIENT_INFO.mdx': '---\nslug: second\n---\n# Second',
		'Draft_Page.md': '# Public',
		'DRAFT_PAGE.mdx': '---\ndraft: true\n---\n# Hidden'
	});
	options.config = { staticMdx: true };
	const { html, errors } = await compileDocs(options);
	assert.match(html.get('/'), /href="\/manual\/content\/using-advanced#options">Advanced/);
	assert.match(html.get('/'), /href="\/manual\/content\/api-docs">Folder/);
	assert.match(html.get('/'), /href="\/manual\/content\/first">Exact/);
	assert.deepEqual(errors, [
		'index.md: link target not found: client_info/',
		'index.md: link target not found: draft_page/',
		'index.md: link target not found: other/using_advanced/'
	]);
});

test('resolves children from a landing page before unrelated siblings with the same slug', async (t) => {
	const options = await fixture(t, {
		'guide/_index.md':
			'# Guide\n\n[Local](setup/) [Root](../setup/) [Output](start/) [Sibling](extend/)',
		'guide/setup.md': '---\nslug: start\n---\n# Local',
		'extend/index.md': '# Extend',
		'setup.md': '# Root'
	});
	const { html, errors } = await compileDocs(options);
	assert.deepEqual(errors, []);
	const guide = html.get('/content/guide');
	assert.match(guide, /href="\/manual\/content\/guide\/start">Local/);
	assert.match(guide, /href="\/manual\/content\/guide\/start">Output/);
	assert.match(guide, /href="\/manual\/content\/setup">Root/);
	assert.match(guide, /href="\/manual\/content\/extend">Sibling/);
});

test('retries directory-relative links and images only inside the Markdown tree', async (t) => {
	const options = await fixture(t, {
		'guide/topic.md': [
			'# Topic',
			'[API](../../api/client/#connect) ![Light](../../img/light%20mode.png?v=2)',
			'![Private](../../../img/light%20mode.png) ![Link](../../img/link.png)',
			'![Hidden](../../.private.png) ![Other](../../secret.txt) [Outside](../../../api/client/)'
		].join('\n\n'),
		'guide/README.md': '# Guide\n\n[Outside](../../api/client/)',
		'api/client.md': '# Client\n\n## Connect',
		'img/light mode.png': 'image',
		'.private.png': 'hidden',
		'secret.txt': 'secret',
		'../outside.png': 'private'
	});
	await fs.symlink('../../outside.png', path.join(options.rootDir, 'docs/img/link.png'));
	const { html, assets, errors } = await compileDocs(options);
	const topic = html.get('/content/guide/topic');
	assert.match(topic, /href="\/manual\/content\/api\/client#connect"/);
	assert.match(topic, /src="\/manual\/content\/img\/light%20mode.png\?v=2"/);
	assert.deepEqual([...assets.keys()], ['img/light mode.png']);
	assert.equal(errors.length, 6);
	assert.match(errors.join(), /README\.md: link target not found/);
});

test('landing images retry the full public path beside the source and track changes', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home\n\n<img src="../../logo.png?v=2#top" alt="Logo">',
		'logo.png': 'local',
		'../logo.png': 'outside',
		'guide/README.md': '# Guide\n\n![Setup](../img/quick%20start.svg) ![Logo](../logo.png)',
		'guide/logo.png': 'other',
		'guide/img/quick start.svg': '<svg/>'
	});
	const compile = createDocsCompiler({ ...options, preview: true });
	const first = await compile();
	assert.deepEqual([...first.errors, ...first.warnings], []);
	assert.equal(first.unresolved.size, 0);
	const logo = path.join(options.rootDir, 'docs/logo.png');
	assert.equal(first.assets.get('logo.png'), logo);
	assert.match(first.html.get('/'), /src="\/manual\/content\/logo.png\?v=2#top"/);
	const topic = first.html.get('/content/guide');
	assert.match(topic, /src="\/manual\/content\/guide\/img\/quick%20start.svg"/);
	assert.match(topic, /src="\/manual\/content\/logo.png"/);
	assert.deepEqual([...first.assets.keys()].sort(), ['guide/img/quick start.svg', 'logo.png']);
	await fs.unlink(logo);
	const changed = await compile([logo]);
	assert.equal(changed.unresolved.get('/').issues[0].url, '../../logo.png?v=2#top');
	assert.match(changed.html.get('/content/guide'), /src="\/manual\/content\/guide\/logo.png"/);
	await fs.writeFile(logo, 'restored');
	const restored = await compile([logo]);
	assert.deepEqual(restored.html, first.html);
	assert.deepEqual(restored.assets, first.assets);
});

test('landing image recovery keeps reviewed repairs and never searches by basename or follows links', async (t) => {
	const options = await fixture(t, {
		'README.md': [
			'# Manual',
			'![Reviewed](../../logo.png) [Download](../../logo.png) ![Moved](../old/logo.png)',
			'![Hidden](../.secret.png) ![File](../sample.txt) ![Symlink](../link.png)',
			'![Folder](../../jump/logo.png) ![Escape](../../old/../logo.png)',
			'![Encoded](%2e%2e/logo.png) ![Separator](../img%2Flogo.png) ![External](../outside.png)'
		].join('\n\n'),
		'logo.png': 'local',
		'img/logo.png': 'reviewed',
		'.secret.png': 'private',
		'sample.txt': 'private',
		'../outside.png': 'outside',
		'guide/index.md': '# Guide\n\n![Blocked](../link.png)',
		'guide/link.png': 'shadow'
	});
	const docs = path.join(options.rootDir, 'docs');
	await fs.symlink('../outside.png', path.join(docs, 'link.png'));
	await fs.symlink('img', path.join(docs, 'jump'));
	options.config = {
		linkRepairs: [
			{ source: 'README.md', kind: 'image', from: '../../logo.png', to: 'img/logo.png' }
		]
	};
	const { html, assets, errors } = await compileDocs(options);
	assert.match(html.get('/'), /src="\/manual\/content\/img\/logo.png" alt="Reviewed"/);
	assert.deepEqual([...assets.keys()], ['img/logo.png']);
	assert.equal(errors.length, 11);
	assert.ok(errors.includes('guide/index.md: Image target not found: ../link.png'));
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

test('Prettier example renders tab labels, notices and versions while retaining fenced examples', async (t) => {
	const options = await fixture(t, {
		'install.md': [
			'# Install',
			'import Tabs from "@theme/Tabs";',
			'import TabItem from "@theme/TabItem";',
			'<Tabs groupId="package-manager">',
			'<TabItem value="npm">',
			'',
			'```sh',
			'npm install prettier@%PRETTIER_VERSION%',
			'```',
			'</TabItem>',
			'<TabItem value="module" label="Module worker">',
			'',
			':::tip[Another tip]',
			'',
			'Use %PRETTIER_VERSION% here.',
			':::',
			'</TabItem>',
			'</Tabs>',
			'',
			'- CLI',
			'',
			'  :::tip',
			'',
			'  You can use this flag multiple times.',
			'',
			'  :::',
			'',
			'~~~~',
			'<TabItem value="literal">',
			':::warning',
			'~~~~'
		].join('\n')
	});
	options.config = { plugins: prettierConfig.plugins };
	options.pluginRoot = path.resolve(import.meta.dirname, '../examples/prettier');
	const { html, manifest, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const article = html.get('/content/install');
	for (const label of ['npm', 'Module worker', 'Another tip', 'Tip'])
		assert.ok(article.includes('<strong>' + label + '</strong>'));
	assert.match(article, /&lt;TabItem value=.*literal/);
	assert.match(article, /:::warning/);
	assert.match(article, /data-ms-tabs="package-manager"/);
	assert.match(article, /data-ms-notice="tip"/);
	assert.doesNotMatch(JSON.stringify(manifest.searchIndex), /package-manager/);
	const search = JSON.stringify(manifest.searchIndex);
	for (const output of [article, search]) {
		assert.doesNotMatch(output, /@theme|%PRETTIER_VERSION%|:::tip/);
		assert.ok(output.includes(prettierConfig.plugins[0].options.version));
	}
});

test('recovers missing site prefixes on Markdown and HTML images at their real paths', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home\n\n![Screen](/project/images/guide/shot%201.webp?size=2#light)',
		'api/page.md': [
			'# API',
			'<img alt="Diagram" src="/v1.2/en/assets/diagram.svg#graph">',
			'![Again](/project/images/guide/shot%201.webp)'
		].join('\n\n'),
		'images/guide/shot 1.webp': 'screen',
		'assets/diagram.svg': '<svg/>',
		'images/guide/unused.png': 'unused',
		'draft.md': '---\ndraft: true\n---\n# Draft\n\n![Private](/project/images/private.png)',
		'images/private.png': 'private'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.match(
		result.html.get('/'),
		/src="\/manual\/content\/images\/guide\/shot%201.webp\?size=2#light"/
	);
	assert.match(
		result.html.get('/content/api/page'),
		/src="\/manual\/content\/assets\/diagram.svg#graph"/
	);
	assert.deepEqual([...result.assets.keys()].sort(), [
		'assets/diagram.svg',
		'images/guide/shot 1.webp'
	]);
	const preview = await compileDocs({ ...options, preview: true });
	assert.equal(preview.unresolved.size, 0);
	assert.deepEqual(preview.html, result.html);
	assert.deepEqual(preview.assets, result.assets);
});

test('image prefix recovery rechecks exact paths and ambiguous suffixes during preview', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home\n\n![Screen](/book/v2/images/shot.png)',
		'images/shot.png': 'short'
	});
	const compile = createDocsCompiler({ ...options, preview: true });
	const original = await compile();
	assert.deepEqual([...original.assets.keys()], ['images/shot.png']);
	const write = async (name) => {
		const file = path.join(options.rootDir, 'docs', name);
		await fs.mkdir(path.dirname(file), { recursive: true });
		await fs.writeFile(file, name);
		return file;
	};
	const other = await write('v2/images/shot.png');
	const conflict = await compile([other]);
	assert.equal(conflict.unresolved.get('/').issues[0].url, '/book/v2/images/shot.png');
	assert.equal(conflict.assets.size, 0);
	const exact = await write('book/v2/images/shot.png');
	const restored = await compile([exact]);
	assert.deepEqual([...restored.assets.keys()], ['book/v2/images/shot.png']);
	assert.equal(restored.unresolved.size, 0);
	await fs.unlink(exact);
	await fs.unlink(other);
	assert.deepEqual((await compile([exact, other])).html, original.html);
});

test('image prefix recovery respects static files, image roots and reviewed repairs', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Home',
			'![Static](/book/img/site.png) ![Root](/book/img/root.png)',
			'![Review](/book/img/review.png) ![Recovered](/book/img/local.png)'
		].join('\n\n'),
		'../static/book/img/site.png': 'site',
		'../website/book/img/root.png': 'root',
		'img/site.png': 'other',
		'img/root.png': 'other',
		'img/review.png': 'other',
		'img/local.png': 'local',
		'manual.png': 'chosen'
	});
	options.config = {
		imageRoot: '../website',
		linkRepairs: [
			{ source: 'index.md', kind: 'image', from: '/book/img/review.png', to: 'manual.png' }
		]
	};
	const { html, assets, errors } = await compileDocs(options);
	assert.deepEqual(errors, []);
	assert.match(html.get('/'), /src="\/manual\/book\/img\/site.png"/);
	assert.equal(
		assets.get('book/img/root.png'),
		path.join(options.rootDir, 'website/book/img/root.png')
	);
	assert.deepEqual([...assets.keys()].sort(), ['book/img/root.png', 'img/local.png', 'manual.png']);
});

test('image prefix recovery never guesses by filename or bypasses unsafe paths', async (t) => {
	const missing = [
		'/old/logo.png',
		'old/img/logo.png',
		'/old/img/file.pdf',
		'/old/.hidden/img/logo.png',
		'/old/node_modules/img/logo.png',
		'/old/jump/../img/logo.png',
		'/old/jump/%2e%2e/img/logo.png',
		'/old%2Fimg/logo.png',
		'/old/%5C/img/logo.png',
		'/old/%252F/img/logo.png',
		'/old//img/logo.png',
		'/old/img/logo.png/',
		'/linked/img/logo.png',
		'/old/img/alias.png',
		'/old/linked/img/logo.png',
		'/old/img/external.png'
	];
	const options = await fixture(t, {
		'index.md': [
			'# Home',
			'[Download](/old/img/logo.png)',
			...missing.map((url) => '![Test](' + url + ')')
		].join('\n\n'),
		'logo.png': 'root',
		'img/logo.png': 'logo',
		'img/file.pdf': 'file',
		'../website/img/external.png': 'outside'
	});
	const docs = path.join(options.rootDir, 'docs');
	await fs.symlink('../website', path.join(docs, 'linked'));
	await fs.symlink('logo.png', path.join(docs, 'img/alias.png'));
	const { errors, assets } = await compileDocs({ ...options, config: { imageRoot: '../website' } });
	assert.equal(assets.size, 0);
	assert.equal(errors.length, missing.length + 1);
	assert.match(errors[0], /link target not found/);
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

test('Python-Markdown attributes keep section titles, option links and search in sync', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Start\n\n[Setup](guide.md#_setup_) [Prefix](guide.md#lang_prefix)',
		'guide.md': [
			'# **API** ### { .sdk #_setup_ .sdk title="SDK & API" }',
			'## Endpoint',
			'## Format choices {: #endpoint .options lang=en }',
			'## More { #endpoint }',
			'',
			'Überblick { id="Überblick" class="guide local" }',
			'------',
			'',
			'* **`lang_prefix`**{ #lang_prefix }: Choose a prefix.',
			'* **Output**{#output}: Choose a format.',
			'',
			'## Class only { .compact }'
		].join('\n')
	});
	const { html, manifest, errors, warnings, contentIssues } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings, ...contentIssues], []);
	const page = manifest.pages.find((entry) => entry.route === '/content/guide');
	assert.equal(page.title, 'API');
	assert.deepEqual(
		page.headings.map((item) => item.id),
		['_setup_', 'endpoint-1', 'endpoint', 'endpoint-2', 'Überblick', 'class-only']
	);
	const output = html.get(page.route);
	assert.match(
		output,
		/<h1 id="_setup_" title="SDK &amp; API" class="sdk"><strong>API<\/strong><\/h1>/
	);
	const section = findOne((tag) => tag.attribs.id === 'Überblick', parseDocument(output).children);
	assert.equal(section.attribs.class, 'guide local');
	assert.equal(innerText(section), 'Überblick');
	assert.match(output, /<strong id="lang_prefix"><code>lang_prefix<\/code><\/strong>:/);
	assert.match(output, /<strong id="output">Output<\/strong>:/);
	assert.match(html.get('/'), /href="\/manual\/content\/guide#lang_prefix"/);
	assert.doesNotMatch(JSON.stringify(manifest.searchIndex), /\{[: #.]|SDK & API|###/);
	assert.equal(
		createSearch(manifest.searchIndex)('Format choices')[0].route,
		'/content/guide#endpoint'
	);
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

test('URL prefixes map missing site paths to published pages and validate fragments on each build', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Start',
			'[Home](/en/docs/) [Intro](/en/docs/intro/?a=1#setup) [Guides](/en/docs/guides/index.html)',
			'[Article](/en/docs/guides/Hello%20World.md) [Slug](/en/docs/welcome.html)',
			'[Nested](/en/docs/next/help) [Section](/en/docs/next/)',
			'[Missing](/en/docs/intro#gone) [Unknown](/en/docs/new) [Relative](en/docs/intro)',
			'[Unrelated](/en/docs2/intro) ![Image](/en/docs/intro)'
		].join('\n\n'),
		'intro.md': '---\nslug: welcome\n---\n# Intro\n\n## Installation {#setup}',
		'guides/README.md': '# Guides',
		'guides/Hello World.md': '# Hello',
		'guides/help.md': '# Help'
	});
	options.config = { urlPrefixes: { '/en/docs/': '/', '/en/docs/next/': '/guides/' } };
	const compile = createDocsCompiler(options);
	const { html, errors, assets } = await compile();
	const home = html.get('/');
	assert.match(home, /href="\/manual\/">Home/);
	assert.match(home, /href="\/manual\/content\/welcome\?a=1#setup"/);
	assert.match(home, /href="\/manual\/content\/welcome">Slug/);
	assert.match(home, /href="\/manual\/content\/guides">Guides/);
	assert.match(home, /href="\/manual\/content\/guides\/hello-world"/);
	assert.match(home, /href="\/manual\/content\/guides\/help"/);
	assert.match(home, /href="\/manual\/content\/guides">Section/);
	assert.equal(assets.size, 0);
	assert.equal(errors.length, 5);
	assert.match(errors.join(), /heading link target not found: \/en\/docs\/intro#gone/);
	const file = path.join(options.rootDir, 'docs/new.md');
	await fs.writeFile(file, '# New');
	const next = await compile([file]);
	assert.equal(next.errors.length, 4);
	assert.match(next.html.get('/'), /href="\/manual\/content\/new"/);
});

test('URL prefixes respect existing routes and explicit mappings and never chain or bypass protected paths', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Home',
			'[Real](/old/real) [Redirect](/old/redirect) [External](/old/hosted) [Override](/old/exact)',
			'[Conflict](/old/paired) [Draft](/old/planned) [Hidden](/old/private) [Chain](/a/real)',
			'[Traversal](/old/a/../hosted.md) [Encoded](/old%2Fhosted.md) [Linked](/linked/real)',
			'[Skipped](/old/skipped.html) [Linked Markdown](/old/alias)'
		].join('\n\n'),
		'old/real.md': '# Current',
		'old/planned.md': '---\ndraft: true\n---\n# Unpublished',
		'old/skipped.mdx': '# Skipped',
		'skipped.md': '# Fallback',
		'alias.md': '# Alias',
		'private.md': '---\ndraft: true\n---\n# Unpublished',
		'planned.md': '# Public',
		'real.md': '# Real',
		'paired.md': '# File',
		'paired/index.md': '# Landing',
		'redirect.md': '# Redirect',
		'hosted.md': '# Hosted',
		'exact.md': '# Exact'
	});
	await fs.symlink(options.rootDir, path.join(options.rootDir, 'docs/linked'), 'junction');
	await fs.symlink('real.md', path.join(options.rootDir, 'docs/old/alias.md'));
	options.config = {
		urlPrefixes: { '/old/': '/', '/a/': '/b/', '/b/': '/', '/linked/': '/' },
		redirects: { '/old/redirect': 'real.md' },
		externalLinks: { 'old/hosted': 'https://docs.example.org/page' },
		linkRepairs: [{ source: 'index.md', kind: 'link', from: '/old/exact', to: 'real.md' }]
	};
	const { html, errors } = await compileDocs(options);
	const home = html.get('/');
	assert.match(home, /href="\/manual\/content\/old\/real">Real/);
	assert.match(home, /href="\/manual\/content\/real">Redirect/);
	assert.match(home, /href="https:\/\/docs.example.org\/page"/);
	assert.match(home, /href="\/manual\/content\/real">Override/);
	assert.equal(errors.length, 9);
	for (const urlPrefixes of [
		[],
		null,
		{ '/': '/guides/' },
		{ 'old/': '/' },
		{ '/old': '/' },
		{ '/old/': 'https://example.org/' },
		{ '/old/': '/../' },
		{ '/old/': '/old/' },
		{ '/old//': '/' },
		{ '/node_modules/': '/' },
		{ '/old/': '/guides/?q/' }
	])
		await assert.rejects(compileDocs({ ...options, config: { urlPrefixes } }), /urlPrefixes/);
});

test('individual repairs use the exact source, kind and URL after normal resolution', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Start',
			'[First](missing.md) [Repeat](missing.md) [Query](missing.md?draft=1)',
			'[API](api.md?view=all#gone) [Here](#absent)',
			'[Offsite](../class/old.html?discard=1#gone)',
			'[Logo](lost.png) ![Logo](lost.png)',
			'[Available](api.md#current) [Draft](draft.md) [Skipped](skipped.mdx)'
		].join('\n\n'),
		'other.md': '# Other\n\n[Same URL](missing.md)',
		'api.md': '---\nslug: help\n---\n# Help\n\n## Current\n\n## Try it {#demo}',
		'draft.md': '---\ndraft: true\n---\n# Draft',
		'skipped.mdx': '# Skipped',
		'assets/logo 1.png': 'image'
	});
	const repair = (from, to, kind = 'link') => ({ source: 'index.md', kind, from, to });
	const remote = 'https://docs.example.org/api#exact';
	options.config = {
		linkRepairs: [
			repair('missing.md', 'api.md#current'),
			repair('api.md?view=all#gone', '#demo', 'heading'),
			repair('#absent', 'other.md', 'heading'),
			repair('../class/old.html?discard=1#gone', remote),
			repair('lost.png', '/content/help'),
			repair('lost.png', 'assets/logo 1.png', 'image'),
			repair('api.md#current', remote, 'heading'),
			repair('draft.md', remote),
			repair('skipped.mdx', remote)
		]
	};
	const compile = createDocsCompiler(options);
	const { html, assets, errors, warnings } = await compile();
	const home = html.get('/');
	assert.equal(home.match(/href="\/manual\/content\/help#current"/g).length, 3);
	assert.match(home, /href="\/manual\/content\/help\?view=all#demo"/);
	assert.match(home, /href="\/manual\/content\/other"/);
	assert.match(home, /href="\/manual\/content\/help"/);
	assert.match(home, /src="\/manual\/content\/assets\/logo%201.png"/);
	assert.ok(assets.has('assets/logo 1.png'));
	assert.equal(home.match(/https:\/\/docs.example.org\/api#exact/g).length, 1);
	assert.doesNotMatch(home, /discard=1/);
	assert.deepEqual(warnings, []);
	assert.deepEqual(errors.map((text) => text.split(': ').pop()).sort(), [
		'draft.md',
		'missing.md',
		'missing.md?draft=1',
		'skipped.mdx'
	]);
	const restored = path.join(options.rootDir, 'docs/missing.md');
	await fs.writeFile(restored, '# Restored');
	assert.match(
		(await compile([restored])).html.get('/'),
		/href="\/manual\/content\/missing">First/
	);
});

test('individual repairs reject unsafe, missing and conflicting destinations', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Start\n\n[A](gone) ![Image](lost.png)',
		'private.md': '---\ndraft: true\n---\n# Private',
		'script.js': 'secret'
	});
	const link = { source: 'index.md', kind: 'link', from: 'gone', to: 'index.md' };
	const image = { ...link, kind: 'image', from: 'lost.png' };
	await fs.symlink(
		path.join(options.rootDir, 'docs/script.js'),
		path.join(options.rootDir, 'docs/link.png')
	);
	const compile = (linkRepairs, preview = false) =>
		compileDocs({ ...options, preview, config: { linkRepairs } });
	for (const to of [
		'private.md',
		'index.md#missing',
		'gone',
		'javascript:alert(1)',
		'//evil.org',
		'https://user:pw@example.org',
		'http://example.org',
		'https://example.org\\path',
		'../index.md'
	]) {
		await assert.rejects(compile([{ ...link, to }]), /linkRepairs/);
	}
	for (const to of ['script.js', 'link.png', 'index.md', '../outside.png'])
		await assert.rejects(compile([{ ...image, to }]), /linkRepairs/);
	await assert.rejects(compile([link, link]), /Duplicate linkRepairs/);
	await assert.rejects(compile({}), /linkRepairs/);
	const preview = await compile(
		[
			{ ...link, to: 'removed.md' },
			{ ...image, to: 'https://cdn.example.org/logo.png' }
		],
		true
	);
	assert.equal(preview.unresolved.get('/').issues.length, 1);
	assert.match(preview.reviewErrors.join(), /Invalid linkRepairs destination/);
	assert.match(preview.html.get('/'), /src="https:\/\/cdn.example.org\/logo.png"/);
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

test('the Ajv import keeps badge text, code samples and project images while resolving VuePress links', async (t) => {
	const options = await fixture(t, {
		'README.md': [
			'# Ajv',
			'',
			'<Feature type="less-code" link="/guide/why-ajv.html#write-less-code">',
			'',
			'### Write less code',
			'',
			'Description',
			'',
			'</Feature>',
			'',
			'<Button link="/guide/why-ajv.html">Learn Ajv</Button>',
			'',
			'<Projects>',
			'[![Example](/img/logo.svg)](https://example.org)',
			'</Projects>'
		].join('\n'),
		'guide/why-ajv.md': [
			'# Guide',
			'',
			'[[toc]]',
			'',
			'## Write less code <Badge text="NEW: OpenAPI" />',
			'',
			'~~~md',
			'[[toc]]',
			'## Code <Badge text="literal" />',
			'~~~'
		].join('\n'),
		'guide/modifying-data.md':
			'# Data\n\n[Remove](./api.md#options) [Defaults](./options.md#options)',
		'guide/managing-schemas.md': '# Schemas\n\n[Loader](./api.md#options)',
		'options.md': '# Options\n\n### removeAdditional\n\n### useDefaults\n\n### loadSchema',
		'.vuepress/public/img/logo.svg': '<svg/>',
		'.vuepress/public/img/unused.svg': '<svg/>',
		'.vuepress/public/demo.js': 'private'
	});
	options.pluginRoot = path.resolve(import.meta.dirname, '../examples/ajv');
	options.config = (await import('../examples/ajv/markstatic.config.mjs')).default;
	const { html, errors, warnings, assets, manifest } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	assert.deepEqual([...assets.keys()], ['img/logo.svg']);
	assert.match(html.get('/'), /href="\/manual\/content\/guide\/why-ajv#write-less-code"/);
	assert.match(html.get('/'), /href="\/manual\/content\/guide\/why-ajv">Learn Ajv/);
	assert.match(html.get('/'), /src="\/manual\/content\/img\/logo.svg"/);
	const data = html.get('/content/guide/modifying-data');
	assert.match(data, /href="\/manual\/content\/options#removeadditional"/);
	assert.match(data, /href="\/manual\/content\/options#usedefaults"/);
	assert.match(
		html.get('/content/guide/managing-schemas'),
		/href="\/manual\/content\/options#loadschema"/
	);
	const guide = html.get('/content/guide/why-ajv');
	assert.match(guide, /id="write-less-code">Write less code<\/h2>/);
	assert.match(guide, /<strong>NEW: OpenAPI<\/strong>/);
	assert.match(innerText(parseDocument(guide)), /## Code <Badge text="literal" \/>/);
	assert.equal(guide.match(/\[\[toc\]\]/g).length, 1);
	assert.equal(
		createSearch(manifest.searchIndex)('NEW: OpenAPI')[0].route,
		'/content/guide/why-ajv#write-less-code'
	);
});

test('npm CLI imports only generated blocks from a matching release and preserves checkout changes', async (t) => {
	const usage = '<!-- AUTOGENERATED USAGE DESCRIPTIONS -->';
	const descriptions = '<!-- AUTOGENERATED CONFIG DESCRIPTIONS -->';
	const shorthands = '<!-- AUTOGENERATED CONFIG SHORTHANDS -->';
	const command = [
		'# Command',
		'',
		'### Synopsis',
		'',
		usage,
		'',
		'### Description',
		'',
		'Local prose @VERSION@ [Options](/using-npm/config#omit) [Location](#location)',
		'',
		'### Configuration',
		descriptions,
		'### See Also',
		'',
		'[Tokens](/about-access-tokens#about-legacy-tokens)'
	].join('\n');
	const config = [
		'# Config',
		'',
		'Shorthands',
		'',
		shorthands,
		'',
		'More',
		'',
		'### Config Settings',
		'',
		descriptions,
		'',
		'### See also',
		''
	].join('\n');
	const pkg = JSON.stringify({ name: 'npm', version: '12.2.3' });
	const options = await fixture(t, {
		'../package.json': pkg,
		'../release/package.json': pkg,
		'lib/content/commands/npm-config.md': command,
		'lib/content/using-npm/config.md': config,
		'lib/content/configuring-npm/package-json.md':
			'# Package\n\n### Description\n\nOverview.\n\n### description\n\nField.',
		'../release/docs/content/commands/npm-config.md': command
			.replace('Local prose', 'Release prose')
			.replace(usage, '~~~sh\nnpm config\n~~~')
			.replace(descriptions, '#### location\n\nWhere to save.'),
		'../release/docs/content/using-npm/config.md': config
			.replace(shorthands, '- Short flag')
			.replace(descriptions, '#### omit\n\nLeave out a dependency.')
	});
	options.contentDir = 'docs/lib/content';
	options.pluginRoot = path.resolve(import.meta.dirname, '../examples/npm-cli');
	const { readSections } = await import('../examples/npm-cli/sections.mjs');
	const { default: example } = await import('../examples/npm-cli/markstatic.config.mjs');
	options.config = example;
	await assert.rejects(compileDocs(options), /NPM_CLI_ROOT/);
	const release = path.join(options.rootDir, 'release');
	const imported = await readSections(options.rootDir, release);
	options.config = { ...example, plugins: [{ ...example.plugins[0], options: imported }] };
	const { html, manifest, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const page = html.get('/content/commands/npm-config');
	assert.match(page, /Local prose 12.2.3/);
	assert.match(page, /npm config/);
	assert.match(page, /href="\/manual\/content\/using-npm\/config#omit"/);
	assert.match(page, /href="https:\/\/docs.npmjs.com\/about-access-tokens\/"/);
	assert.match(page, /id="location"/);
	assert.match(html.get('/content/using-npm/config'), /Short flag/);
	assert.doesNotMatch(
		JSON.stringify(manifest.searchIndex),
		/AUTOGENERATED|Release prose|@VERSION@/
	);
	assert.equal(
		createSearch(manifest.searchIndex)('Leave out a dependency')[0].route,
		'/content/using-npm/config#omit'
	);
	const fields = html.get('/content/configuring-npm/package-json');
	assert.match(fields, /id="description">Overview/);
	assert.match(fields, /id="description-1">description/);
	await fs.writeFile(path.join(release, 'docs/content/using-npm/config.md'), config);
	await assert.rejects(readSections(options.rootDir, release), /Cannot identify/);
	await fs.writeFile(path.join(release, 'package.json'), pkg.replace('12.2.3', '10.0.0'));
	await assert.rejects(readSections(options.rootDir, release), /same npm version/);
});

test('preserves explicit page slugs beside assets as preview content changes', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home\n\n[Post](posts/zensical.md?from=home#launch)',
		'posts/zensical.md':
			'---\nslug: zensical\n---\n# Launch\n\n![Screen](./zensical/images/shot%201.png#gh-light-mode-only)',
		'posts/zensical/images/shot 1.png': 'image',
		'posts/zensical/images/unused.png': 'unused'
	});
	const compile = createDocsCompiler({ ...options, preview: true });
	const { html, manifest, assets, errors, warnings } = await compile();
	assert.deepEqual([...errors, ...warnings], []);
	const route = '/content/posts/zensical';
	assert.match(html.get('/'), /href="\/manual\/content\/posts\/zensical\?from=home#launch"/);
	assert.match(
		html.get(route),
		/src="\/manual\/content\/posts\/zensical\/images\/shot%201.png#gh-light-mode-only"/
	);
	assert.deepEqual([...assets.keys()], ['posts/zensical/images/shot 1.png']);
	const post = manifest.pages.find((page) => page.route === route);
	assert.equal(post.sourcePath, 'posts/zensical.md');
	assert.equal(post.assetsBase, '/content/posts');
	assert.equal(post.title, 'Launch');
	assert.equal(manifest.searchIndex.filter((entry) => entry.route === route).length, 1);
	const posts = manifest.navigation.find((node) => node.slug === 'posts');
	assert.equal(posts.children.length, 1);
	assert.deepEqual(posts.children[0].children, []);

	const intro = path.join(options.rootDir, 'docs/posts/zensical/images/intro.md');
	await fs.writeFile(intro, '# Intro');
	await assert.rejects(
		compile([intro]),
		/Duplicate slug "zensical".*frontmatter slug in "posts\/zensical\.md"/
	);
	await fs.unlink(intro);
	const recovered = await compile([intro]);
	assert.deepEqual(recovered.html, html);
	assert.deepEqual(recovered.manifest, (await compileDocs(options)).manifest);
});

test('keeps conventional landing links when the last child page is removed', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home\n\n[Guide](guide/index.md#guide) [Readme](guide/README.md)',
		'Guide.md': '# Guide\n\n![Screen](guide/image.png)',
		'guide/image.png': 'image',
		'guide/start.md': '# Start'
	});
	const compile = createDocsCompiler(options);
	const original = await compile();
	assert.deepEqual(original.errors, []);
	const child = path.join(options.rootDir, 'docs/guide/start.md');
	await fs.unlink(child);
	const assetsOnly = await compile([child]);
	assert.deepEqual(assetsOnly.errors, []);
	assert.deepEqual(assetsOnly.html.get('/'), original.html.get('/'));
	assert.deepEqual([...assetsOnly.assets.keys()], ['guide/image.png']);
	assert.equal(assetsOnly.manifest.pages.length, 2);
	assert.deepEqual(assetsOnly.manifest, (await compileDocs(options)).manifest);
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

test('only exact hosted fragment mappings can repair an unresolved section on a local page', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'[local](lib/api.html#live) [alias](lib/api.html?mode=json#old)',
			'[remote](lib/api.html#missing) [unmapped](lib/api.html#other)',
			'[query](lib/api.html?q=private#missing)'
		].join('\n\n'),
		'lib/api.md': '# Reference\n\n## Live'
	});
	const hosted = 'https://example.org/ref/';
	options.config = {
		fragmentAliases: { 'lib/api.md#old': '#live' },
		externalLinks: {
			'lib/*': hosted,
			'lib/api.html#live': hosted + '#wrong',
			'lib/api.html?mode=json#old': hosted + '#wrong',
			'lib/api.html#missing': hosted + '#found'
		}
	};
	const compile = createDocsCompiler(options);
	const { html, errors } = await compile();
	const page = html.get('/');
	assert.match(page, /href="\/manual\/content\/lib\/api#live"/);
	assert.match(page, /href="\/manual\/content\/lib\/api\?mode=json#live"/);
	assert.match(page, /href="https:\/\/example.org\/ref\/#found"/);
	assert.doesNotMatch(page, /#wrong/);
	assert.equal(errors.length, 2);
	assert.match(errors[0], /#other/);
	assert.match(errors[1], /private#missing/);
	const file = path.join(options.rootDir, 'docs/lib/api.md');
	await fs.appendFile(file, '\n\n## Missing');
	const updated = await compile([file]);
	assert.doesNotMatch(updated.html.get('/'), /example.org/);
	assert.match(updated.html.get('/'), /href="\/manual\/content\/lib\/api#missing"/);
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

async function importExample(options, name) {
	options.pluginRoot = path.resolve(import.meta.dirname, '../examples', name);
	const variable = name.toUpperCase() + '_DOCS';
	const original = process.env[variable];
	try {
		process.env[variable] = path.join(options.rootDir, 'docs');
		options.config = (await import('../examples/' + name + '/markstatic.config.mjs')).default;
	} finally {
		if (original === undefined) delete process.env[variable];
		else process.env[variable] = original;
	}
	return compileDocs(options);
}

test('Vitest expands registered partials and terminal output without executing file directives', async (t) => {
	const options = await fixture(t, {
		'guide/cli.md': [
			'# Commands',
			'',
			'<!--@include: ./cli-generated.md-->',
			'',
			'<<< ./snippets/output.ansi [Output]',
			'',
			'~~~md',
			'<!--@include: ../../hidden.md-->',
			'~~~'
		].join('\n'),
		'guide/cli-generated.md':
			'### diff.depth\n\n- **CLI:** `--diff.depth`\n- **Config:** [Depth](/config/diff#diff-depth)\n\nSet depth.',
		'config/diff.md': '# Diff <Version>3.0</Version>',
		'api/assert.md':
			'# Assert\n\n::: warning Tests {#tests}\nRead this.\n\n::: code-group\n\n~~~js [Example]\nassert(true)\n~~~\n\n:::\n\n## More',
		'guide/snippets/output.ansi': '\u001b[31mFAIL\u001b[0m\n',
		'public/logo.png': 'image',
		'../hidden.md': 'PRIVATE'
	});
	const { html, warnings, errors } = await importExample(options, 'vitest');
	assert.deepEqual([...warnings, ...errors], []);
	assert.equal(html.size, 3);
	const cli = html.get('/content/guide/cli');
	assert.match(cli, /href="\/manual\/content\/config\/diff#diffdepth"/);
	assert.match(cli, /FAIL/);
	assert.doesNotMatch(cli, /\[31m|PRIVATE|&lt;&lt;&lt;/);
	assert.match(html.get('/content/config/diff'), /Set depth/);
	const assertion = html.get('/content/api/assert');
	assert.match(assertion, /data-ms-notice="warning" id="tests"/);
	assert.match(assertion, /data-ms-panel="Example"/);
	assert.doesNotMatch(assertion, /:::/);
	await fs.writeFile(
		path.join(options.rootDir, 'docs/guide/cli.md'),
		'# CLI\n\n<!--@include: ../../hidden.md-->'
	);
	await assert.rejects(compileDocs(options), /Missing Vitest include/);
});

test('Redux embeds notes, error codes, details and static links without publishing MDX components', async (t) => {
	const options = await fixture(t, {
		'api/errors.mdx': '# Errors\n\n<ErrorCodesPage errorCodes={errorCodes} />',
		'../errors.json': '{"0":"Invalid store."}',
		'../website/static/logo.png': 'icon',
		'components/_CoreApiNote.mdx': ':::info\n[Reference](../api/errors.mdx#error-0)\n:::',
		'components/_FundamentalsWarning.mdx': 'Learn the basics.',
		'components/_HandWrittenReducersNote.mdx': 'See the reducers.',
		'guide/start/one.md': [
			'# First',
			'',
			'import CoreApiNote from "../../components/_CoreApiNote.mdx";',
			'',
			'<CoreApiNote />',
			'',
			'<DetailedExplanation title="Examples">',
			'[Go](/toolkit/api/createSlice#name)',
			'</DetailedExplanation>',
			'',
			'<LiveExample',
			'  repo="reduxjs/example"',
			'  title="Demo"',
			'  ref="main"',
			'  file="src/store.ts"',
			'/>',
			'',
			'~~~jsx',
			'<CoreApiNote />',
			'~~~'
		].join('\n')
	});
	const { html, warnings, errors, redirects } = await importExample(options, 'redux');
	assert.deepEqual([...warnings, ...errors], []);
	assert.equal(html.size, 2);
	assert.ok(redirects.has('/errors'));
	assert.match(html.get('/content/api/errors'), /Invalid store/);
	const intro = html.get('/content/guide/start/one');
	assert.match(intro, /href="\/manual\/content\/api\/errors#error-0"/);
	assert.match(intro, /<summary>Examples<\/summary>/);
	assert.match(intro, /https:\/\/redux.js.org\/toolkit\/api\/createSlice#name/);
	assert.match(intro, /stackblitz.com\/github\/reduxjs\/example\/tree\/main\?file=src%2Fstore.ts/);
	assert.match(innerText(parseDocument(intro)), /<CoreApiNote \/>/);
	assert.doesNotMatch(intro, /import CoreApiNote/);
});

test('Mongoose legacy API links prefer generated Markdown and keep the original method fragments', async (t) => {
	const options = await fixture(t, {
		'api.md': '# Redirecting\n\n<script src="/docs/js/redirect-old-api.js"></script>',
		'queries.md':
			'# Queries\n\n[Find](api.html#model_Model-find) [Save](api/model.html#model_Model-save) [Get](api/schematype.html#schematype_SchemaType-get)'
	});
	const published = await importExample(options, 'mongoose');
	assert.deepEqual([...published.errors, ...published.warnings], []);
	assert.match(published.html.get('/content/api'), /Mongoose API/);
	const queries = published.html.get('/content/queries');
	assert.match(queries, /https:\/\/mongoosejs.com\/docs\/api\/model.html#Model.find\(\)/);
	assert.match(queries, /model.html#Model.prototype.save\(\)/);
	assert.match(queries, /schematype.html#SchemaType.prototype.get\(\)/);
	const dir = path.join(options.rootDir, 'docs/api');
	await fs.mkdir(dir);
	await fs.writeFile(
		path.join(dir, 'model.md'),
		'# Model\n\n## `Model.find()`\n\n#### Example:\n\n#### Example:\n\n## `Model.prototype.save()`\n\n## `Model.prototype.save()`'
	);
	const local = await compileDocs(options);
	assert.deepEqual([...local.errors, ...local.warnings], []);
	assert.match(
		local.html.get('/content/queries'),
		/href="\/manual\/content\/api\/model#Model.find\(\)"/
	);
	assert.match(local.html.get('/content/api/model'), /id="Model.prototype.save\(\)-1"/);
});

test('uses recovered labels in navigation and search while keeping drafts private', async (t) => {
	const options = await fixture(t, {
		'guide.md': [
			'---',
			'title: {#if ...}',
			'description: Template syntax: conditional blocks',
			'tags: [syntax, conditions]',
			'slug: if-block',
			'order: 1',
			'---',
			'Use a condition.'
		].join('\n'),
		'private.md': '---\ntitle: Secret: notes\ndraft: true\n---\nPrivate example.'
	});
	const { html, manifest, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	assert.equal(manifest.navigation[0].title, '{#if ...}');
	assert.equal(manifest.pages[0].order, 1);
	assert.equal(manifest.searchIndex[0].description, 'Template syntax: conditional blocks');
	assert.deepEqual(manifest.searchIndex[0].tags, ['syntax', 'conditions']);
	assert.equal(createSearch(manifest.searchIndex)('{#if ...}')[0].route, '/content/if-block');
	assert.doesNotMatch(JSON.stringify(manifest), /Secret|Private example/);
	assert.deepEqual([...html.keys()], ['/content/if-block']);
	assert.match(html.get('/content/if-block'), /Use a condition/);
	assert.doesNotMatch(html.get('/content/if-block'), /title:|description:/);
	const withDrafts = await compileDocs({ ...options, includeDrafts: true });
	assert.equal(withDrafts.manifest.pages.find((page) => page.draft).title, 'Secret: notes');
});

test('distinguishes dollar identifiers only when sibling filenames collide', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Manual\n\n[Element](20-legacy-slots.md) [Variable](21-legacy-$$slots.md)',
		'20-legacy-slots.md': '---\ntitle: <slot>\n---\nAn element.',
		'21-legacy-$$slots.md': '---\ntitle: $$slots\n---\nA variable.',
		'22-$state.md': '# State'
	});
	const { html, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	assert.match(html.get('/'), /href="\/manual\/content\/legacy-slots"/);
	assert.match(html.get('/'), /href="\/manual\/content\/legacy-dollar-dollar-slots"/);
	assert.match(html.get('/content/legacy-dollar-dollar-slots'), /A variable/);
	assert.match(html.get('/content/state'), /State/);
	const docs = path.join(options.rootDir, 'docs');
	const reserved = path.join(docs, 'legacy-dollar-dollar-slots.md');
	await fs.writeFile(reserved, '# Reserved');
	await assert.rejects(compileDocs(options), /Duplicate slug "legacy-slots"/);
	await fs.rm(reserved);
	await fs.writeFile(
		path.join(docs, '21-legacy-$$slots.md'),
		'---\nslug: legacy-slots\n---\n# Explicit'
	);
	await assert.rejects(compileDocs(options), /Duplicate slug "legacy-slots"/);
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

test('Luxon imports the Docsify front page and routes the legacy DateTime reference', async (t) => {
	const options = await fixture(t, {
		'calendars.md': '# Calendars',
		'home.md':
			"## Luxon\n\n[API](api-docs/index.html ':ignore')\n\n~~~md\n[API](api-docs/index.html ':ignore')\n~~~",
		'tour.md':
			'# Tour\n\n[DateTime.local](../class/src/datetime.js~DateTime.html#static-method-local)'
	});
	const { manifest, html, errors, warnings } = await importExample(options, 'luxon');
	assert.deepEqual([...errors, ...warnings], []);
	assert.equal(manifest.pages[0].title, 'Luxon');
	assert.match(
		html.get('/content/home'),
		/href="https:\/\/moment.github.io\/luxon\/api-docs\/index.html"/
	);
	assert.doesNotMatch(html.get('/content/home'), /title=":ignore"/);
	assert.match(html.get('/content/home'), /:ignore/);
	assert.match(html.get('/content/tour'), /api-docs\/index.html#datetimelocal"/);
});

test('Pinia renders both locales, static lessons and overload sections while retaining diagnostics', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Pinia',
		'public/logo.svg': '<svg></svg>',
		'zh/index.md': [
			'---',
			'layout: home',
			'hero:',
			'  name: Pinia',
			'  text: 直观的状态管理',
			'  image: { src: /logo.svg, alt: Pinia }',
			'  actions: [{ text: 介绍, link: /zh/introduction }]',
			'---',
			'<script setup>',
			"import HomeSponsors from '../theme/HomeSponsors.vue'",
			'</script>',
			'<HomeSponsors />'
		].join('\n'),
		'zh/introduction.md':
			'# 简介 %{#intro}%\n\n<MasteringPiniaLink\n href="https://example.org/embed"\n mp-link="https://example.org/lesson" title="Learn"\n/>',
		'zh/api/modules/pinia.md': [
			'# API',
			'### defineStore %{#definestore}%',
			'▸ **defineStore**(options)',
			'#### 参数',
			'~~~md',
			'▸ **defineStore**(example)',
			'~~~',
			'▸ **defineStore**(setup)',
			'#### 参数'
		].join('\n'),
		'core-concepts/actions.md': '# Actions\n\n## Without setup',
		'cookbook/testing.md':
			'# Tests\n\n[Actions](../core-concepts/actions.md#Without-setup-) [Spy](../api/@pinia/testing/interfaces/TestingOptions.html#createSpy-)'
	});
	const { manifest, html, errors, warnings } = await importExample(options, 'pinia');
	assert.deepEqual([...errors, ...warnings], []);
	assert.equal(manifest.editions.length, 2);
	const home = html.get('/content/zh');
	assert.match(home, /src="\/manual\/content\/logo.svg"/);
	assert.match(home, /href="\/manual\/content\/zh\/introduction"/);
	assert.doesNotMatch(home, /HomeSponsors/);
	assert.match(html.get('/content/zh/introduction'), /href="https:\/\/example.org\/lesson"/);
	const api = innerText(parseDocument(html.get('/content/zh/api/modules/pinia')));
	assert.match(api, /defineStore（重载 2）/);
	assert.doesNotMatch(api, /重载 3/);
	assert.equal(api.match(/参数/g).length, 2);
	assert.match(html.get('/content/cookbook/testing'), /actions#without-setup"/);
	assert.match(
		html.get('/content/cookbook/testing'),
		/https:\/\/pinia.vuejs.org\/api\/@pinia\/testing\/interfaces\/TestingOptions.html#createSpy-/
	);
	await fs.appendFile(path.join(options.rootDir, 'docs/zh/api/modules/pinia.md'), '\n#### 参数');
	assert.match((await compileDocs(options)).warnings.join('\n'), /duplicate level 4 heading/);
});

test('Express imports shared Astro pages and can assemble versioned guides and API sources locally', async (t) => {
	const shared = 'src/content/pages/en/';
	const intro = [
		'---',
		'title: Resources',
		'---',
		"import Card from '@components/primitives/Card/Card.astro';",
		'{/* component comment */}',
		'<CardList gap="6">',
		'  <a href="/resources/community/">',
		'    <Card title="Community" body="Get involved." />',
		'  </a>',
		'</CardList>',
		'',
		'[Redirect](/api/response#resredirect) [Routing](/en/guide/routing/)',
		'',
		'<Alert type="alert">',
		'',
		'<PackageManagerCommand command=\'npm install "express@5"\' />',
		'',
		'</Alert>',
		'',
		'<MiddlewareInfo version="1.0" github="https://github.com/expressjs" npm="https://www.npmjs.com/package/express" />',
		'',
		'![Cluster](/images/clustering.png)',
		'',
		'~~~md',
		'<Alert type="warning">[literal](/api/response)</Alert>',
		'~~~'
	].join('\n');
	const options = await fixture(t, {
		[shared + 'resources/index.mdx']: intro,
		[shared + 'resources/community.mdx']: '---\ntitle: Community\n---\n\nWelcome.',
		[shared + '.theme/private.mdx']: '# Hidden',
		'src/content/docs/en/5x/guide/routing.mdx': '# Routing\n\n[Response](/api/response/)',
		'src/content/api/5x/api.mdx': '# Current API',
		'src/content/api/5x/api/response/index.mdx': [
			'# Response',
			'## res.redirect()',
			'<Signature returns="Response">',
			'  <Fragment slot="attributes">',
			'    <Param name="path" type="String" optional>',
			'      Choose a path.',
			'',
			'      ```js',
			"      res.redirect('/');",
			'      ```',
			'    </Param>',
			'  </Fragment>',
			'</Signature>'
		].join('\n'),
		'src/content/api/4x/api.mdx': '# Old API\n\n[Request](/api/request/)',
		'src/content/api/4x/api/request/index.mdx': '# Request',
		'src/content/docs/en/4x/guide/behind-proxies.mdx':
			'# Proxies\n\n<ul>\n  <li markdown="1">\n    [Request](/api/request/)\n  </li>\n</ul>',
		'public/images/clustering.png': 'image',
		'public/images/express-mw.png': 'image',
		'public/images/logos/express-kawaii.webp': 'image',
		'public/images/logos/logo-express-black.svg': '<svg/>',
		'public/images/logos/logo-express-white.svg': '<svg/>',
		'public/images/logos/logo-dark.svg': '<svg/>',
		'public/images/logos/logo-white.svg': '<svg/>'
	});
	const repo = path.join(options.rootDir, 'docs');
	options.contentDir = path.join(repo, shared);
	const published = await importExample(options, 'express');
	assert.deepEqual([...published.errors, ...published.warnings], []);
	const resources = published.html.get('/content/resources');
	assert.match(resources, /<h1 id="resources">Resources/);
	assert.match(resources, /href="\/manual\/content\/resources\/community">Community/);
	assert.match(resources, /https:\/\/expressjs.com\/en\/5x\/api\/response\/#resredirect/);
	assert.match(resources, /https:\/\/expressjs.com\/en\/5x\/guide\/routing\//);
	assert.match(resources, /src="\/manual\/content\/images\/clustering.png"/);
	assert.match(resources, /data-ms-notice="danger"/);
	assert.match(resources, /language-sh/);
	assert.match(innerText(parseDocument(resources)), /npm install "express@5"/);
	assert.match(innerText(parseDocument(resources)), /\[literal\]\(\/api\/response\)/);
	assert.match(resources, /Version <code>1.0<\/code>/);
	assert.doesNotMatch(resources, /@components|component comment|PackageManagerCommand/);

	const output = path.join(options.rootDir, 'combined');
	const prepare = () =>
		execFileSync(process.execPath, [path.join(options.pluginRoot, 'prepare.mjs'), repo, output], {
			stdio: 'pipe'
		});
	prepare();
	assert.throws(prepare, /EEXIST/);
	await assert.rejects(fs.stat(path.join(output, '.theme/private.mdx')), { code: 'ENOENT' });
	assert.equal(await fs.readFile(path.join(output, 'resources/index.mdx'), 'utf8'), intro);
	const config = (await import('../examples/express/local.config.mjs')).default;
	const local = await compileDocs({ ...options, contentDir: output, config });
	assert.deepEqual([...local.errors, ...local.warnings], []);
	assert.match(
		local.html.get('/content/resources'),
		/href="\/manual\/content\/5x\/api\/response#resredirect"/
	);
	for (const route of ['/content/4x/api', '/content/4x/guide/behind-proxies']) {
		assert.match(local.html.get(route), /href="\/manual\/content\/4x\/api\/request"/);
	}
	const response = local.html.get('/content/5x/api/response');
	assert.match(response, /returns <code>Response<\/code>/);
	assert.match(response, /<strong><code>path<\/code><\/strong>.*String.*optional/);
	assert.match(response, /<p>Choose a path\.<\/p>/);
	assert.match(response, /language-js/);
	assert.doesNotMatch(response, /&lt;Param|&lt;Fragment/);

	const images = path.join(repo, 'public/images');
	await fs.rename(images, path.join(repo, 'other'));
	await fs.symlink(path.join(repo, 'other'), images, 'junction');
	await fs.rename(output, output + '-original');
	assert.throws(prepare, /without symlinks/);
});

test('Hugo links, definitions, steps and tabs share local routes, heading IDs and search', async (t) => {
	const options = await fixture(t, {
		'_index.md': [
			'# Start',
			'{{% note %}} Read [the **manual**]({{< relref "guide#run" >}} "Go")',
			'{{% /note%}}',
			'{{< tabs tabName1="Shell" tabName2="SDK" >}}',
			'{{< tab tabID="shell" >}}',
			'{{< steps >}}',
			'{{< step >}}',
			'Step **one**',
			'{{< /step >}}',
			'{{< step >}}',
			'~~~sh',
			'{{< /step >}}',
			'~~~',
			'{{< /step >}}',
			'{{< /steps >}}',
			'{{< /tab >}}',
			'{{< tab tabID="sdk" >}}',
			'## Connect',
			'Read [Guide].',
			'{{< /tab >}}',
			'{{< /tabs >}}',
			'',
			'[Guide]: {{% ref path="/guide.md#run" %}}'
		].join('\n'),
		'guide.md': '---\nslug: api\n---\n# Guide\n\n## Run\n\n[Home]({{< relref "docs" >}})'
	});
	const { html, manifest, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const page = html.get('/');
	assert.match(page, /data-ms-notice="note"/);
	assert.equal(page.match(/href="\/manual\/content\/api#run"/g).length, 2);
	assert.match(page, /title="Go">the <strong>manual<\/strong>/);
	assert.match(page, /data-ms-panel="shell"[^>]*><strong>Shell<\/strong>/);
	assert.match(page, /<ol><li><p>Step <strong>one<\/strong>/);
	assert.match(page, /\{\{&lt; \/step &gt;\}\}/);
	assert.match(page, /id="connect"/);
	assert.match(html.get('/content/api'), /href="\/manual\/"/);
	assert.equal(manifest.pages[0].headings.at(-1).title, 'Connect');
	assert.match(manifest.pages[0].searchText, /SDK/);
});

test('missing Hugo destinations are reported separately from broken ordinary links', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Home\n\n[Article]({{< ref "/blog" >}}) [API]({{< relref "api#old" >}}) [Original](api#old) [Regular](/blog)',
		'api.md': '# API'
	});
	const { html, warnings, errors } = await compileDocs(options);
	assert.equal(warnings.length, 2);
	assert.equal(errors.length, 2);
	assert.match(html.get('/'), /<span>Article<\/span> <a href="\/manual\/content\/api">API<\/a>/);
	options.config = {
		externalLinks: { blog: 'https://example.org/blog' },
		fragmentAliases: { 'api.md#old': 'api.md#api' }
	};
	const repaired = await compileDocs(options);
	assert.deepEqual([...repaired.warnings, ...repaired.errors], []);
	assert.match(repaired.html.get('/'), /https:\/\/example.org\/blog/);
});

test('includes expand recursively, index visible sections and invalidate only affected pages', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home\n\n[Jump](#shared)\n\n{{% include "/parts/intro.markdown" %}}',
		'parts/intro.markdown':
			'---\ntitle: Private metadata\n---\n## Shared\n\n[Read](more.md)\n\n{{#include nested.markdown}}',
		'parts/nested.markdown':
			'A unique phrase\n\n<script>never()</script>\n\n{{#include "my sample.rs":focus}}',
		'parts/my sample.rs':
			'ignored\n// ANCHOR: focus\nlet bright = 3;\n// ANCHOR_END: focus\nsecret',
		'more.md': '# More'
	});
	const compile = createDocsCompiler(options);
	const initial = await compile();
	assert.deepEqual([...initial.errors, ...initial.warnings], []);
	assert.equal(initial.assets.size, 0);
	assert.match(initial.html.get('/'), /id="shared"/);
	assert.match(initial.html.get('/'), /href="\/manual\/content\/more"/);
	assert.match(initial.html.get('/'), /language-rust/);
	assert.doesNotMatch(
		initial.html.get('/'),
		/never|secret|Private metadata|ignored|ANCHOR|include/
	);
	assert.match(initial.manifest.pages[0].searchText, /unique phrase/);
	assert.match(
		initial.manifest.searchIndex[0].sections.find((s) => s.id === 'shared').code,
		/bright/
	);
	const file = path.join(options.rootDir, 'docs/parts/my sample.rs');
	await fs.writeFile(file, '// ANCHOR: focus\nlet changed = 4;\n// ANCHOR_END: focus');
	const updated = await compile([file]);
	assert.deepEqual(updated.stats, { parsed: 1, rendered: 1 });
	assert.match(updated.html.get('/'), /changed/);
	assert.deepEqual(updated.html, (await compileDocs(options)).html);
	await fs.unlink(file);
	const missing = await compile([file]);
	assert.match(missing.warnings.join(), /missing or unsafe include/);
	assert.doesNotMatch(missing.html.get('/'), /changed/);
	await fs.writeFile(file, '// ANCHOR: focus\nrestored\n// ANCHOR_END: focus');
	assert.match((await compile([file])).html.get('/'), /restored/);
});

test('repository snippets keep wrapper headings, sections, fences and incremental search in sync', async (t) => {
	const options = await fixture(t, {
		'index.md': '--8<-- "README.md"\n\n[Changes](changelog.md#latest)',
		'changelog.md': '--8<-- "CHANGELOG.md:release"',
		'../README.md': '# Public manual\n\n~~~text\n--8<-- "LICENSE:1:1"\n~~~',
		'../CHANGELOG.md':
			'Private preamble\n--8<-- [start:release]\n# Latest\n\nNew release.\n--8<-- [end:release]',
		'../LICENSE': 'Shared license\nOther terms'
	});
	options.config = {
		repositoryIncludes: { dir: '..', files: ['README.md', 'CHANGELOG.md', 'LICENSE'] }
	};
	const compile = createDocsCompiler(options);
	const first = await compile();
	assert.deepEqual([...first.warnings, ...first.errors], []);
	assert.equal(first.manifest.pages.find((p) => p.route === '/').title, 'Public manual');
	assert.match(first.html.get('/'), /Shared license/);
	assert.doesNotMatch(first.html.get('/'), /Other terms/);
	assert.match(first.html.get('/content/changelog'), /id="latest"/);
	assert.doesNotMatch(first.html.get('/content/changelog'), /Private preamble/);
	assert.match(JSON.stringify(first.manifest.searchIndex), /New release/);
	const file = path.join(options.rootDir, 'README.md');
	await fs.writeFile(file, '# Updated manual');
	const next = await compile([file]);
	assert.equal(next.stats.parsed, 1);
	assert.match(next.html.get('/'), /Updated manual/);
	const local = path.join(options.rootDir, 'docs/README.md');
	await fs.writeFile(local, '# Local manual');
	assert.match((await compile([local])).html.get('/'), /Local manual/);
	await fs.rm(local);
	assert.match((await compile([local])).html.get('/'), /Updated manual/);
});

test('repository images follow rendered snippets, local overrides and edits without exposing SVG documents', async (t) => {
	const svg = '<svg xmlns="http://www.w3.org/2000/svg"><title>Demo</title></svg>';
	const options = await fixture(t, {
		'guide/start.md': '# Start\n\n--8<-- "README.md"\n\n![Local](logo.png)',
		'guide/logo.png': 'local',
		'../README.md': [
			'![Animation](./demo.svg#screen)',
			'<img src="images/a%20b.png?v=2#dark" alt="Example">',
			'![Local](logo.png)',
			'`![Unused](ignore.png)`'
		].join('\n\n'),
		'../demo.svg': svg,
		'../images/a b.png': 'source',
		'../logo.png': 'external',
		'../ignore.png': 'unused'
	});
	options.config = { repositoryIncludes: { dir: '..', files: ['README.md'] } };
	const watched = new Set();
	const compile = createDocsCompiler({ ...options, watchImage: (file) => watched.add(file) });
	const result = await compile();
	const html = result.html.get('/content/guide/start');
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.match(html, /src="\/manual\/content\/guide\/images\/a%20b.png\?v=2#dark"/);
	assert.match(html, /src="data:image\/svg\+xml;base64,[^"]+#screen"/);
	assert.doesNotMatch(html, /data-ms-image|<svg|Demo/);
	assert.equal(
		result.assets.get('guide/logo.png'),
		path.join(options.rootDir, 'docs/guide/logo.png')
	);
	assert.deepEqual([...result.repositoryImages.keys()], ['demo.svg', 'images/a b.png']);
	assert.deepEqual(watched, new Set(result.repositoryImages.values()));
	const file = path.join(options.rootDir, 'demo.svg');
	await fs.writeFile(file, svg.replace('Demo', 'New'));
	const updated = await compile([file]);
	assert.notEqual(updated.html.get('/content/guide/start'), html);
	await fs.rm(file);
	assert.match((await compile([file])).errors.join(), /demo.svg/);
	await fs.writeFile(file, svg);
	assert.deepEqual((await compile([file])).errors, []);
});

test('a project image and an absolute site image with the same name keep separate URLs', async (t) => {
	const options = await fixture(t, {
		'index.md': '![Site](/demo.png)\n\n--8<-- "README.md"\n\n![Site again](/demo.png)',
		'../README.md': '# Project\n\n![Project](demo.png)',
		'../demo.png': 'project',
		'../public/demo.png': 'site'
	});
	options.config = {
		imageRoot: '../public',
		repositoryIncludes: { dir: '..', files: ['README.md'] }
	};
	const result = await compileDocs(options);
	assert.deepEqual(result.errors, []);
	assert.equal(result.assets.get('demo.png'), path.join(options.rootDir, 'public/demo.png'));
	assert.equal(
		result.assets.get('repository-images/demo.png'),
		path.join(options.rootDir, 'demo.png')
	);
	assert.match(
		result.html.get('/'),
		/src="\/manual\/content\/repository-images\/demo.png" alt="Project"/
	);
	assert.equal(result.html.get('/').match(/src="\/manual\/content\/demo.png"/g).length, 2);
});

test('repository images reject forged markers, active SVG, hidden paths, traversal and symlinks', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Manual\n\n--8<-- "README.md"\n\n<img src="private.png" alt="Fake" data-ms-image="true">',
		'../README.md': [
			'![Active](active.svg)',
			'![Binary](binary.svg)',
			'![Linked](images/hidden.png)',
			'![Outside](../private.png)',
			'![Traversal](other/../private.png)',
			'![Absolute](/private.png)',
			'![Directory](other/private.png)',
			'![Hidden](.secret.png)',
			'[Download](private.png)',
			'![Hidden](images%2Fhidden.png)'
		].join('\n\n'),
		'../active.svg': '<svg onload="bad()"><script>bad()</script></svg>',
		'../binary.svg': 'secret\x00',
		'../private.png': 'secret',
		'../other/private.png': 'secret',
		'../.secret.png': 'secret',
		'../other/hidden.png': 'secret'
	});
	await fs.symlink(
		path.join(options.rootDir, 'other'),
		path.join(options.rootDir, 'images'),
		'junction'
	);
	options.config = { repositoryIncludes: { dir: '..', files: ['README.md'] } };
	const result = await compileDocs(options);
	assert.equal(result.repositoryImages.size, 0);
	assert.equal(result.assets.size, 0);
	assert.match(result.errors.join(), /private.png/);
	assert.doesNotMatch(result.html.get('/'), /data-ms-image|data:image|<script/);
});

test('repository snippets restrict filenames, drafts, cycles, traversal and symlinks', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Guide',
			'--8<-- "README.md"',
			'--8<-- "LICENSE"',
			'--8<-- "NOTICE"',
			'--8<-- "CONTRIBUTING.md"',
			'--8<-- "HISTORY.md"',
			'--8<-- "CHANGES.md"',
			'--8<-- "../SECURITY.md"',
			'--8<-- "x/../SECURITY.md"',
			'--8<-- "docs/SECURITY.md"',
			'--8<-- "personal.md"',
			'--8<-- "package.json"'
		].join('\n\n'),
		'../README.md': '--8<-- "README.md"',
		'../CONTRIBUTING.md': '---\ndraft: true\n---\n# Secret',
		'../LICENSE': 'secret\x00',
		'../CHANGES.md': 'secret',
		'../SECURITY.md': 'secret',
		'../personal.md': 'secret',
		'../package.json': '{"secret":true}'
	});
	const docs = path.join(options.rootDir, 'docs');
	await fs.symlink('../personal.md', path.join(docs, 'CHANGES.md'));
	await fs.symlink('personal.md', path.join(options.rootDir, 'HISTORY.md'));
	const files = [
		'README.md',
		'CONTRIBUTING.md',
		'LICENSE',
		'SECURITY.md',
		'HISTORY.md',
		'CHANGES.md'
	];
	options.config = { repositoryIncludes: { dir: '..', files } };
	const result = await compileDocs(options);
	assert.match(result.errors.join(), /circular include/);
	assert.match(result.errors.join(), /draft/);
	assert.match(result.errors.join(), /UTF-8/);
	assert.match(result.warnings.join(), /missing or unsafe include: HISTORY.md/);
	assert.doesNotMatch(result.html.get('/'), /secret/i);
	assert.equal(result.contentIssues.length, 11);
	for (const name of ['../README.md', '.env', 'docs/README.md', 'package.json', 'personal.md', 4]) {
		options.config.repositoryIncludes.files = [name];
		await assert.rejects(compileDocs(options), /repositoryIncludes/);
	}
});

test('checks each sanitized snippet block independently, including mixed fences and empty selections', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Guide',
			'<option>\n\n~~~python\n--8<-- "demo.py:example"\n~~~\n\n</option>',
			'~~~python\n--8<-- "demo.py:example"\n~~~',
			'~~~text\nbefore\n--8<-- "empty.txt"\n--8<-- "empty.txt"\nafter\n~~~',
			'--8<-- "demo.py:blank"',
			'<pre data-ms-snippet="fake"><code>ordinary</code></pre>'
		].join('\n\n'),
		'demo.py':
			'# --8<-- [start:example]\r\nprint("<script>&")\r\n# --8<-- [end:example]\r\n# --8<-- [start:blank]\r\n  \r\n# --8<-- [end:blank]',
		'empty.txt': ''
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual(result.errors, []);
	assert.equal(result.warnings.length, 3);
	assert.deepEqual(result.contentIssues, [
		{ source: 'index.md', kind: 'incomplete-snippet', target: 'demo.py:example', occurrences: 1 },
		{ source: 'index.md', kind: 'incomplete-snippet', target: 'empty.txt', occurrences: 2 },
		{ source: 'index.md', kind: 'incomplete-snippet', target: 'demo.py:blank', occurrences: 1 }
	]);
	const html = result.html.get('/');
	assert.doesNotMatch(html, /data-ms-snippet|<script>/);
	assert.equal(innerText(parseDocument(html)).split('print("<script>&")').length, 2);
	assert.deepEqual((await compile()).contentIssues, result.contentIssues);
	const file = path.join(options.rootDir, 'docs/empty.txt');
	await fs.writeFile(file, 'literal --8<-- "example.py"');
	const changed = await compile([file]);
	assert.deepEqual(
		changed.contentIssues,
		result.contentIssues.filter((item) => item.target !== 'empty.txt')
	);
});

test('flags visible PyMdown helpers that bypass expansion without reading them or flagging literals', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Start',
			'<div>\n--8<-- "python/secret.py:sample"\n</div>',
			'<section>\n--8<--\npython/other.py\n; ignore.py\n--8<--\n</section>',
			'~~~md\n--8<-- "example.py"\n~~~',
			'<pre>--8&lt;-- "example.py"</pre>',
			'<!-- --8<-- "example.py" -->',
			'Inline --8<-- "example.py"',
			';--8<-- "example.py"',
			'\\--8<-- "example.py"'
		].join('\n\n'),
		'src/python/secret.py': 'private'
	});
	const result = await compileDocs({ ...options, autoRepair: {} });
	assert.deepEqual(result.errors, []);
	assert.deepEqual(result.contentIssues, [
		{
			source: 'index.md',
			kind: 'unexpanded-snippet',
			target: 'python/secret.py:sample',
			occurrences: 1
		},
		{ source: 'index.md', kind: 'unexpanded-snippet', target: 'python/other.py', occurrences: 1 }
	]);
	assert.equal(result.companionFiles.size, 0);
	assert.doesNotMatch(result.html.get('/'), /private/);
});

test('hidden HTML cannot supply titles, anchors, links, search hits or footnote bodies', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'<div HIDDEN="until-found">',
			'# SECRET_HEADER',
			'[Missing](secret.md) ![Hidden](secret.png) [^secret]',
			'[^secret]: SECRET_NOTE',
			'</div>',
			'# Manual <span hidden>SECRET_NAME</span>',
			'Before<img hidden src="secret.png">After',
			'<Custom hidden id="secret"><span>SECRET_TEXT</span></Custom>',
			'<span aria-hidden="true">Still visible</span>',
			'=== "First"\n\n    Primary',
			'=== "Second"\n\n    Alternate',
			'\u0060<span hidden>\u0060 is literal.',
			'~~~\n<div hidden>Example</div>\n~~~'
		].join('\n\n'),
		'other.md': '<h1 hidden>SECRET_HTML</h1>\n\n<h1>Guide</h1>'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	assert.deepEqual(
		result.manifest.pages.map((page) => page.title),
		['Manual', 'Guide']
	);
	assert.doesNotMatch(JSON.stringify([result.manifest, ...result.html]), /secret/i);
	const html = result.html.get('/');
	assert.match(html, /<h1 id="manual">/);
	assert.match(html, /BeforeAfter/);
	assert.match(html, /<span aria-hidden="true">Still visible<\/span>/);
	assert.match(html, /Primary[\s\S]*Alternate/);
	assert.match(html, /&lt;span hidden&gt;/);
	assert.match(html, /&lt;div hidden&gt;Example/);
});

test('hidden setup snippets stay out of public articles, search and directory discovery', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Guide',
			'<div style="display:none">\n```python exec="on"\n--8<-- "python/secret.py:setup"\n```\n</div>',
			'<div style=\'display: none;\'>\n~~~python\n--8<-- "python/missing.py"\n~~~\n</div>',
			'<div hidden>\n~~~js\n--8<-- "python/other.py"\n~~~\n</div>',
			'Following paragraph',
			'~~~python\n--8<-- "python/demo.py"\n~~~',
			'<div style="display:none">\nVisible prose\n~~~python\n--8<-- "raw.py"\n~~~\n</div>'
		].join('\n\n'),
		'src/python/demo.py': 'print("public")',
		'src/python/secret.py': 'private'
	});
	const result = await compileDocs({ ...options, autoRepair: {} });
	assert.deepEqual(result.errors, []);
	assert.deepEqual(result.contentIssues, [
		{ source: 'index.md', kind: 'unexpanded-snippet', target: 'raw.py', occurrences: 1 }
	]);
	for (const text of [result.html.get('/'), result.manifest.pages[0].searchText]) {
		assert.match(text, /Following paragraph/);
		assert.match(text, /Visible prose/);
		assert.match(text, /public/);
		assert.doesNotMatch(text, /setup|private|secret|missing|other\.py|exec=/);
	}
});

test('discovered roots follow valid sections, ambiguity, local overrides and cache changes', async (t) => {
	const code = (line) => '# --8<-- [start:demo]\n' + line + '\n# --8<-- [end:demo]';
	const options = await fixture(t, {
		'index.md': '# Index\n\n~~~python\n--8<-- "python/test.py:demo"\n~~~',
		'other.md': '# Unrelated',
		'src/python/test.py': code('first'),
		'../snippets/python/test.py': code('wrong').replace('start:demo', 'start:other')
	});
	const root = options.rootDir;
	const source = path.join(root, 'docs');
	const input = path.join(source, 'src/python/test.py');
	const conflict = path.join(root, 'snippets/python/test.py');
	const watched = new Set();
	options.autoRepair = { projectRoot: root, source };
	options.watchImage = (file) => watched.add(file);
	const compile = createDocsCompiler(options);
	const first = await compile();
	assert.deepEqual(first.repairs.includeRoots, { python: 'src/python' });
	assert.match(first.html.get('/'), /first/);
	assert.match(first.manifest.pages[0].searchText, /first/);
	assert.deepEqual([...first.companionFiles], [input]);
	assert.ok(watched.has(input) && watched.has(conflict));
	assert.deepEqual((await compile()).stats, { parsed: 0, rendered: 0 });
	await fs.writeFile(input, code('changed'));
	assert.match((await compile([input])).html.get('/'), /changed/);
	await fs.writeFile(conflict, code('second'));
	const ambiguous = await compile([conflict]);
	assert.equal(ambiguous.repairs.includeRoots, undefined);
	assert.equal(ambiguous.warnings.length, 1);
	assert.match(ambiguous.warnings[0], /multiple snippet directories match python/);
	assert.match(ambiguous.warnings[0], /"\.\.\/snippets\/python"/);
	assert.match(ambiguous.warnings[0], /"src\/python"/);
	assert.doesNotMatch(ambiguous.html.get('/'), /changed|second/);
	assert.deepEqual(ambiguous.contentIssues, [
		{ source: 'index.md', kind: 'ambiguous-snippet', target: 'python/test.py', occurrences: 1 }
	]);
	const report = reviewHtml(
		new Map([['/', { source: 'index.md', issues: [], review: ambiguous.contentIssues }]]),
		'',
		'Docs',
		[],
		[]
	);
	assert.match(report, /Multiple snippet directories match python\/test.py/);
	assert.match(report, /one trusted folder in includeRoots/);
	assert.doesNotMatch(report, /snippets\/python|src\/python/);
	await fs.rm(input);
	assert.match((await compile([input])).html.get('/'), /second/);
	const local = path.join(source, 'python/test.py');
	await fs.mkdir(path.dirname(local));
	await fs.writeFile(local, code('local'));
	const overridden = await compile([local]);
	assert.equal(overridden.repairs.includeRoots, undefined);
	assert.match(overridden.html.get('/'), /local/);
	assert.deepEqual(overridden.html, (await compileDocs(options)).html);
});

test('a detached guide discovers only its own examples, and explicit roots take precedence', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n--8<-- "python/start.py:1:1"',
		'src/python/start.py': 'local',
		'../snippets/python/.git/config': '',
		'../snippets/python/start.py': 'outside'
	});
	const detected = await compileDocs({ ...options, autoRepair: {} });
	assert.deepEqual(detected.repairs.includeRoots, { python: 'src/python' });
	assert.match(detected.html.get('/'), /local/);
	assert.doesNotMatch(detected.html.get('/'), /outside/);
	const checkout = await compileDocs({ ...options, autoRepair: { projectRoot: options.rootDir } });
	assert.deepEqual(checkout.repairs.includeRoots, { python: 'src/python' });
	const explicit = await compileDocs({
		...options,
		config: { includeRoots: { python: '../snippets/python' } }
	});
	assert.match(explicit.html.get('/'), /outside/);
	assert.match((await compileDocs(options)).html.get('/'), /Include unavailable/);
});

test('copied manuals prefer their own examples and respect exact paths in the original manual', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n--8<-- "python/start.py:1:1"\n\n--8<-- "examples/example.rs"',
		'src/python/start.py': 'edited',
		'../checkout/docs/guide/python/start.py': 'original',
		'../checkout/docs/guide/examples/example.rs': 'fn main() {}',
		'../checkout/docs/src/python/start.py': 'unrelated'
	});
	const projectRoot = path.join(options.rootDir, 'checkout');
	const source = path.join(projectRoot, 'docs/guide');
	const compile = createDocsCompiler({ ...options, autoRepair: { projectRoot, source } });
	const first = await compile();
	assert.deepEqual(first.repairs.includeRoots, {
		python: 'src/python',
		examples: '../checkout/docs/guide/examples'
	});
	assert.match(first.html.get('/'), /edited/);
	assert.doesNotMatch(first.html.get('/'), /original|unrelated/);
	const edited = path.join(options.rootDir, 'docs/src/python/start.py');
	await fs.rm(edited);
	const restored = await compile([edited]);
	assert.equal(restored.repairs.includeRoots.python, '../checkout/docs/guide/python');
	assert.match(restored.html.get('/'), /original/);
	const original = path.join(source, 'python/start.py');
	await fs.rm(original);
	const incomplete = await compile([original]);
	assert.equal(incomplete.repairs.includeRoots.python, undefined);
	assert.doesNotMatch(incomplete.html.get('/'), /unrelated/);
	assert.match(incomplete.html.get('/'), /Include unavailable/);
});

test('one discovered directory must satisfy all live PyMdown requests without crossing trust boundaries', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n--8<-- "python/demo.py:demo"\n\n--8<-- "rust/main.rs"',
		'other.md': '# More\n\n--8<-- "python/other.py"',
		'src/python/demo.py': '# --8<-- [start:demo]\nprivate\n# --8<-- [end:demo]',
		'../snippets/python/other.py': 'private',
		'../src/rust/main.rs': 'private',
		'../examples/rust/.git': 'gitdir: ../nested',
		'../examples/rust/main.rs': 'private',
		'../secret/rust/main.rs': 'private'
	});
	const root = options.rootDir;
	const source = path.join(root, 'docs');
	options.autoRepair = { source, projectRoot: root };
	await fs.symlink(path.join(root, 'secret'), path.join(source, 'snippets'), 'junction');
	async function blocked() {
		const result = await compileDocs(options);
		assert.equal(result.repairs.includeRoots, undefined);
		assert.deepEqual(result.errors, []);
		assert.equal(result.companionFiles.size, 0);
		assert.doesNotMatch([...result.html.values()].join(''), /private/);
	}
	await blocked();
	const dir = path.join(source, 'src/python');
	await fs.writeFile(path.join(dir, 'other.py'), 'second');
	for (const text of [
		'private',
		'# --8<-- [start:demo]\nprivate',
		'# --8<-- [start:demo]\n# --8<-- [end:demo]',
		'# --8<-- [start:demo]\nprivate\0\n# --8<-- [end:demo]',
		'# --8<-- [start:demo]\nprivate\n# --8<-- [end:demo]\n'.repeat(2)
	]) {
		await fs.writeFile(path.join(dir, 'demo.py'), text);
		await blocked();
	}
});

test('PyMdown snippets include Markdown, sections and ordered ranges across nested examples', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home\n\n[Setup](guide/tutorial.md#setup)',
		'guide/tutorial.md': [
			'--8<-- "partials/title.markdown"',
			'',
			'Before the list.',
			'--8<--',
			'; ignored.md',
			'partials/body.markdown',
			'',
			'other file.txt:2:3,5:5',
			'--8<--',
			'',
			'??? example "Try it"',
			'',
			'    === "Source"',
			'',
			'        ~~~cpp',
			'          --8<-- "docs/examples/sample.cpp:demo"',
			'        ~~~',
			'',
			'    === "Output"',
			'',
			'        ~~~',
			'        -8<-',
			'        examples/sample.output:-2:',
			'        ; skip.py',
			'        examples/sample.output:2:2',
			'        -8<-',
			'        ~~~'
		].join('\n'),
		'partials/title.markdown': '---\ntitle: metadata only\n---\n# Sample guide {: #top }',
		'partials/body.markdown':
			"## Setup { #setup }\n\n[Next](next.md)\n\n-8<- 'partials/nested.markdown'",
		'partials/nested.markdown': 'A unique snippet phrase.',
		'guide/next.md': '# Next',
		'other file.txt': 'hide\r\nfirst\r\nsecond\r\nhide\r\nthird\r\n',
		'examples/sample.cpp':
			'hide\n// --8<-- [start:demo]\nint selected = 1;\nrun();\n// --8<-- [end:demo]\nhide',
		'examples/sample.output': 'hide\nalpha\nbeta\ngamma'
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	assert.equal(result.assets.size, 0);
	const route = '/content/guide/tutorial';
	const page = result.manifest.pages.find((entry) => entry.route === route);
	assert.equal(page.title, 'Sample guide');
	assert.deepEqual(
		page.headings.map((item) => item.id),
		['top', 'setup']
	);
	const output = result.html.get(route);
	assert.match(output, /href="\/manual\/content\/guide\/next"/);
	assert.match(output, /<details><summary>Try it<\/summary>/);
	assert.match(output, /class="hljs language-cpp"/);
	assert.doesNotMatch(output, /hide|ignored|metadata only|8&lt;|skip\.py/);
	const text = innerText(parseDocument(output));
	assert.match(text, /first\nsecond\nthird/);
	assert.ok(text.includes('  int selected = 1;\n  run();'));
	assert.match(text, /beta\ngamma\nalpha/);
	assert.match(page.searchText, /unique snippet phrase/);
	const input = path.join(options.rootDir, 'docs/partials/nested.markdown');
	await fs.writeFile(input, 'Updated snippet.');
	const updated = await compile([input]);
	assert.deepEqual(updated.stats, { parsed: 1, rendered: 1 });
	assert.match(updated.html.get(route), /Updated snippet/);
	assert.deepEqual(updated.html, (await compileDocs(options)).html);
});

test('PyMdown section markers stay out of public Markdown and tracked snippets follow file changes', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Start\n\n--8<-- "content/shared.md:example"\n\n--8<-- "docs/plain.txt"',
		'shared.md': '# Shared\n\n--8<-- [start:example]\nOnly this\n--8<-- [end:example]\n\nOutside',
		'plain.txt': 'local'
	});
	const compile = createDocsCompiler(options);
	const initial = await compile();
	assert.deepEqual([...initial.errors, ...initial.warnings], []);
	assert.match(initial.html.get('/'), /Only this/);
	assert.match(initial.html.get('/'), /local/);
	assert.doesNotMatch(initial.html.get('/'), /Outside|8&lt;/);
	assert.match(initial.html.get('/content/shared'), /Outside/);
	assert.doesNotMatch(initial.html.get('/content/shared'), /8&lt;/);
	const nested = path.join(options.rootDir, 'docs/docs');
	await fs.mkdir(nested);
	const missing = await compile([nested]);
	assert.match(missing.warnings.join(), /missing or unsafe include: docs\/plain.txt/);
	const file = path.join(nested, 'plain.txt');
	await fs.writeFile(file, 'nested');
	const updated = await compile([file]);
	assert.match(updated.html.get('/'), /nested/);
	assert.deepEqual(updated.html, (await compileDocs(options)).html);
});

test('SVG snippets use local image assets in prose and nested figures, never inline SVG markup', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Charts',
			'',
			'--8<-- "figures/chart one.svg"',
			'',
			'<div class="grid" markdown>',
			'<figure><div>',
			'--8<-- "figures/trend.svg"',
			'</div></figure>',
			'<div markdown>',
			'--8<-- "figures/chart one.svg"',
			'</div>',
			'<pre>--8<-- "private.svg"</pre>',
			'<!-- --8<-- "private.svg" -->',
			'</div>'
		].join('\n'),
		'figures/chart one.svg':
			'<svg onload="bad()"><title>Revenue &amp; expenses</title><script>bad()</script></svg>',
		'figures/trend.svg': '<svg></svg>'
	});
	const { html, assets, warnings, errors } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	assert.deepEqual([...assets.keys()].sort(), ['figures/chart one.svg', 'figures/trend.svg']);
	const output = html.get('/');
	assert.equal(output.match(/src="\/manual\/content\/figures\/chart%20one.svg"/g).length, 2);
	assert.match(output, /alt="Revenue &amp; expenses"/);
	assert.match(output, /alt="trend"/);
	assert.doesNotMatch(output, /onload|<svg|bad\(\)|<script/);
});

test('checkout-relative SVG snippets resolve only inside the exact manual and respect local overrides', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n<div>\n--8<-- "docs/source/guide/images/chart.svg"\n</div>',
		'images/chart.svg': '<svg onload="bad()"><title>Local diagram</title></svg>',
		'../external/chart.svg': '<svg><title>Outside</title></svg>'
	});
	const site = { repositoryPath: 'docs/source/guide' };
	const compile = createDocsCompiler({ ...options, config: { site } });
	const local = await compile();
	assert.deepEqual([...local.errors, ...local.warnings], []);
	assert.deepEqual([...local.assets.keys()], ['images/chart.svg']);
	assert.match(
		local.html.get('/'),
		/src="\/manual\/content\/images\/chart.svg" alt="Local diagram"/
	);
	assert.doesNotMatch(local.html.get('/'), /<svg|bad\(\)/);
	for (const config of [
		{ site: { repositoryPath: 'docs/source/guid' } },
		{ site, includeRoots: { 'docs/source/guide/images': '../external' } }
	]) {
		const blocked = await compileDocs({ ...options, config });
		assert.equal(blocked.assets.size, 0);
		assert.doesNotMatch(blocked.html.get('/'), /Local diagram|Outside/);
		assert.equal(blocked.contentIssues[0].kind, 'unavailable-include');
	}
	const root = path.join(options.rootDir, 'docs');
	const alias = path.join(root, 'source/guide/images/chart.svg');
	await fs.mkdir(path.dirname(alias), { recursive: true });
	await fs.writeFile(alias, '<svg><title>Shorter path</title></svg>');
	assert.match((await compile([path.join(root, 'source'), alias])).html.get('/'), /Shorter path/);
	const direct = path.join(root, 'docs/source/guide/images/chart.svg');
	await fs.mkdir(path.dirname(direct), { recursive: true });
	await fs.writeFile(direct, '<svg><title>Exact path</title></svg>');
	assert.match((await compile([path.join(root, 'docs'), direct])).html.get('/'), /Exact path/);
	await fs.rm(path.join(root, 'docs'), { recursive: true });
	await fs.rm(path.join(root, 'source'), { recursive: true });
	await fs.symlink(path.join(options.rootDir, 'external'), path.join(root, 'source'), 'junction');
	const blocked = await compileDocs({ ...options, config: { site } });
	assert.equal(blocked.assets.size, 0);
	assert.match(blocked.warnings.join(), /missing or unsafe include/);
});

test('PyMdown respects escapes, literal examples and the original boundaries of a code fence', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Literal',
			'',
			';--8<-- "absent.txt"',
			'',
			'Inline `--8<-- "absent.txt"`',
			'',
			'    --8<-- "absent.txt"',
			'',
			'~~~md',
			'--8<-- "absent.txt"',
			'~~~',
			'',
			'~~~text',
			';--8<-- "absent.txt"',
			'{{#include readme.txt}}',
			'--8<-- "example.txt"',
			'~~~',
			'',
			'<!--',
			'--8<-- "absent.txt"',
			'-->'
		].join('\n'),
		'readme.txt': '--8<-- "absent.txt"',
		'example.txt': '~~~\n<script>bad()</script>\n{{#include absent.txt}}\n# Forged'
	});
	const { html, warnings, errors, contentIssues } = await compileDocs(options);
	assert.deepEqual([...warnings, ...errors, ...contentIssues], []);
	const output = html.get('/');
	assert.doesNotMatch(output, /<script>|id="forged"|Include unavailable/);
	const text = innerText(parseDocument(output));
	assert.equal(text.match(/--8<-- "absent.txt"/g).length, 6);
	assert.doesNotMatch(text, /;--8</);
	assert.match(text, /~~~\n<script>bad\(\)<\/script>\n\{\{#include absent.txt\}\}/);
});

test('PyMdown reports bad paths, selectors, drafts and cycles without exposing their contents', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'--8<-- "missing.txt"',
			'--8<-- "missing.txt"',
			'--8<-- "loop.markdown"',
			'--8<-- "draft.md"',
			'--8<-- "https://example.org/code.js"',
			'--8<-- "/outside.txt"',
			'--8<-- "../outside.txt"',
			'--8<-- ".private.txt"',
			'--8<-- "docs/hop/outside.txt"',
			'--8<-- "binary.output"',
			'--8<-- "sample.py:wrong"',
			'--8<-- "sample.py:2:1"',
			'--8<-- "sample.py:1:1,1:1"',
			'--8<-- "trusted/raw.svg"'
		].join('\n\n'),
		'loop.markdown': '--8<-- "index.md"',
		'draft.md': '---\ndraft: true\n---\n# Secret',
		'../outside.txt': 'secret',
		'.private.txt': 'secret',
		'../examples/raw.svg': '<svg><title>secret</title></svg>',
		'binary.output': 'secret\x00',
		'sample.py': 'secret'
	});
	options.config = { includeRoots: { trusted: '../examples' } };
	await fs.symlink(options.rootDir, path.join(options.rootDir, 'docs/hop'), 'junction');
	const result = await compileDocs(options);
	const messages = [...result.errors, ...result.warnings].join('\n');
	for (const issue of [
		'unsupported include path',
		'outside the Markdown directory',
		'missing or unsafe include',
		'circular include',
		'cannot include a draft',
		'invalid include range',
		'UTF-8'
	])
		assert.ok(messages.includes(issue), issue);
	assert.equal(result.contentIssues.find((item) => item.target === 'missing.txt').occurrences, 2);
	assert.equal(
		result.contentIssues.reduce((sum, item) => sum + item.occurrences, 0),
		14
	);
	assert.doesNotMatch(result.html.get('/'), /secret/i);
	assert.equal(result.assets.size, 0);
});

test('mdBook selects ranges and Rust anchors and leaves escaped examples literal', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'{{#include "file name.txt":2:3}}',
			'',
			'~~~rust,no_run',
			'{{#rustdoc_include sample.rs:chosen}}',
			'~~~',
			'',
			'{{#playground demo.rs editable}}',
			'',
			'\\{{#include absent.txt}}',
			'',
			'`{{#include absent.txt}}`',
			'',
			'    {{#include absent.txt}}',
			'',
			'~~~md',
			'{{#include absent.txt}}',
			'~~~',
			'',
			'<!--',
			'{{#include absent.txt}}',
			'-->'
		].join('\n'),
		'file name.txt': 'before\nfirst <script>\nlast\nafter',
		'sample.rs': 'secret\n// ANCHOR: chosen\nlet choice = true;\n// ANCHOR_END: chosen\nsecret',
		'demo.rs': 'fn main() {\n# hidden();\n    demo();\n}'
	});
	const { html, warnings, errors } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const page = html.get('/');
	assert.match(page, /first &lt;script&gt;\nlast/);
	assert.match(page, /choice/);
	assert.match(page, /demo/);
	assert.doesNotMatch(page, /secret|hidden|before|after|<script>|ANCHOR/);
	assert.equal(page.match(/absent.txt/g).length, 4);
});

test('include paths, draft exclusions, cycles, invalid selectors and source limits fail safely', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Safety',
			'{{#include ../private.txt}}',
			'{{#include .hidden.txt}}',
			'{{#include node_modules/example.js}}',
			'{{#include /etc/passwd}}',
			'{{#include hop/private.txt}}',
			'{{#include link.txt}}',
			'{{#include draft.md}}',
			'{{#include cycle.markdown}}',
			'{{#include sample.txt:bad}}',
			'{{#include sample.txt:9:4}}',
			'{{#include binary.txt}}',
			'{{#include large.txt}}'
		].join('\n\n'),
		'../private.txt': 'secret',
		'.hidden.txt': 'secret',
		'node_modules/example.js': 'secret',
		'draft.md': '---\ndraft: true\n---\n# Secret',
		'cycle.markdown': '{{#include index.md}}',
		'sample.txt': 'secret',
		'binary.txt': 'secret\x00',
		'large.txt': 'x'.repeat(1024 * 1024 + 1)
	});
	await fs.symlink(options.rootDir, path.join(options.rootDir, 'docs/hop'), 'junction');
	await fs.symlink(
		path.join(options.rootDir, 'private.txt'),
		path.join(options.rootDir, 'docs/link.txt')
	);
	const { html, warnings, errors, manifest } = await compileDocs(options);
	const all = [...warnings, ...errors].join('\n');
	for (const message of [
		'outside the Markdown',
		'unsupported include',
		'missing or unsafe include',
		'cannot include a draft',
		'circular include',
		'invalid include range',
		'UTF-8',
		'size limit'
	])
		assert.ok(all.includes(message), message);
	assert.doesNotMatch(html.get('/'), /secret/i);
	assert.doesNotMatch(manifest.pages[0].searchText, /secret/i);
	for (const includeRoots of [
		true,
		[],
		{ src: 'hop' },
		{ src: '/etc' },
		{ src: '../.private' },
		{ '../': '../src' }
	])
		await assert.rejects(compileDocs({ ...options, config: { includeRoots } }), /includeRoots/);
});

test('includes show highlighted code as text, watch companion files and skip excluded drafts', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Example\n\n{* docs_src/example.py hl[1,3:4] *}',
		'other.md': '# Other',
		'draft.md': '---\ndraft: true\n---\n# Hidden\n\n{{#include missing.rs}}',
		'../examples/example.py': 'def demo():\n    print("<script>")\n    return 42\n# Done'
	});
	options.config = { includeRoots: { docs_src: '../examples' } };
	const compile = createDocsCompiler(options);
	const initial = await compile();
	assert.deepEqual([...initial.errors, ...initial.warnings], []);
	assert.equal(initial.assets.size, 0);
	const page = initial.html.get('/');
	assert.match(page, /language-python/);
	assert.equal(page.match(/class="ms-highlight"/g).length, 3);
	assert.match(page, /&lt;script&gt;/);
	assert.doesNotMatch(page, /<script>|docs_src|missing.rs/);
	const file = path.join(options.rootDir, 'examples/example.py');
	await fs.writeFile(file, 'print("Updated")');
	const result = await compile([file]);
	assert.deepEqual(result.stats, { parsed: 1, rendered: 1 });
	assert.match(result.html.get('/'), /Updated/);
	assert.deepEqual(result.manifest, (await compileDocs(options)).manifest);
});

test('Hugo glossary shorthand uses unique published terms and respects real destinations', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Home\n\n[Categories](g) [Tag](g) [Missing](g) [Shared](g) [Jump](glossary/#category)',
		'glossary/_index.md': '---\ntitle: Glossary\n---\n\n{{% glossary %}}',
		'glossary/category.md':
			'---\ntitle: Category\nparams:\n  variants: [tag, shared]\n---\nA class of items.',
		'glossary/group.md': '---\ntitle: Group\nparams:\n  variants: [shared]\n---\nA set of items.',
		'glossary/missing.md': '---\ndraft: true\ntitle: Missing\n---\nHidden term.',
		'example.md': '# Literal\n\n    {{% glossary %}}'
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.equal(result.errors.length, 2);
	assert.ok(result.errors.every((issue) => issue.endsWith('link target not found: g')));
	assert.equal(
		result.html.get('/').match(/href="\/manual\/content\/glossary#category"/g).length,
		3
	);
	const glossary = result.html.get('/content/glossary');
	assert.match(glossary, /id="category"/);
	assert.match(glossary, /A class of items/);
	assert.doesNotMatch(glossary, /Hidden term|glossary %/);
	assert.match(result.html.get('/content/example'), /glossary %/);
	const file = path.join(options.rootDir, 'docs/g.md');
	await fs.writeFile(file, '# Real page');
	const real = await compile([file]);
	assert.deepEqual(real.errors, []);
	assert.equal(real.html.get('/').match(/href="\/manual\/content\/g"/g).length, 4);
});

test('glossary definitions follow additions, edits and ambiguity during preview', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Home\n\n{{% glossary-term "code sample" %}} More here.',
		'quick-reference/glossary/_index.md': '---\ntitle: Glossary\n---\n{{% glossary %}}',
		'glossary/_index.md': '# Other'
	});
	const compile = createDocsCompiler(options);
	assert.match((await compile()).warnings.join(), /missing glossary term/);
	const file = path.join(options.rootDir, 'docs/quick-reference/glossary/code-sample.md');
	await fs.writeFile(file, '---\ntitle: Code sample\n---\nThe **definition**.');
	const first = await compile([file]);
	assert.deepEqual([...first.errors, ...first.warnings], []);
	assert.match(first.html.get('/'), /<strong>definition<\/strong>/);
	assert.match(first.html.get('/'), /More here/);
	await fs.writeFile(file, '---\ntitle: Code sample\n---\nRevised.');
	const next = await compile([file]);
	assert.match(next.html.get('/'), /Revised/);
	assert.match(next.html.get('/content/quick-reference/glossary'), /Revised/);
	const other = path.join(options.rootDir, 'docs/glossary/code-sample.md');
	await fs.writeFile(other, '# Alternate');
	const ambiguous = await compile([other]);
	assert.match(ambiguous.warnings.join(), /ambiguous glossary term/);
	assert.doesNotMatch(ambiguous.html.get('/'), /Alternate|Revised/);
	assert.deepEqual(ambiguous.html, (await compileDocs(options)).html);
});

test('API directives report visible blocks once per occurrence and leave literal examples alone', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'',
			'::: acme.client.connect',
			'    options:',
			'        members: [hidden_setting]',
			'',
			'??? abstract "API Reference"',
			'    ::: acme.client.connect',
			'        handler: python',
			'',
			'--8<-- "partials/api.markdown"',
			'',
			'::: note',
			'A notice.',
			':::',
			'',
			'::: correct',
			'Custom container.',
			':::',
			'',
			'~~~md',
			'::: example.fenced',
			'~~~',
			'',
			'    ::: example.indented',
			'',
			'Inline `::: example.inline`',
			'',
			'<!--',
			'::: example.comment',
			'-->',
			'',
			'After.'
		].join('\n'),
		'partials/api.markdown': '::: acme\n    options:\n        heading_level: 3',
		'draft.md': '---\ndraft: true\n---\n::: acme.private'
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	const expected = [
		{ source: 'index.md', kind: 'api-reference', target: 'acme.client.connect', occurrences: 2 },
		{ source: 'index.md', kind: 'api-reference', target: 'acme', occurrences: 1 }
	];
	assert.deepEqual(result.errors, []);
	assert.deepEqual(result.contentIssues, expected);
	assert.deepEqual((await compile()).contentIssues, expected);
	assert.deepEqual((await compileDocs({ ...options, preview: true })).contentIssues, expected);
	assert.equal(result.warnings.length, 1);
	const html = result.html.get('/');
	assert.equal(html.match(/API reference unavailable/g).length, 3);
	assert.doesNotMatch(html, /hidden_setting|heading_level|acme.private|::: acme/);
	assert.match(html, /data-ms-notice="note"/);
	assert.match(html, /::: example.fenced/);
	assert.match(html, /::: example.indented/);
	assert.match(html, /After\./);
	assert.doesNotMatch(JSON.stringify(result.manifest.searchIndex), /hidden_setting|heading_level/);
});

test('mkdocstrings headings set page titles, override heading_level and link to selected members', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# ::: kit',
			'    options:',
			'        heading_level: 5',
			'        members: false',
			'',
			'Before.',
			'## ::: kit.Client',
			'    options:',
			'        heading_level: 4',
			'        members: [run]',
			'',
			'After.',
			'######:::kit.Service'
		].join('\r\n'),
		'guide.md': '# Guide\n\n[Call][kit.Client.run]\n\n[Service](index.md#kit.Service)',
		'other.md': '## ::: other\n\nFollowed by prose.',
		'other.py': '"""Different module."""',
		'kit.py': [
			'"""Toolkit."""',
			'class Client:',
			'    def run(self):',
			'        """Launch."""',
			'    def close(self): pass',
			'class Service:',
			'    def call(self): pass'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	assert.equal(result.manifest.pages.find((p) => p.route === '/').title, 'kit');
	assert.equal(result.manifest.pages.find((p) => p.route === '/content/other').title, 'other');
	const html = result.html.get('/');
	assert.match(html, /<h1 id="kit">/);
	assert.match(html, /Before\.[\s\S]*<h2 id="kit.Client">/);
	assert.match(html, /<h3 id="kit.Client.run">/);
	assert.match(html, /After\.[\s\S]*<h6 id="kit.Service">/);
	assert.match(html, /<h6 id="kit.Service.call">/);
	assert.doesNotMatch(html, /:::|heading_level|members:|close/);
	assert.match(result.html.get('/content/guide'), /href="\/manual\/#kit.Client.run">Call/);
	assert.match(JSON.stringify(result.manifest.searchIndex), /Launch/);
	assert.doesNotMatch(JSON.stringify(result.manifest.searchIndex), /:::|heading_level/);
});

test('API headings in includes and notices work without consuming examples or ordinary headings', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'--8<-- "api.markdown"',
			'!!! note\n    #### ::: pkg.second',
			'~~~md\n# ::: pkg.fenced\n~~~',
			'    # ::: pkg.indented',
			'<!--\n# ::: pkg.comment\n-->',
			'## Use ::: pkg.name',
			'## ::: note',
			'## ::: pkg.name and more',
			'####### ::: pkg.deep',
			'\\# ::: pkg.escaped'
		].join('\n\n'),
		'api.markdown': '  ### ::: pkg.first',
		'pkg.py': 'def first(): pass\ndef second(): pass'
	});
	const refs = [];
	const result = await compileDocs({ ...options, onPage: (p) => refs.push(...p.apiReferences) });
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.deepEqual(
		refs.map((r) => r.target),
		['pkg.first', 'pkg.second']
	);
	assert.ok(refs[0].nested);
	const html = result.html.get('/');
	assert.match(html, /<h3 id="pkg.first">/);
	assert.match(html, /<h4 id="pkg.second">/);
	assert.match(html, /::: pkg.fenced/);
	assert.match(html, /::: pkg.indented/);
	assert.match(html, /Use ::: pkg.name/);
});

test('fidelity checks distinguish unexpanded API headings from code and ordinary containers', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'<h2 id="pkg.Service">::: pkg.Service</h2>',
			'<div>\n::: pkg.Service\n</div>',
			'<div>\n## ::: pkg.Service\n</div>',
			'\\::: pkg.Service',
			'## \\::: pkg.escaped',
			'**Example** ::: pkg.prose',
			'## ::: pkg.name **in a sentence**',
			'## ::: pkg {#package}',
			'~~~python\n## ::: pkg.example\n~~~',
			'    ## ::: pkg.indented',
			'Inline <code>::: pkg.inline</code> and <kbd>::: pkg.keys</kbd>.',
			'<samp>::: pkg.sample</samp>',
			'<script>::: pkg.removed</script>',
			'<!-- ::: pkg.comment -->',
			'::: note\nAn example.\n:::',
			'::: custom\nText\n:::'
		].join('\n\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual(result.errors, []);
	assert.equal(result.warnings.length, 1);
	assert.match(result.warnings[0], /unexpanded API directive: pkg.Service, pkg/);
	assert.deepEqual(result.contentIssues, [
		{ source: 'index.md', kind: 'api-directive', target: 'pkg.Service', occurrences: 3 },
		{ source: 'index.md', kind: 'api-directive', target: 'pkg', occurrences: 1 }
	]);
	assert.deepEqual(
		(await compileDocs({ ...options, preview: true })).contentIssues,
		result.contentIssues
	);
});

test('an unclosed source fence reports swallowed API blocks but never reads their sources', async (t) => {
	const blocks = '## ::: sdk\n\n::: sdk.run\n    handler: python';
	const options = await fixture(t, {
		'index.md': '# Manual\n\n~~~~python\nexample()\n~~~\n\n' + blocks,
		'example.md': '# Example\n\n~~~python\n' + blocks + '\n~~~~\n\n~~~md\n' + blocks,
		'sdk.py': '"""Do not expand."""\ndef run(): pass'
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual(result.errors, []);
	assert.equal(result.warnings.length, 1);
	assert.match(result.warnings[0], /unclosed code fence/);
	assert.deepEqual(
		result.contentIssues,
		['sdk', 'sdk.run'].map((target) => ({
			source: 'index.md',
			kind: 'api-fence',
			target,
			occurrences: 1
		}))
	);
	assert.deepEqual((await compile()).contentIssues, result.contentIssues);
	assert.doesNotMatch(result.html.get('/'), /Do not expand|id="sdk/);
	const file = path.join(options.rootDir, 'docs/index.md');
	await fs.writeFile(file, '# Manual\n\n~~~~python\nexample()\n~~~~\n\n## ::: sdk');
	const fixed = await compile([file]);
	assert.deepEqual([...fixed.warnings, ...fixed.contentIssues], []);
	assert.match(fixed.html.get('/'), /Do not expand/);
});

test('saved API snapshots need their own visible content beyond a heading', async (t) => {
	const raw = '## ::: sdk.run';
	const options = await fixture(t, { 'index.md': '# Guide\n\nSurrounding text.\n\n' + raw });
	const compile = (text) =>
		compileDocs({
			...options,
			config: { generatedDocs: { 'index.md': { apiReferences: { [raw]: text } } } }
		});
	for (const text of [
		'## sdk.run',
		'### ::: sdk.run\n\nUnrendered.',
		'<!-- unavailable -->',
		'<h2>::: sdk.run</h2>\n\nOther text.'
	]) {
		const result = await compile(text);
		assert.deepEqual(result.contentIssues, [
			{ source: 'index.md', kind: 'api-reference', target: 'sdk.run', occurrences: 1 }
		]);
	}
	const rendered = await compile(
		'## sdk.run\n\n~~~python\ndef run(): ...\n~~~\n\n~~~md\n## ::: sdk.example\n~~~'
	);
	assert.deepEqual([...rendered.errors, ...rendered.warnings], []);
	assert.match(rendered.html.get('/'), /::: sdk.example/);
});

test('Python API references render exported declarations, searchable methods and safe docstrings', async (t) => {
	const options = await fixture(t, {
		'index.md': '::: tools\n    options:\n        members: [Client, open_file, FIRST]',
		'guide.md': '# Guide\n\n[Connect](index.md#tools.Client.connect)',
		'../src/tools/__init__.py': [
			'"""Toolkit for scripts."""',
			'raise RuntimeError("never run")',
			'from .client import Session as Client',
			'if TYPE_CHECKING:',
			'    from .files import open_file',
			'FIRST: str = "opaque-value"',
			'def unpublished(): pass'
		].join('\n'),
		'../src/tools/client.py': [
			'class Session:',
			'    """Read **carefully**.',
			'',
			'    <script>alert("boom")</script>',
			'',
			'    [Unsafe](javascript:bad) ![Image](missing.png)',
			'    """',
			'    @classmethod',
			'    async def connect(cls, timeout: int = 0) -> bool:',
			'        """Establish a connection."""',
			'        return secret_implementation()',
			'    def _private(self): pass'
		].join('\n'),
		'../src/tools/files.py': 'def open_file(name):\n    """Read a file."""\n    pass'
	});
	options.config = { pythonPackages: { tools: '../src/tools' } };
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	const html = result.html.get('/');
	assert.match(html, /<h1 id="tools">/);
	assert.match(html, /id="tools.Client.connect"/);
	assert.match(html, /async def connect\(cls, timeout: int = 0\) -&gt; bool/);
	assert.match(html, /Read <strong>carefully<\/strong>/);
	assert.match(html, /id="tools.open_file"/);
	assert.match(html, /FIRST: str/);
	assert.doesNotMatch(
		html,
		/<script|<img|javascript:|opaque-value|secret_implementation|_private|unpublished|never run/
	);
	assert.match(result.html.get('/content/guide'), /#tools.Client.connect"/);
	assert.match(JSON.stringify(result.manifest.searchIndex), /Establish a connection/);
	assert.equal(result.assets.size, 0);
});

function generatedModule(source, bytes) {
	const prefix = source + '\n# generated π ';
	return prefix + 'x'.repeat(bytes - Buffer.byteLength(prefix));
}

test('large Python wildcard sources stay searchable and refresh across the file limit', async (t) => {
	const limit = 2 * 1024 * 1024;
	const content = generatedModule('class Chart:\n    """Generated chart."""', limit);
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[Chart][viz.Chart] [Original][viz.schema.Chart]',
		'api.md': '# ::: viz',
		'../src/viz/__init__.py': 'from .schema import *\n__all__ = ["Chart"]',
		'../src/viz/schema.py': content
	});
	options.config = { pythonPackages: { viz: '../src/viz' } };
	const compile = createDocsCompiler(options);
	const first = await compile();
	assert.deepEqual([...first.warnings, ...first.errors], []);
	assert.equal(first.html.get('/').split('href="/manual/content/api#viz.Chart"').length, 3);
	assert.match(first.html.get('/content/api'), /id="viz.Chart"/);
	assert.match(JSON.stringify(first.manifest.searchIndex), /Generated chart/);
	assert.doesNotMatch(first.html.get('/content/api'), /generated π/);
	const file = path.join(options.rootDir, 'src/viz/schema.py');
	await fs.writeFile(file, content + 'x');
	const large = await compile([file]);
	assert.doesNotMatch(large.html.get('/content/api'), /id="viz.Chart"|Generated chart/);
	assert.doesNotMatch(large.html.get('/'), /href=/);
	assert.doesNotMatch(JSON.stringify(large.manifest.searchIndex), /Generated chart/);
	assert.ok(
		large.contentIssues.some((i) => i.kind === 'api-reference' && i.target === 'viz.Chart')
	);
	assert.match(large.warnings.join(), /viz\.schema \(2 MiB per Python file\)/);
	await fs.writeFile(file, content);
	const restored = await compile([file]);
	assert.deepEqual(restored.html, first.html);
	assert.deepEqual(restored.warnings, []);
});

test('Python source bytes are charged once per article and rejected files leave room for later references', async (t) => {
	const size = 2 * 1024 * 1024;
	const source = generatedModule('class Thing: pass\nclass Other: pass', size);
	const tiny = 'class T: pass';
	const order = ['huge', 'huge', 'huge', 'huge', 'a', 'b', 'c', 'd', 'overflow'];
	const options = await fixture(t, {
		'index.md':
			'# Manual\n\n' +
			order.map((name) => '::: ' + name + '.Thing').join('\n\n') +
			'\n\n::: tiny.T\n\n::: a.Other',
		'separate.md': '# ::: overflow.Thing',
		'huge.py': source + 'x',
		'a.py': source,
		'b.py': source,
		'c.py': source,
		'd.py': source.slice(0, -tiny.length),
		'tiny.py': tiny,
		'overflow.py': 'class Thing: pass'
	});
	const result = await compileDocs(options);
	assert.deepEqual(result.errors, []);
	const home = result.html.get('/');
	for (const symbol of ['a.Thing', 'b.Thing', 'c.Thing', 'd.Thing', 'tiny.T', 'a.Other'])
		assert.ok(home.includes('id="' + symbol + '"'), symbol);
	assert.doesNotMatch(home, /id="(?:overflow|huge).Thing"/);
	assert.match(result.html.get('/content/separate'), /id="overflow.Thing"/);
	assert.deepEqual(
		result.contentIssues.filter((i) => i.kind === 'api-limit').map((i) => [i.target, i.limit]),
		[
			['huge', '2 MiB per Python file'],
			['overflow', '8 MiB of Python source per article']
		]
	);
	assert.deepEqual(
		result.contentIssues.filter((i) => i.kind === 'api-reference'),
		[
			{ source: 'index.md', kind: 'api-reference', target: 'huge.Thing', occurrences: 4 },
			{ source: 'index.md', kind: 'api-reference', target: 'overflow.Thing', occurrences: 1 }
		]
	);
});

test('large API expansions have a separate page budget from Markdown includes', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[First][kit.First] [Last][kit.Last] [Overflow][kit.Extra]',
		'api.md': [
			'# API',
			'::: kit\n    options:\n        members: [First, Second, Third, Last]',
			'::: kit.Extra',
			'{{#include sample.txt}}',
			'## More'
		].join('\n\n'),
		'kit/__init__.py': ['First', 'Second', 'Third', 'Last', 'Extra']
			.map((name) => 'from .schema import Payload as ' + name)
			.join('\n'),
		'kit/schema.py': 'class Payload:\n    """Schema ' + 'x'.repeat(1300000) + '"""',
		'sample.txt': 'Included after the API.'
	});
	const result = await compileDocs(options);
	assert.deepEqual(result.errors, []);
	const api = result.html.get('/content/api');
	assert.ok(api.includes('id="kit.First"') && api.includes('id="kit.Last"'));
	assert.ok(!api.includes('id="kit.Extra"'));
	assert.ok(api.includes('Included after the API.') && api.includes('id="more"'));
	const guide = result.html.get('/');
	assert.match(guide, /href="\/manual\/content\/api#kit.Last"/);
	assert.match(guide, /\[Overflow\]\[kit.Extra\]/);
	const { sections } = result.manifest.searchIndex.find((page) => page.route === '/content/api');
	assert.ok(sections.some((item) => item.id === 'kit.Last' && item.code.includes('Payload')));
	assert.ok(!sections.some((item) => item.id === 'kit.Extra'));
	assert.deepEqual(
		result.contentIssues.filter((i) => i.source === 'api.md'),
		[
			{
				source: 'api.md',
				kind: 'api-limit',
				target: 'kit.Extra',
				limit: '6,291,456 characters of API markup per article',
				occurrences: 1
			}
		]
	);
	assert.match(result.warnings.join(), /Python API limit exceeded: kit\.Extra/);
});

test('a directive over the declaration limit publishes no partial symbols and leaves smaller blocks usable', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[First][lib.Item0] [Small][lib.small]',
		'api.md': '# API\n\n## ::: lib\n\n::: lib.small',
		'lib.py':
			Array.from({ length: 2048 }, (_, i) => 'class Item' + i + ': pass').join('\n') +
			'\ndef small(): pass'
	});
	const result = await compileDocs(options);
	assert.match(result.warnings.join(), /lib \(2,048 declarations per directive\)/);
	assert.match(result.html.get('/'), /\[First\]\[lib.Item0\]/);
	assert.match(result.html.get('/'), /href="\/manual\/content\/api#lib.small"/);
	assert.doesNotMatch(result.html.get('/content/api'), /id="lib.Item/);
	assert.match(result.html.get('/content/api'), /id="lib.small"/);
});

test('exhausting the existing 4 MiB snippet limit leaves the API allowance intact', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n' + '{{#include sample.txt:1}}\n\n'.repeat(5) + '::: kit.read',
		'sample.txt': 'Sample\n'.padEnd(1024 * 1024, 'x'),
		'kit.py': 'def read(): pass'
	});
	const result = await compileDocs(options);
	assert.deepEqual(result.errors, ['index.md: include size limit exceeded: sample.txt:1']);
	assert.equal(result.html.get('/').match(/Sample/g).length, 4);
	assert.match(result.html.get('/'), /id="kit.read"/);
});

test('Python API references track missing and changed modules and report individual missing members', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Manual\n\n::: acme.client.Client\n    handler: python\n    options:\n        heading_level: 3\n        members: [connect, close]',
		'acme/__init__.py': ''
	});
	const compile = createDocsCompiler(options);
	const file = path.join(options.rootDir, 'docs/acme/client.py');
	assert.equal((await compile()).contentIssues[0].target, 'acme.client.Client');
	const partial =
		'class Client:\n    def connect(self):\n        """First."""\n    def unused(self): pass';
	await fs.writeFile(file, partial);
	const result = await compile([file]);
	assert.match(result.html.get('/'), /<h3 id="acme.client.Client">/);
	assert.match(result.html.get('/'), /First\./);
	assert.doesNotMatch(result.html.get('/'), /unused/);
	assert.deepEqual(result.contentIssues, [
		{
			kind: 'api-reference',
			source: 'index.md',
			target: 'acme.client.Client.close',
			occurrences: 1
		}
	]);
	await fs.writeFile(file, partial.replace('First', 'Updated') + '\n    def close(self): pass');
	const fixed = await compile([file]);
	assert.deepEqual(fixed.warnings, []);
	assert.match(fixed.html.get('/'), /Updated/);
	assert.deepEqual(fixed.html, (await compileDocs(options)).html);
	await fs.unlink(file);
	assert.equal((await compile([file])).contentIssues[0].target, 'acme.client.Client');
});

test('Python API references honor constructor filters, member suppression and literal exports', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# API\n\n::: pkg\n    options:\n        members: false\n\n::: pkg.Class\n    options:\n        filters: ["__init__"]',
		'module.md': '::: pkg',
		'pkg/__init__.py':
			'"""Public module."""\n__all__ = ["Class"]\nfrom .inner import Class\nclass Omitted: pass',
		'pkg/inner.py': 'class Class:\n    def __init__(self): pass\n    def render(self): pass'
	});
	const { html, warnings } = await compileDocs(options);
	assert.deepEqual(warnings, []);
	assert.match(html.get('/'), /Public module/);
	assert.match(html.get('/'), /pkg.Class.__init__/);
	assert.doesNotMatch(html.get('/'), /render|Omitted/);
	assert.doesNotMatch(html.get('/content/module'), /Omitted/);
	assert.match(html.get('/content/module'), /pkg.Class.render/);
});

test('show_submodules renders nested packages, their exports and callable classes once', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n[Fetch][demo.tools.http.Client.__call__] [More](api.md#demo.tools.http)',
		'api.md':
			'## ::: demo\n    options:\n        show_submodules: true\n        summary: { modules: true }',
		'demo/__init__.py': '__all__ = ["tools", "open"]\nfrom . import tools\ndef open(): pass',
		'demo/tools/__init__.py': '"""Tools. See [HTTP][demo.tools.http]."""',
		'demo/tools/http.py': 'from .._impl import Client\n__all__ = ["Client"]\ndef omitted(): pass',
		'demo/_impl.py': [
			'raise RuntimeError("never run")',
			'class Client:',
			'    def __call__(self, path: str):',
			'        """Fetch a remote document."""',
			'        return secret_implementation()',
			'    def _internal(self): pass'
		].join('\n'),
		'demo/zulu.py': 'def last(): pass',
		'demo/alpha.py': 'def first(): pass',
		'demo/_private/__init__.py': 'class Hidden: pass',
		'demo/__main__.py': 'class Hidden: pass',
		'demo/bad-name.py': 'class Hidden: pass',
		'demo/data/helper.py': 'class Hidden: pass'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	const api = result.html.get('/content/api');
	assert.equal(api.match(/id="demo\.tools"/g).length, 1);
	assert.match(api, /<h3 id="demo.tools">/);
	assert.match(api, /<h4 id="demo.tools.http">/);
	assert.match(api, /<h5 id="demo.tools.http.Client">/);
	assert.match(api, /<h6 id="demo.tools.http.Client.__call__">/);
	assert.match(api, /href="#demo.tools.http">HTTP/);
	assert.match(api, /href="#demo.tools"><code>tools/);
	assert.doesNotMatch(
		api,
		/href="#demo.open"|omitted|Hidden|_internal|never run|secret_implementation/
	);
	assert.match(api, /id="demo.alpha.first"[\s\S]*id="demo.zulu.last"/);
	assert.match(
		result.html.get('/'),
		/href="\/manual\/content\/api#demo.tools.http.Client.__call__">Fetch/
	);
	assert.match(JSON.stringify(result.manifest.searchIndex), /Fetch a remote document/);
	assert.equal(result.assets.size, 0);
});

test('submodule expansion is opt-in and respects member selection, filters and missing exports', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: kit',
		'hidden.md': '# ::: kit\n    options:\n        show_submodules: true\n        members: false',
		'selected.md':
			'# ::: kit\n    options:\n        show_submodules: true\n        members: [util]',
		'filtered.md':
			'# ::: kit\n    options:\n        show_submodules: true\n        filters: ["!^skip"]',
		'invalid.md': '# ::: kit\n    options:\n        show_submodules: "false"',
		'kit/__init__.py': '"""Kit."""\ndef run(): pass',
		'kit/util.py': 'def open(): pass',
		'kit/skip.py': 'def hidden(): pass',
		'kit/child/__init__.py': '__all__ = ["missing", "skip_me", "other"]\ndef other(): pass'
	});
	const { html, contentIssues } = await compileDocs(options);
	for (const route of ['/', '/content/hidden', '/content/invalid'])
		assert.doesNotMatch(html.get(route), /kit\.(util|skip|child)/);
	assert.doesNotMatch(html.get('/content/hidden'), /kit.run/);
	assert.match(html.get('/content/selected'), /id="kit.util.open"/);
	assert.doesNotMatch(html.get('/content/selected'), /kit\.(run|child|skip)/);
	assert.match(html.get('/content/filtered'), /id="kit.child.other"/);
	assert.doesNotMatch(html.get('/content/filtered'), /skip/);
	assert.deepEqual(contentIssues, [
		{ source: 'filtered.md', kind: 'api-reference', target: 'kit.child.missing', occurrences: 1 },
		{
			source: 'invalid.md',
			kind: 'api-option',
			target: 'kit',
			option: 'show_submodules',
			occurrences: 1
		}
	]);
});

test('submodule discovery skips symlinks and nested checkouts and reports ambiguous or cyclic exports', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: kit\n    options:\n        show_submodules: true',
		'kit/__init__.py': '"""Kit."""',
		'kit/both.py': 'class Hidden: pass',
		'kit/both/__init__.py': 'class Hidden: pass',
		'kit/nested/.git/config': '',
		'kit/nested/__init__.py': 'class Hidden: pass',
		'kit/child/__init__.py': 'from . import loop\n__all__ = ["loop"]',
		'../outside/__init__.py': 'class Hidden: pass'
	});
	const kit = path.join(options.rootDir, 'docs/kit');
	const outside = path.join(options.rootDir, 'outside');
	await fs.symlink(outside, path.join(kit, 'linked'), 'junction');
	await fs.symlink(path.join(outside, '__init__.py'), path.join(kit, 'secret.py'));
	const result = await compileDocs(options);
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		['kit.both', 'kit.child.loop']
	);
	assert.doesNotMatch(result.html.get('/'), /Hidden|kit\.(nested|linked|secret)/);
});

test('adding, editing and removing submodules refreshes the API page and its readers', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: pkg\n    options:\n        show_submodules: true',
		'guide.md': '# Guide\n\n[Run][pkg.extra.run]',
		'../src/pkg/__init__.py': '"""Public package."""',
		'../src/pkg/nested/helper.py': 'def test(): pass'
	});
	options.config = { pythonPackages: { pkg: '../src/pkg' } };
	const compile = createDocsCompiler(options);
	const dir = path.join(options.rootDir, 'src/pkg');
	const file = path.join(dir, 'extra.py');
	const init = path.join(dir, 'nested/__init__.py');
	const original = await compile();
	assert.doesNotMatch(original.html.get('/'), /pkg.nested/);
	await fs.writeFile(file, 'def run(): pass');
	await fs.writeFile(init, '"""Nested."""');
	const added = await compile([file, init]);
	assert.match(added.html.get('/content/guide'), /href="\/manual\/#pkg.extra.run"/);
	assert.match(added.html.get('/'), /id="pkg.nested.helper.test"/);
	await fs.writeFile(file, 'def run():\n    """New description."""');
	const changed = await compile([file]);
	assert.match(changed.html.get('/'), /New description/);
	assert.deepEqual(changed.html, (await compileDocs(options)).html);
	await fs.unlink(file);
	await fs.unlink(init);
	assert.deepEqual((await compile([file, init])).html, original.html);
});

test('literal exports validate selected members and resolve one local wildcard without executing Python', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: tools',
		'guide.md': '# Guide\n\n[Run][tools.run]',
		'tools/__init__.py': [
			'if TYPE_CHECKING:',
			'    from ._main import *',
			'__all__ = ["run", "missing", "omitted", "missing"]'
		].join('\n'),
		'tools/_main.py': [
			'raise RuntimeError("not imported")',
			'__all__ = ["run", "other"]',
			'def run(): pass',
			'def omitted(): pass',
			'def other(): pass'
		].join('\n')
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual(result.errors, []);
	assert.equal(result.warnings.length, 1);
	assert.deepEqual(
		result.contentIssues,
		['tools.missing', 'tools.omitted'].map((target) => ({
			source: 'index.md',
			kind: 'api-reference',
			target,
			occurrences: 1
		}))
	);
	assert.match(result.html.get('/'), /id="tools.run"/);
	assert.doesNotMatch(result.html.get('/'), /not imported|def omitted|def other/);
	assert.match(result.html.get('/content/guide'), /href="\/manual\/#tools.run">Run/);
	const file = path.join(options.rootDir, 'docs/tools/_main.py');
	await fs.writeFile(file, 'def run(): pass\ndef missing(): pass\ndef omitted(): pass');
	const fixed = await compile([file]);
	assert.deepEqual([...fixed.warnings, ...fixed.contentIssues], []);
	assert.match(fixed.html.get('/'), /id="tools.missing"/);
	assert.deepEqual(fixed.html, (await compileDocs(options)).html);
});

test('bare export tuples constrain wildcards without hiding existing direct module declarations', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: tools\n\n## ::: solo',
		'tools/__init__.py': 'from .api import *\n__all__ = "run", "omitted", "run"',
		'tools/api.py': [
			'__all__ = "run", "extra",',
			'def run(): pass',
			'def omitted(): pass',
			'def extra(): pass'
		].join('\n'),
		'solo.py': [
			'Carrier = Mapping[str, Any]',
			'__all__ = "one", "Carrier"',
			'def one(): pass',
			'class Adapter: pass'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		['tools.omitted']
	);
	const page = result.html.get('/');
	assert.equal(page.match(/id="tools\.run"/g)?.length, 1);
	assert.match(page, /id="solo.one"/);
	assert.match(page, /id="solo.Adapter"/);
	assert.doesNotMatch(page, /def omitted|tools.extra|solo.Carrier/);
});

test('assembled Python export lists control package pages and downstream wildcard bindings', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n[Read][book.read] [Origin][book._core.read] [Source][book._extra.write]',
		'api.md': '# ::: book\n    options:\n        summary: true',
		'book/__init__.py': 'from .api import *',
		'book/api.py': [
			'from . import _core as core',
			'from ._core import *',
			'from ._extra import __all__ as extra_names',
			'from ._extra import *',
			'__all__ = list(core.__all__) + [*extra_names, "open"]',
			'__all__.extend(["more"])',
			'__all__ += ["close"]',
			'__all__.append("last")',
			'def open(): pass',
			'def more(): pass',
			'def close(): pass',
			'def last(): pass',
			'def omitted(): pass'
		].join('\n'),
		'book/_core.py': '__all__ = ("read",)\ndef read(): """Read data."""\ndef internal(): pass',
		'book/_extra.py': '__all__ = ["write"]\ndef write(): pass'
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const api = result.html.get('/content/api');
	for (const symbol of ['read', 'write', 'open', 'more', 'close', 'last'])
		assert.equal(api.split('id="book.' + symbol + '"').length, 2, symbol);
	assert.doesNotMatch(api, /internal|omitted|extra_names/);
	assert.match(api, /href="#book.write"/);
	assert.equal(result.html.get('/').match(/href=/g).length, 3);
	const file = path.join(options.rootDir, 'docs/book/_core.py');
	await fs.writeFile(file, '__all__ = ["replace"]\ndef replace(): pass');
	const changed = await compile([file]);
	assert.match(changed.html.get('/content/api'), /id="book.replace"/);
	assert.doesNotMatch(changed.html.get('/content/api'), /book.read/);
	assert.equal(changed.contentIssues.filter((i) => i.kind === 'api-cross-reference').length, 2);
	assert.deepEqual(changed.html, (await compileDocs(options)).html);
});

test('assembled exports select named imports, apply filters and report missing declared names', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: lib',
		'filtered.md': '# ::: lib\n    options:\n        filters: ["^Read$"]',
		'lib/__init__.py': [
			'from .core import Read, Hidden',
			'from .other import Write',
			'__all__ = ("Write",) + ("Read", "Missing", "Read")'
		].join('\n'),
		'lib/core.py': 'class Read: pass\nclass Hidden: pass',
		'lib/other.py': 'class Write: pass'
	});
	const result = await compileDocs(options);
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		['lib.Missing']
	);
	assert.match(result.html.get('/'), /id="lib.Write"[\s\S]*id="lib.Read"/);
	assert.equal(result.html.get('/').split('id="lib.Read"').length, 2);
	assert.doesNotMatch(result.html.get('/'), /Hidden/);
	assert.match(result.html.get('/content/filtered'), /lib.Read/);
	assert.doesNotMatch(result.html.get('/content/filtered'), /lib.Write|Missing/);
});

test('local export lists can be imported, flattened or extended without running Python', async (t) => {
	const forms = {
		array: '__all__ = [name for mod in (a, b) for name in mod.__all__]',
		gen: '__all__ = tuple(key for mod in [a, b] for key in mod.__all__)',
		spread: '__all__ = (*a.__all__, *b.__all__)',
		extended: '__all__ = list()\n__all__.extend(a.__all__)\n__all__ += b.__all__',
		local: 'names = ["open"]\n__all__ = names + ["close"]',
		imported: 'from .a import __all__\n__all__ = __all__ + b.__all__'
	};
	const files = {
		'index.md':
			'# Reference\n\n' +
			Object.keys(forms)
				.map((name) => '## ::: ' + name)
				.join('\n\n')
	};
	for (const [name, expression] of Object.entries(forms)) {
		files[name + '/__init__.py'] =
			'from . import a, b\nfrom .a import open\nfrom .b import close\n' +
			expression +
			'\ndef hidden(): pass';
		files[name + '/a.py'] = '__all__ = ["open"]\ndef open(): pass';
		files[name + '/b.py'] = '__all__ = ["close"]\ndef close(): pass';
	}
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual([...result.errors, ...result.warnings], []);
	for (const name of Object.keys(forms))
		for (const key of ['open', 'close'])
			assert.ok(result.html.get('/').includes('id="' + name + '.' + key + '"'), name + '.' + key);
	assert.doesNotMatch(result.html.get('/'), /hidden/);
});

test('optional additions preserve unconditional exports without proving a complete wildcard list', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: kit',
		'consumer.md': '# ::: kit.consumer',
		'kit/__init__.py': [
			'from .base import Client',
			'__all__ = ["Client"]',
			'try:',
			'    from .plugin import Adapter',
			'except ImportError:',
			'    pass',
			'else:',
			'    __all__ += ["Adapter"]',
			'if enabled:',
			'    __all__.append("Option")',
			'    __all__.extend(["Extension"])'
		].join('\n'),
		'kit/base.py': 'class Client: pass',
		'kit/plugin.py': 'class Adapter: pass',
		'kit/consumer.py': 'from kit import *\n__all__ = ["Client"]'
	});
	const result = await compileDocs(options);
	assert.match(result.html.get('/'), /id="kit.Client"/);
	assert.doesNotMatch(result.html.get('/'), /Adapter|Option|Extension/);
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		['kit.consumer.Client']
	);
});

test('export list dependencies are read only when a directive needs the listing', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: kit.local\n\n## ::: kit\n    options:\n        members: false',
		'all.md': '# ::: kit',
		'kit/__init__.py': 'from . import big\n__all__ = list(big.__all__)\ndef local(): pass',
		'kit/big.py': generatedModule('__all__ = []', 2 * 1024 * 1024 + 1)
	});
	const result = await compileDocs(options);
	assert.match(result.html.get('/'), /id="kit.local"/);
	assert.deepEqual(
		result.contentIssues.filter((i) => i.kind === 'api-limit').map((i) => [i.source, i.target]),
		[['all.md', 'kit.big']]
	);
});

test('computed package listings only infer names from the listed local wildcard sources', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[Via][kit.load] [Origin][kit.reader.load]',
		'api.md': '# ::: kit',
		'kit/__init__.py': [
			'import sys',
			'from .reader import *',
			'from .tools import *',
			'from .spare import *',
			'modules = ("reader", "tools")',
			'__all__ = lcat(sys.modules["kit." + m].__all__ for m in modules)',
			'raise RuntimeError("never run")'
		].join('\n'),
		'kit/reader.py':
			'from . helpers import util\n__all__ = ["load", "conflict", "util"]\ndef load(): pass\ndef conflict(): pass',
		'kit/helpers.py': 'def util(): pass',
		'kit/tools.py':
			'__all__ = ["save", "conflict", "unresolved"]\ndef save(): pass\ndef conflict(): pass',
		'kit/spare.py': '__all__ = ["spare"]\ndef spare(): pass'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const api = result.html.get('/content/api');
	assert.match(api, /id="kit.load"/);
	assert.match(api, /id="kit.save"/);
	assert.match(api, /id="kit.util"/);
	assert.doesNotMatch(api, /unresolved|conflict|spare|never run/);
	assert.equal(result.html.get('/').split('href="/manual/content/api#kit.load"').length, 3);
});

test('computed exports reject arbitrary code, incomplete lists, mutations and cycles', async (t) => {
	const cases = {
		unknown: '__all__ = collect(core.__all__)',
		missing: '__all__ = list(absent.__all__)',
		external: 'import outside\n__all__ = list(outside.__all__)',
		conditional: 'if enabled:\n    __all__ = list(core.__all__)',
		filtered: '__all__ = lcat(sys.modules["filtered." + m].__all__ for m in names if enabled)',
		mismatch: '__all__ = lcat(sys.modules["different." + m].__all__ for m in names)',
		partial: '__all__ = ["read", *core.__all__, *unknown]',
		stale: '__all__ = ["read"]\n__all__.clear()',
		guarded: '__all__ = ["read"]\nif debug:\n    __all__.remove("read")',
		staleUpdate: '__all__ = ["read"]\n__all__ += missing',
		staleAlias: 'exports = ["read"]\n__all__ = exports\nexports.clear()',
		staleImported: 'from .core import __all__ as exports\nexports.clear()\n__all__ = list(exports)',
		reassigned: 'import reassigned.core as lib\nlib = None\n__all__ = list(lib.__all__)',
		multiple: '__all__ = ["read"]\n__all__ += missing, ["read"]',
		shadow: 'core = None\n__all__ = list(core.__all__)',
		selected: '__all__ = [x for m in (core,) for x in m.__all__ if keep(x)]',
		changed: '__all__ = [*core.__all__]\n__all__.clear()',
		loop: 'from . import tail\n__all__ = list(tail.__all__)'
	};
	const files = {
		'index.md': Object.keys(cases)
			.map((k) => '## ::: ' + k)
			.join('\n\n'),
		'outside.py': '__all__ = ["read"]'
	};
	for (const [k, expression] of Object.entries(cases)) {
		files[k + '/__init__.py'] =
			'"""API."""\nimport sys\nfrom .core import *\nfrom . import core\nnames = ("core",)\n' +
			expression;
		files[k + '/core.py'] = '__all__ = ["read"]\ndef read(): """Unverified."""';
		files[k + '/tail.py'] = 'import loop\n__all__ = list(loop.__all__)';
	}
	const result = await compileDocs(await fixture(t, files));
	assert.doesNotMatch(result.html.get('/'), /Unverified|def read/);
});

test('computed, mixed and mutated export lists cannot prove a wildcard binding', async (t) => {
	const inputs = {
		computed: '__all__ = build_names()',
		mixed: '__all__ = ["run", *extra]',
		extended: '__all__ = ["run"]\n__all__ += extra',
		changed: '__all__ = ["run"]\n__all__.remove("run")',
		string: '__all__ = "run"'
	};
	const files = {
		'index.md': Object.keys(inputs)
			.map((pkg) => '## ::: ' + pkg)
			.join('\n\n')
	};
	for (const [pkg, exports] of Object.entries(inputs)) {
		files[pkg + '/__init__.py'] = 'from .api import *\n__all__ = ["run"]';
		files[pkg + '/api.py'] = exports + '\ndef run(): pass';
	}
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		Object.keys(inputs).map((pkg) => pkg + '.run')
	);
	assert.doesNotMatch(result.html.get('/'), /def run/);
});

test('wildcards resolve unique public declarations from local export lists and retain source links', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[Public][sdk.Client.open] [Source][sdk.main.Client.open]',
		'api.md': '## ::: sdk\n    options:\n        summary: true',
		'sdk/__init__.py': [
			'if TYPE_CHECKING:',
			'    from .main import *',
			'    from sdk.helpers import *',
			'__all__ = ("Client", "start", "local", "manual")',
			'def local(): """Local definition."""',
			'from .custom import manual'
		].join('\n'),
		'sdk/main.py': [
			'raise RuntimeError("never executed")',
			'__all__ = "Client", "other", "local", "manual"',
			'class Client:',
			'    def open(self) -> Client: """Open a client."""',
			'def other(): pass',
			'def local(): """Shadowed."""',
			'def manual(): """Shadowed."""'
		].join('\n'),
		'sdk/helpers/__init__.py': [
			'__all__: list[str] = [ # exported helpers',
			'    "start",',
			']',
			'def start(): pass',
			'class Client: """Not exported."""'
		].join('\n'),
		'sdk/custom.py': 'def manual(): """Explicit import."""'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	const page = result.html.get('/content/api');
	assert.match(page, /id="sdk.Client.open"/);
	assert.match(page, /href="#sdk.Client">Client/);
	assert.match(page, /href="#sdk.start"><code>start/);
	assert.match(page, /Local definition/);
	assert.match(page, /Explicit import/);
	assert.doesNotMatch(page, /Shadowed|Not exported|never executed|sdk.other/);
	assert.equal(
		result.html.get('/').match(/href="\/manual\/content\/api#sdk.Client.open"/g)?.length,
		2
	);
	assert.match(JSON.stringify(result.manifest.searchIndex), /Open a client/);
});

test('named wildcard lookups work without a literal package export list', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# ::: library.forms.Form.save',
			'## ::: db.Document',
			'## ::: db\n    options:\n        members: [load]',
			'## ::: single.Model'
		].join('\n\n'),
		'library/forms/__init__.py': 'from library.forms.core import *\nfrom .widgets import *',
		'library/forms/core.py': '__all__ = ("Form",)\nclass Form:\n    def save(self): pass',
		'library/forms/widgets.py': '__all__ = []\nclass Form: pass',
		'db/__init__.py': [
			'from .models import *',
			'from db.utils import *',
			'__all__ = list(models.__all__) + list(utils.__all__)'
		].join('\n'),
		'db/models.py': '__all__ = ["Document"]\nclass Document: pass',
		'db/utils.py': '__all__ = ["load"]\ndef load(): pass',
		'single/__init__.py': 'if typing.TYPE_CHECKING:\n    from .main import *',
		'single/main.py': '__all__ = "Model",\nclass Model: pass'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	for (const name of ['library.forms.Form.save', 'db.Document', 'db.load', 'single.Model'])
		assert.ok(result.html.get('/').includes('id="' + name + '"'));
});

test('multi-level Python re-exports keep public anchors, source links and inherited members', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n[Public][net.Graph.connect] [Source][net.impl.Directed.connect] [Base][net.Graph.close]',
		'api.md': '::: net.Graph\n    options:\n        inherited_members: true\n        summary: true',
		'method.md': '::: net.Graph.Options.reset',
		'net/__init__.py': 'from net.classes import *\nfrom .tools import *\nfrom .errors import *',
		'net/classes/__init__.py': [
			'"""Graph classes."""',
			'from .public import *',
			'from .helpers import *'
		].join('\n'),
		'net/classes/public.py': 'from ..models import Graph',
		'net/classes/helpers.py': '__all__ = ["other"]\nclass Graph: """Excluded."""',
		'net/models.py': 'from .impl import Directed as Graph\n__all__ = "Graph",',
		'net/tools/__init__.py': 'from .extra import *',
		'net/tools/extra.py': '__all__ = ["run"]\ndef run(): pass',
		'net/errors.py': 'from .impl import Error',
		'net/impl.py': [
			'raise RuntimeError("never executed")',
			'from .bases import *',
			'class Directed(Base):',
			'    class Options:',
			'        def reset(self): """Reset settings."""',
			'    def connect(self) -> Directed: """Open a graph."""',
			'class Error: pass'
		].join('\n'),
		'net/bases.py': 'from .core import Connection as Base',
		'net/core.py': 'class Connection:\n    def close(self): """Close a graph."""'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	const page = result.html.get('/content/api');
	assert.match(page, /id="net.Graph.connect"/);
	assert.match(page, /href="#net.Graph">Directed/);
	assert.match(page, /href="#net.Graph.close"><code>close/);
	assert.doesNotMatch(page, /Excluded|never executed/);
	assert.match(result.html.get('/content/method'), /id="net.Graph.Options.reset"/);
	assert.equal(
		result.html.get('/').match(/href="\/manual\/content\/api#net.Graph.connect"/g)?.length,
		2
	);
	assert.match(result.html.get('/'), /href="\/manual\/content\/api#net.Graph.close"/);
	assert.match(JSON.stringify(result.manifest.searchIndex), /Close a graph/);
});

test('links through intermediate re-exports follow unique published targets and prefer direct pages', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Guide',
			'[Bridge][sdk.bridge.Client.run] [Original][sdk.core.Session.run]',
			'[Alias][sdk.models.Public.run] [Base][sdk.bridge.Client.close]',
			'[Nested][sdk.models.Public.Options.timeout] [Other][sdk.unrelated.Client.run]'
		].join('\n\n'),
		'api.md': '# ::: sdk\n    options:\n        inherited_members: true',
		'sdk/__init__.py': 'from .bridge import *\n__all__ = ["Client"]',
		'sdk/bridge.py': 'from .models import Public as Client',
		'sdk/models.py': 'from .core import Session as Public',
		'sdk/core.py': [
			'class Base:',
			'    def close(self): pass',
			'class Session(Base):',
			'    class Options:',
			'        timeout: int',
			'    def run(self): pass'
		].join('\n'),
		'sdk/unrelated.py': 'from .core import Session as Client'
	});
	const compile = createDocsCompiler(options);
	const initial = await compile();
	const guide = initial.html.get('/');
	assert.equal(guide.match(/href="\/manual\/content\/api#sdk.Client.run"/g)?.length, 3);
	assert.match(guide, /href="\/manual\/content\/api#sdk.Client.close"/);
	assert.match(guide, /href="\/manual\/content\/api#sdk.Client.Options.timeout"/);
	assert.match(guide, /\[Other\]\[sdk.unrelated.Client.run\]/);
	const direct = path.join(options.rootDir, 'docs/direct.md');
	await fs.writeFile(direct, '::: sdk.bridge.Client.run');
	const added = await compile([direct]);
	assert.match(added.html.get('/'), /href="\/manual\/content\/direct#sdk.bridge.Client.run"/);
	assert.match(added.html.get('/'), /\[Alias\]\[sdk.models.Public.run\]/);
	assert.deepEqual(added.html, (await compileDocs(options)).html);
	await fs.unlink(direct);
	assert.deepEqual((await compile([direct])).html, initial.html);
});

test('multi-level wildcard exports honor literal lists, selection and nested exclusions', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: sdk\n\n## ::: sdk.public\n    options:\n        members: [create]',
		'sdk/__init__.py': 'from .public import *\n__all__ = ["open", "omitted", "hidden"]',
		'sdk/public.py': 'from .bridge import *\n__all__ = "open", "create", "omitted"',
		'sdk/bridge.py': 'from ._impl import *\nfrom ._impl import build as create',
		'sdk/_impl.py': [
			'__all__ = ["open", "hidden"]',
			'def open(): pass',
			'def build(): pass',
			'def omitted(): pass',
			'def hidden(): pass'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		['sdk.omitted', 'sdk.hidden']
	);
	const page = result.html.get('/');
	assert.match(page, /id="sdk.open"/);
	assert.match(page, /id="sdk.public.create"/);
	assert.match(page, /def build/);
	assert.doesNotMatch(page, /def omitted|def hidden|id="sdk.create"/);
});

test('wildcards merge paths to one declaration and keep all intermediate aliases', async (t) => {
	const paths = ['lib', 'lib.first', 'lib.second', 'lib.common', 'lib.source'];
	const options = await fixture(t, {
		'index.md': '# Guide\n\n' + paths.map((name) => '[Read][' + name + '.Thing.read]').join(' '),
		'api.md': '# ::: lib',
		'lib/__init__.py': 'from .first import *\nfrom .second import *\nfrom .source import *',
		'lib/first.py': 'from .common import Thing',
		'lib/second.py': 'from .common import *',
		'lib/common.py': 'from .source import Thing\n__all__ = ["Thing"]',
		'lib/source.py': 'class Thing:\n    def read(self): """Read once."""'
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	assert.equal(result.html.get('/content/api').match(/id="lib.Thing.read"/g)?.length, 1);
	assert.equal(
		result.html.get('/').match(/href="\/manual\/content\/api#lib.Thing.read"/g)?.length,
		paths.length
	);

	const api = path.join(options.rootDir, 'docs/api.md');
	await fs.writeFile(api, '# ::: lib.Thing');
	const direct = await compile([api]);
	assert.equal(direct.html.get('/'), result.html.get('/'));
	const second = path.join(options.rootDir, 'docs/lib/second.py');
	await fs.writeFile(second, 'class Thing:\n    def read(self): """Read once."""');
	const ambiguous = await compile([second]);
	assert.ok(
		ambiguous.contentIssues.some((i) => i.kind === 'api-reference' && i.target === 'lib.Thing')
	);
	assert.doesNotMatch(ambiguous.html.get('/content/api'), /Read once/);
	assert.doesNotMatch(ambiguous.html.get('/'), /href=/);
	assert.deepEqual(ambiguous.html, (await compileDocs(options)).html);
	await fs.writeFile(second, 'from .common import *');
	assert.deepEqual((await compile([second])).html, direct.html);
});

test('multi-level wildcard lookups decline uncertain, conflicting and cyclic branches', async (t) => {
	const inputs = {
		duplicate: 'from .rival import *',
		named: 'from .rival import Thing',
		missing: 'from .absent import *',
		external: 'from external import *',
		foreign: 'from external import Thing',
		outside: 'from ..other import Thing',
		importedList: 'from .leaf import __all__',
		dynamic: '__all__ = exports()\nfrom .rival import *',
		conditional: 'if enabled:\n    from .rival import *',
		guarded: 'if enabled:\n    from .rival import Thing',
		shadow: 'from .rival import *\nThing = None',
		cycle: 'from .loop import *',
		mixed: 'from .loop import Thing',
		incomplete: '__all__ = ["Thing"]\nfrom .others import *'
	};
	const files = {
		'index.md': Object.keys(inputs)
			.map((pkg) => '## ::: ' + pkg + '.Thing')
			.join('\n\n'),
		'external.py': 'class Thing: """External."""'
	};
	for (const [pkg, body] of Object.entries(inputs)) {
		files[pkg + '/__init__.py'] = 'from .main import *\nfrom .side import *';
		files[pkg + '/main.py'] = 'from .leaf import *';
		files[pkg + '/leaf.py'] = '__all__ = ["Thing"]\nclass Thing: """Primary."""';
		files[pkg + '/side.py'] = body;
		files[pkg + '/loop.py'] = 'from .side import *';
		files[pkg + '/rival.py'] = 'class Thing: """Rival."""';
		files[pkg + '/others.py'] = '__all__ = []';
	}
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		Object.keys(inputs).map((pkg) => pkg + '.Thing')
	);
	assert.doesNotMatch(result.html.get('/'), /Primary|Rival|External/);
});

test('conditional wildcard lists exclude unrelated names without publishing platform APIs', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n[Open][lib.Session.open] [Read][lib._run.read] [Origin][lib._generated.read]',
		'api.md': '# ::: lib',
		'lib/__init__.py': 'from ._run import Session, read, wait, platform_only',
		'lib/_run.py': [
			'class Session:',
			'    def open(self): pass',
			'if sys.platform == "win32":',
			'    from ._windows import *',
			'elif enabled:',
			'    from ._linux import *',
			'else:',
			'    from ._windows import *',
			'from ._generated import *'
		].join('\n'),
		'lib/_windows.py':
			'__all__ = ["wait", "platform_only"]\ndef wait(): pass\ndef platform_only(): pass',
		'lib/_linux.py':
			'from ._names import __all__ as names\n__all__ = list(names)\ndef connect(): pass',
		'lib/_names.py': '__all__ = ["connect"]',
		'lib/_generated.py': '__all__ = ["read","wait"]\ndef read(): """Read data."""\ndef wait(): pass'
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const api = result.html.get('/content/api');
	assert.match(api, /id="lib.Session.open"/);
	assert.match(api, /id="lib.read"/);
	assert.doesNotMatch(api, /platform_only|lib.wait|connect/);
	assert.equal(result.html.get('/').split('href="/manual/content/api#lib.read"').length, 3);
	const file = path.join(options.rootDir, 'docs/lib/_names.py');
	await fs.writeFile(file, '__all__ = ["connect", "read"]');
	const changed = await compile([file]);
	assert.match(changed.html.get('/content/api'), /id="lib.Session.open"/);
	assert.doesNotMatch(changed.html.get('/content/api'), /lib.read/);
	assert.equal(changed.contentIssues.filter((i) => i.kind === 'api-cross-reference').length, 2);
	assert.deepEqual(changed.html, (await compileDocs(options)).html);
});

test('conditional wildcards without a complete local export list still veto re-exports', async (t) => {
	const sources = {
		unlisted: 'class Other: pass',
		disputed: '__all__ = ["Thing"]',
		named: '__all__ = ["Thing"]',
		partial: '__all__ = ["Other"]\nif debug: __all__.append("Thing")',
		missing: null,
		dynamic: '__all__ = exported_names()',
		loop: 'from .maybe import __all__',
		external: '__all__ = []'
	};
	const files = {
		'index.md':
			'# Guide\n\n' +
			Object.keys(sources)
				.map((k) => '## ::: ' + k + '.Thing')
				.join('\n\n'),
		'foreign.py': '__all__ = []'
	};
	for (const [k, s] of Object.entries(sources)) {
		files[k + '/__init__.py'] =
			(k === 'named' ? 'from .base import Thing' : 'from .base import *') +
			'\nif enabled: from ' +
			(k === 'external' ? 'foreign' : '.maybe') +
			' import *';
		files[k + '/base.py'] = 'class Thing: pass';
		if (s) files[k + '/maybe.py'] = s;
	}
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		Object.keys(sources).map((k) => k + '.Thing')
	);
	assert.doesNotMatch(result.html.get('/'), /class Thing/);
});

test('multi-level exports decline conditional overrides and unresolved local bases', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# ::: lib.open\n\n## ::: lib.Client\n    options:\n        inherited_members: true',
		'lib/__init__.py': 'from .bridge import *',
		'lib/bridge.py': [
			'from .impl import *',
			'if enabled:',
			'    from .rival import open',
			'class Client(Missing, Base): pass'
		].join('\n'),
		'lib/impl.py':
			'__all__ = ["open", "Base"]\ndef open(): pass\nclass Base:\n    def run(self): pass'
	});
	const result = await compileDocs(options);
	assert.deepEqual(
		result.contentIssues.map((i) => i.kind),
		['api-reference', 'api-option']
	);
	assert.doesNotMatch(result.html.get('/'), /def open|def run/);
});

test('Python cross-package re-exports preserve intermediate aliases, nested members and search', async (t) => {
	const paths = ['sdk.Client', 'bridge.Connection', '_core.models.Session'];
	const options = await fixture(t, {
		'index.md': '# Guide\n\n' + paths.map((name) => '[Read][' + name + '.Options.read]').join(' '),
		'api.md': '# ::: sdk\n    options:\n        inherited_members: true',
		'../src/sdk/__init__.py':
			'from bridge import Connection as Client\nfrom bridge import helper as _helper',
		'../src/bridge/__init__.py':
			'from _core.models import Session as Connection\ndef helper(): pass',
		'../src/_core/models.py': [
			'from bridge.base import Base',
			'class Session(Base):',
			'    class Options:',
			'        def read(self): """Read the settings."""'
		].join('\n'),
		'../src/_core/models/Session.py': '"""Wrong file."""',
		'../src/bridge/base.py': 'class Base:\n    def close(self): """Close the session."""',
		'../src/bridge/base/Base.py': '"""Wrong file."""'
	});
	options.config = {
		pythonPackages: { sdk: '../src/sdk', bridge: '../src/bridge', _core: '../src/_core' }
	};
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	const link = 'href="/manual/content/api#sdk.Client.Options.read"';
	assert.equal(result.html.get('/').split(link).length - 1, paths.length);
	const api = result.html.get('/content/api');
	assert.match(api, /id="sdk.Client.Options.read"/);
	assert.match(api, /Close the session/);
	assert.doesNotMatch(api, /helper|Wrong file/);
	assert.match(JSON.stringify(result.manifest.searchIndex), /Read the settings/);
	const file = path.join(options.rootDir, 'docs/api.md');
	await fs.writeFile(file, '# ::: sdk.Client.Options.read');
	const direct = await compile([file]);
	assert.equal(direct.html.get('/'), result.html.get('/'));
	assert.match(direct.html.get('/content/api'), /Read the settings/);
	const source = path.join(options.rootDir, 'src/_core/models.py');
	const text = await fs.readFile(source, 'utf8');
	await fs.unlink(source);
	const absent = await compile([source]);
	assert.doesNotMatch(absent.html.get('/'), /href=/);
	assert.deepEqual(absent.html, (await compileDocs(options)).html);
	await fs.writeFile(source, text.replace('Read the settings', 'Reload settings'));
	const restored = await compile([source]);
	assert.equal(restored.html.get('/'), result.html.get('/'));
	assert.match(restored.html.get('/content/api'), /Reload settings/);
});

test('Python cross-package wildcard and computed exports respect selection and competing sources', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: facade',
		'selected.md': '# ::: facade\n    options:\n        members: [read]',
		'../src/facade/__init__.py':
			'import core\nfrom core import *\nfrom other import *\n__all__ = list(core.__all__)',
		'../src/core/__init__.py': 'from .impl import *\n__all__ = ["read", "write"]',
		'../src/core/impl.py': 'def read(): pass\ndef write(): pass\ndef extra(): pass',
		'../src/other/__init__.py': '__all__ = ["extra"]\ndef extra(): pass'
	});
	options.config = {
		pythonPackages: { facade: '../src/facade', core: '../src/core', other: '../src/other' }
	};
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.match(result.html.get('/'), /id="facade.read"/);
	assert.match(result.html.get('/'), /id="facade.write"/);
	assert.doesNotMatch(result.html.get('/'), /extra/);
	assert.doesNotMatch(result.html.get('/content/selected'), /write|extra/);
	const other = path.join(options.rootDir, 'src/other/__init__.py');
	await fs.writeFile(other, '__all__ = ["write"]\ndef write(): pass');
	const conflict = await compile([other]);
	assert.deepEqual(
		conflict.contentIssues.map((i) => i.target),
		['facade.write']
	);
	assert.doesNotMatch(conflict.html.get('/'), /id="facade.write"/);
	assert.deepEqual(conflict.html, (await compileDocs(options)).html);
});

test('Python cross-package lazy and optional imports distinguish mapped implementations from external ones', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: sdk',
		'../src/sdk/__init__.py': [
			'try: from backend import connect',
			'except ImportError: connect = None',
			'try: from external import read',
			'except ImportError: from backend import load as read',
			'try: from backend import run',
			'except ImportError: from .other import run',
			'def __getattr__(name):',
			'    if name == "Client":',
			'        from backend import Session',
			'        return Session',
			'    if name == "Other":',
			'        from external import Other',
			'        return Other'
		].join('\n'),
		'../src/sdk/other.py': 'def run(): pass',
		'../src/backend/__init__.py':
			'class Session: pass\ndef connect(): pass\ndef load(): pass\ndef run(): pass',
		'external.py': 'def read(): """Unmapped source."""'
	});
	options.config = { pythonPackages: { sdk: '../src/sdk', backend: '../src/backend' } };
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings], []);
	for (const name of ['Client', 'connect', 'read'])
		assert.ok(result.html.get('/').includes('id="sdk.' + name + '"'), name);
	assert.doesNotMatch(result.html.get('/'), /def run|Unmapped source/);
});

test('Python cross-package re-exports retain classes passed through local helpers that return their input', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: sdk',
		'../src/sdk/__init__.py':
			'from core import Client, Changed, Conditional, Unknown, Decorated, Generator, Replaced',
		'../src/core/__init__.py': [
			'def update(cls: type, options=None):',
			'    if options is None: options = cls.defaults',
			'    cls.extra = options',
			'    return cls',
			'def change(cls):',
			'    cls, other = factory()',
			'    return cls',
			'def choose(cls):',
			'    if fast: return other',
			'    return cls',
			'@wrapper',
			'def decorated(cls): return cls',
			'def generate(cls):',
			'    yield cls',
			'    return cls',
			'class Client:',
			'    """Original class."""',
			'    def read(self): pass',
			'Client = update(update(Client), options=[x for x in options])',
			'class Changed: pass',
			'Changed = change(Changed)',
			'class Conditional: pass',
			'Conditional = choose(Conditional)',
			'class Unknown: pass',
			'Unknown = update(unavailable(Unknown))',
			'class Decorated: pass',
			'Decorated = decorated(Decorated)',
			'class Generator: pass',
			'Generator = generate(Generator)',
			'class Replaced: pass',
			'Replaced = update(Client)'
		].join('\n')
	});
	options.config = { pythonPackages: { sdk: '../src/sdk', core: '../src/core' } };
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.match(result.html.get('/'), /Original class/);
	assert.match(result.html.get('/'), /id="sdk.Client.read"/);
	assert.doesNotMatch(
		result.html.get('/'),
		/Changed|Conditional|Unknown|Decorated|Generator|Replaced|extra/
	);
});

test('Python cross-package aliases reject unmapped, shadowed, ambiguous and cyclic targets', async (t) => {
	const names = ['Foreign', 'Shadow', 'Ambiguous', 'Loop', 'Missing', 'WrongCase'];
	const options = await fixture(t, {
		'index.md': names.map((name) => '## ::: sdk.' + name).join('\n\n'),
		'../src/sdk/__init__.py': [
			'from outside import Foreign',
			'from core import Shadow, Loop',
			'from core.both import Ambiguous',
			'from core.absent import Missing',
			'from Core import WrongCase'
		].join('\n'),
		'../src/core/__init__.py':
			'from sdk import Loop\nclass Shadow: pass\nShadow = None\nclass absent:\n    class Missing: pass\nclass WrongCase: pass',
		'../src/core/both.py': 'class Ambiguous: pass',
		'../src/core/both/__init__.py': 'class Ambiguous: pass',
		'outside/__init__.py': 'class Foreign: pass'
	});
	options.config = { pythonPackages: { sdk: '../src/sdk', core: '../src/core' } };
	const result = await compileDocs(options);
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		names.map((name) => 'sdk.' + name)
	);
	assert.doesNotMatch(result.html.get('/'), /class /);
});

test('package listings discover local named re-exports, aliases and source links', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n[Public][kit.Client.run] [Bridge][kit.api.Reader.run] [Original][kit._core.Session.run]',
		'api.md': '# ::: kit\n    options:\n        summary: true',
		'kit/__init__.py': [
			'from .api import Reader as Client',
			'from kit._core import (start, stop as stop, secret as _private)',
			'from . import util',
			'from typing import Optional',
			'def local(): pass'
		].join('\n'),
		'kit/api.py': 'from ._core import Session as Reader',
		'kit/_core.py': [
			'class Session:\n    def run(self): """Read data."""',
			'def start(): pass',
			'def stop(): pass',
			'def secret(): pass'
		].join('\n'),
		'kit/util.py': 'def internal(): pass',
		'typing.py': 'class Optional: pass'
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const api = result.html.get('/content/api');
	for (const symbol of ['Client', 'Client.run', 'start', 'stop', 'local'])
		assert.equal(api.split('id="kit.' + symbol + '"').length, 2, symbol);
	assert.doesNotMatch(api, /Optional|secret|_private|internal|kit\.util/);
	assert.match(api, /href="#kit.Client"><code>Client/);
	assert.equal(result.html.get('/').split('href="/manual/content/api#kit.Client.run"').length, 4);
	assert.match(JSON.stringify(result.manifest.searchIndex), /Read data/);
	const origin = path.join(options.rootDir, 'docs/kit/_core.py');
	await fs.writeFile(origin, 'class Session:\n    def write(self): pass');
	const changed = await compile([origin]);
	assert.match(changed.html.get('/content/api'), /id="kit.Client.write"/);
	assert.doesNotMatch(changed.html.get('/content/api'), /kit\.(start|stop|Client.run)/);
	assert.doesNotMatch(changed.html.get('/'), /href=/);
	assert.equal(changed.contentIssues.filter((i) => i.kind === 'api-cross-reference').length, 3);
	assert.deepEqual(changed.html, (await compileDocs(options)).html);
});

test('named re-export discovery respects visibility, guard conditions and selection', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: lib\n\n## ::: lib.core\n\n## ::: lib.empty\n\n## ::: lib.dynamic',
		'filtered.md': '# ::: lib\n    options:\n        filters: ["^Read$"]',
		'hidden.md': '# ::: lib\n    options:\n        members: false',
		'chosen.md': '# ::: lib\n    options:\n        members: [Write]',
		'lib/__init__.py': [
			'"""Library."""',
			'from .core import Read, Write, Gone, Shadow, Missing, Uncertain, _Private',
			'from .loop import Cycle',
			'if enabled:\n    from .core import Guarded',
			'if TYPE_CHECKING:\n    from .core import TypeOnly',
			'if enabled:\n    Uncertain = None',
			'Shadow = factory()',
			'del Gone'
		].join('\n'),
		'lib/core.py':
			'from .impl import Read, Write, Gone, Shadow, Uncertain, _Private, Guarded, TypeOnly\ndef local(): pass',
		'lib/impl.py': [
			'Read',
			'Write',
			'Gone',
			'Shadow',
			'Uncertain',
			'_Private',
			'Guarded',
			'TypeOnly'
		]
			.map((n) => 'class ' + n + ': pass')
			.join('\n'),
		'lib/loop.py': 'from . import Cycle',
		'lib/empty/__init__.py': '"""Empty."""\nfrom ..core import Read\n__all__ = []',
		'lib/dynamic/__init__.py': '"""Dynamic."""\nfrom ..core import Read\n__all__ = unknown()'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const home = result.html.get('/');
	assert.match(home, /id="lib.Read"/);
	assert.match(home, /id="lib.Write"/);
	assert.doesNotMatch(
		home,
		/Gone|Shadow|Uncertain|Missing|Private|Guarded|Cycle|TypeOnly|lib\.(core|empty|dynamic)\.Read/
	);
	assert.match(result.html.get('/content/filtered'), /id="lib.Read"/);
	assert.doesNotMatch(result.html.get('/content/filtered'), /lib.Write/);
	assert.doesNotMatch(result.html.get('/content/hidden'), /lib.Read|lib.Write/);
	assert.match(result.html.get('/content/chosen'), /id="lib.Write"/);
	assert.doesNotMatch(result.html.get('/content/chosen'), /lib.Read/);
});

test('named package exports follow the imported declaration when it shares a module name', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n[Public][viz.point] [Via][viz.shapes.point] [Source][viz.shapes.point.point]',
		'api.md': '# ::: viz',
		'viz/__init__.py':
			'from .shapes import point\nfrom .compat import Adapter\n__all__ = ["point", "Adapter"]',
		'viz/compat.py':
			'if TYPE_CHECKING:\n    from .impl import Adapter\nelse:\n    class Adapter: pass',
		'viz/impl.py': 'class Adapter: """Typed adapter."""',
		'viz/shapes/__init__.py': 'from .point import point',
		'viz/shapes/point.py': 'class point:\n    """A single point."""\n    def draw(self): pass'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.equal(result.html.get('/').split('href="/manual/content/api#viz.point"').length, 4);
	assert.match(result.html.get('/content/api'), /id="viz.point.draw"/);
	assert.match(result.html.get('/content/api'), /Typed adapter/);
	assert.match(JSON.stringify(result.manifest.searchIndex), /A single point/);
});

test('named imports behind a wildcard require the exact module and an unshadowed declaration', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: lib.Real\n\n## ::: lib.Missing\n\n## ::: lib.Replaced',
		'lib/__init__.py': 'from .api import *\nclass missing:\n    class Hidden: pass',
		'lib/api.py': [
			'from .impl import Real',
			'from .missing import Hidden as Missing',
			'from .impl import Replaced'
		].join('\n'),
		'lib/impl/__init__.py':
			'class Real: """Actual declaration."""\nclass Replaced: pass\nReplaced = None',
		'lib/impl/Real.py': '"""Unrelated submodule."""'
	});
	const result = await compileDocs(options);
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		['lib.Missing', 'lib.Replaced']
	);
	assert.match(result.html.get('/'), /Actual declaration/);
	assert.doesNotMatch(result.html.get('/'), /Unrelated submodule|class Hidden|class Replaced/);
});

test('named and wildcard imports share one depth limit and still resolve shorter paths', async (t) => {
	const files = {
		'index.md': '# API\n\n## ::: pkg.run\n\n## ::: pkg.layer1.run\n\n## ::: pkg.layer2.run',
		'pkg/__init__.py': 'from .layer1 import run',
		'pkg/layer13.py': 'def run(): """Run action."""'
	};
	for (let i = 1; i < 13; i++)
		files['pkg/layer' + i + '.py'] = 'from .layer' + (i + 1) + ' import ' + (i % 2 ? '*' : 'run');
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		['pkg.run']
	);
	assert.match(result.html.get('/'), /id="pkg.layer1.run"/);
	assert.match(result.html.get('/'), /id="pkg.layer2.run"/);
});

test('multi-level re-exports refresh when indirect origins or competing modules change', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[Run][pkg.run]',
		'api.md': '::: pkg.run',
		'pkg/__init__.py': 'from .bridge import *\nfrom .tools import *',
		'pkg/bridge.py': 'from .leaf import execute as run',
		'pkg/leaf.py': 'def execute(): """First version."""',
		'pkg/tools/__init__.py': 'from .extra import *',
		'pkg/tools/extra.py': '__all__ = []'
	});
	const compile = createDocsCompiler(options);
	const leaf = path.join(options.rootDir, 'docs/pkg/leaf.py');
	const extra = path.join(options.rootDir, 'docs/pkg/tools/extra.py');
	const initial = await compile();
	assert.match(initial.html.get('/'), /href="\/manual\/content\/api#pkg.run"/);
	await fs.writeFile(leaf, 'def execute(): """New version."""');
	const changed = await compile([leaf]);
	assert.match(changed.html.get('/content/api'), /New version/);
	assert.deepEqual(changed.html, (await compileDocs(options)).html);
	await fs.writeFile(extra, '__all__ = ["run"]\ndef run(): pass');
	const ambiguous = await compile([extra]);
	assert.deepEqual(ambiguous.contentIssues, [
		{ source: 'index.md', kind: 'api-cross-reference', target: 'pkg.run', occurrences: 1 },
		{ source: 'api.md', kind: 'api-reference', target: 'pkg.run', occurrences: 1 }
	]);
	assert.doesNotMatch(ambiguous.html.get('/'), /href=/);
	await fs.unlink(extra);
	assert.deepEqual((await compile([extra])).contentIssues, ambiguous.contentIssues);
	await fs.writeFile(extra, '__all__ = []');
	assert.deepEqual((await compile([extra])).html, changed.html);
});

test('wildcards infer disjoint public declarations across modules without export lists', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[Read][kit.Reader.read] [Origin][kit.parser.Reader.read]',
		'api.md': '::: kit.Reader\n    options:\n        inherited_members: true',
		'selected.md':
			'::: kit\n    options:\n        members: [Event, Token, scan, FORMAT, open_stream]',
		'kit/__init__.py': [
			'from .events import *',
			'from .tokens import *',
			'from .io import *',
			'from .parser import *'
		].join('\n'),
		'kit/events.py': 'class Event: pass',
		'kit/tokens.py': [
			'"""Token declarations."""',
			'from dataclasses import dataclass',
			'@dataclass',
			'class Token:',
			'    class Reader: pass',
			'    value: str',
			'class _Private: pass',
			'def scan(): """Scan a token."""'
		].join('\n'),
		'kit/io.py': [
			'from .streams import *',
			'LIMIT = 8',
			'FORMAT: str = "opaque"',
			'async def write(): pass'
		].join('\n'),
		'kit/streams.py': 'from .impl import connect as open_stream\nclass Stream: pass',
		'kit/impl.py': 'def connect(): """Start a stream."""',
		'kit/parser.py': [
			'__all__ = ["Reader"]',
			'from .tokens import *',
			'from .base import *',
			'class Reader(Base):',
			'    def read(self) -> Reader: """Read a token."""'
		].join('\n'),
		'kit/base.py': 'class Base:\n    def close(self): """Close a stream."""'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	const api = result.html.get('/content/api');
	assert.match(api, /id="kit.Reader.read"/);
	assert.match(api, /id="kit.Reader.close"/);
	assert.equal(
		result.html.get('/').match(/href="\/manual\/content\/api#kit.Reader.read"/g)?.length,
		2
	);
	const selected = result.html.get('/content/selected');
	for (const name of ['Event', 'Token', 'scan', 'FORMAT', 'open_stream'])
		assert.ok(selected.includes('id="kit.' + name + '"'), name);
	assert.doesNotMatch(selected, /opaque|_Private|kit.write/);
	assert.match(JSON.stringify(result.manifest.searchIndex), /Start a stream/);
});

test('module directives list verified wildcard exports with summaries, filters and public links', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[Public][kit.read] [Bridge][kit.streams.read] [Source][kit.impl.load]',
		'api.md': '# ::: kit\n    options:\n        summary: true',
		'kit/__init__.py': [
			'"""Toolkit."""',
			'from .events import *',
			'from .io import *',
			'from .extra import *',
			'from .impl import load as helper',
			'def local(): """Local definition."""'
		].join('\n'),
		'kit/events.py': 'class Event: pass\nclass _Private: pass\nclass Shared: pass',
		'kit/io.py': 'from .streams import *\nfrom typing import Any\nclass Shared: pass',
		'kit/streams.py': 'from .impl import load as read\nclass Stream: pass',
		'kit/impl.py': 'def load(): """Read data."""',
		'kit/extra.py': [
			'__all__ = "write", "local", "_Secret"',
			'def write(): pass',
			'def local(): """Shadowed."""',
			'class _Secret: pass',
			'def omitted(): pass'
		].join('\n')
	});
	const compile = createDocsCompiler(options);
	const initial = await compile();
	assert.deepEqual([...initial.errors, ...initial.warnings, ...initial.contentIssues], []);
	const page = initial.html.get('/content/api');
	for (const name of ['Event', 'Stream', 'read', 'write', 'local'])
		assert.equal(page.split('id="kit.' + name + '"').length, 2, name);
	assert.match(page, /href="#kit.read"><code>read/);
	assert.match(page, /Local definition/);
	assert.doesNotMatch(page, /Shared|_Private|_Secret|omitted|Shadowed|kit.helper|kit.Any/);
	assert.equal(initial.html.get('/').match(/href="\/manual\/content\/api#kit.read"/g)?.length, 3);
	assert.match(JSON.stringify(initial.manifest.searchIndex), /Read data/);
	const source = path.join(options.rootDir, 'docs/kit/events.py');
	await fs.writeFile(source, 'class NewEvent: pass\ndef read(): pass');
	const changed = await compile([source]);
	assert.match(changed.html.get('/content/api'), /id="kit.NewEvent"/);
	assert.doesNotMatch(changed.html.get('/content/api'), /id="kit.(Event|read)"/);
	assert.doesNotMatch(changed.html.get('/'), /href=/);
	assert.deepEqual(changed.html, (await compileDocs(options)).html);
	const file = path.join(options.rootDir, 'docs/api.md');
	for (const setting of [
		'members: [Stream]',
		'filters: ["^Stream$"]',
		'members: false',
		'members: []'
	]) {
		await fs.writeFile(file, '# ::: kit\n    options:\n        ' + setting);
		const result = await compile([file]);
		assert.equal(result.warnings.length, 1);
		assert.match(
			result.warnings[0],
			/unresolved API cross-reference: kit.read, kit.streams.read, kit.impl.load/
		);
		const html = result.html.get('/content/api');
		assert.equal(html.includes('id="kit.Stream"'), setting.includes('Stream'));
		assert.doesNotMatch(html, /kit\.(NewEvent|write|local)/);
	}
});

test('automatic wildcard listings respect export boundaries and decline unresolved branches', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: pkg\n\n## ::: pkg.empty\n\n## ::: pkg.dynamic\n\n## ::: pkg.cyclic',
		'pkg/__init__.py': 'from .public import *',
		'pkg/public.py': 'from .impl import *\n__all__ = ["open"]',
		'pkg/impl.py': 'def open(): pass\ndef hidden(): pass',
		'pkg/empty.py': '"""Empty."""\nfrom .impl import *\n__all__ = []',
		'pkg/dynamic.py': '"""Dynamic."""\nfrom .impl import *\n__all__ = names()',
		'pkg/cyclic.py': '"""Cyclic."""\nfrom .impl import *\nfrom .loop import *',
		'pkg/loop.py': 'from .cyclic import *'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	assert.match(result.html.get('/'), /id="pkg.open"/);
	assert.doesNotMatch(result.html.get('/'), /hidden|pkg\.(empty|dynamic|cyclic)\.open/);
});

test('wildcard listings use imported bindings unless sibling modules were requested', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: lib\n    options:\n        members: true',
		'tree.md': '# ::: lib\n    options:\n        show_submodules: true',
		'lib/__init__.py': 'from ._api import *',
		'lib/_api.py': 'def parse(): """Parse input."""',
		'lib/parse.py': 'def other(): """Sibling module."""'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	assert.match(result.html.get('/'), /Parse input/);
	assert.doesNotMatch(result.html.get('/'), /Sibling module/);
	const tree = result.html.get('/content/tree');
	assert.equal(tree.match(/id="lib\.parse"/g)?.length, 1);
	assert.match(tree, /id="lib.parse.other"/);
	assert.doesNotMatch(tree, /Parse input/);
});

test('inferred wildcard bindings refresh when an unrelated declaration becomes a competitor', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[Read][lib.Reader.read]',
		'api.md': '# ::: lib',
		'lib/__init__.py': 'from .main import *\nfrom .other import *\n__all__ = ["Reader"]',
		'lib/main.py': 'class Reader:\n    def read(self): """Read data."""',
		'lib/other.py': 'class Other: pass'
	});
	const compile = createDocsCompiler(options);
	const file = path.join(options.rootDir, 'docs/lib/other.py');
	const initial = await compile();
	assert.deepEqual(initial.warnings, []);
	assert.match(initial.html.get('/'), /href="\/manual\/content\/api#lib.Reader.read"/);
	for (const source of ['class Reader: pass', 'Reader = 0', 'exec(source)']) {
		await fs.writeFile(file, source);
		const changed = await compile([file]);
		assert.deepEqual(
			changed.contentIssues.map((i) => i.target),
			['lib.Reader.read', 'lib.Reader']
		);
		assert.doesNotMatch(changed.html.get('/'), /href=/);
		assert.doesNotMatch(JSON.stringify(changed.manifest.searchIndex), /Read data/);
		assert.deepEqual(changed.html, (await compileDocs(options)).html);
	}
	await fs.writeFile(file, 'def other(): pass');
	const restored = await compile([file]);
	assert.deepEqual(restored.html, initial.html);
	assert.deepEqual(restored.manifest.searchIndex, initial.manifest.searchIndex);
});

test('wildcards distinguish assignment targets from names used in expressions', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[Read][lib.Reader.read]',
		'api.md': '# ::: lib',
		'selected.md': '# ::: lib.Token',
		'lib/__init__.py': 'from .main import *\nfrom .options import *',
		'lib/main.py': 'class Reader:\n    def read(self): pass\nclass Token: pass',
		'lib/options.py': [
			'logger = get_logger(__name__)',
			'logger.debug("not executed")',
			'DEFAULTS = {"Reader": [1, 2], "Token": {3, 4}}',
			'Pair = tuple[Token, Reader]',
			'keys = [key for key in DEFAULTS]',
			'first, (second, *rest) = load(DEFAULTS)',
			'left = right = object()',
			'first.Reader = Reader',
			'del right',
			'if enabled():',
			'    logger.info("enabled")',
			'    fallback = Reader()',
			'class Option: pass'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	assert.match(result.html.get('/'), /href="\/manual\/content\/api#lib.Reader.read"/);
	const api = result.html.get('/content/api');
	for (const name of ['Reader', 'Token', 'Option'])
		assert.ok(api.includes('id="lib.' + name + '"'));
	assert.doesNotMatch(api, /not executed|DEFAULTS|fallback|first|lib.Pair/);
	assert.match(result.html.get('/content/selected'), /id="lib.Token"/);
});

test('Python conditional exports select runtime classes, functions and imports over type stubs', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n[Open][pkg.Client.open] [Request][pkg.impl.request] [Parse][pkg._parser.parse]',
		'api.md': '# ::: pkg',
		'pkg/__init__.py': [
			'from .impl import Client, request',
			'if not typing.TYPE_CHECKING:',
			'    from ._parser import parse as read'
		].join('\n'),
		'pkg/impl.py': [
			'from typing import TYPE_CHECKING',
			'if TYPE_CHECKING:',
			'    Client = Annotated[Any, ...]',
			'    """Only for static typing."""',
			'else:',
			'    @dataclass(slots=True)',
			'    class Client:',
			'        """Runtime client."""',
			'        def open(self): pass',
			'if sys.version_info >= (3, 11) and TYPE_CHECKING:',
			'    def request(url: SpecialUrl): ...',
			'else:',
			'    def request(url: str): """Fetch a URL."""'
		].join('\n'),
		'pkg/_parser.py': 'def parse(): """Parse the result."""'
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	const api = result.html.get('/content/api');
	assert.match(api, /Runtime client/);
	assert.match(api, /def request\(url: str\)/);
	assert.match(api, /id="pkg.read"/);
	assert.doesNotMatch(api, /Only for static typing|SpecialUrl|Annotated/);
	assert.match(result.html.get('/'), /href="\/manual\/content\/api#pkg.Client.open"/);
	assert.match(JSON.stringify(result.manifest.searchIndex), /Fetch a URL/);
});

test('Python conditional exports honor runtime export lists and explicit selection', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: lib',
		'detail.md': '# ::: lib.read',
		'lib/__init__.py': 'from .impl import *',
		'lib/impl.py': [
			'if typing.TYPE_CHECKING:',
			'    __all__ = ["fake"]',
			'else:',
			'    __all__ = []',
			'    __all__.append("read")',
			'    def read(): """Read data."""',
			'    def extra(): pass'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.match(result.html.get('/'), /Read data/);
	assert.doesNotMatch(result.html.get('/'), /fake|extra/);
	assert.match(result.html.get('/content/detail'), /id="lib.read"/);
});

test('Python conditional exports follow private function implementations and preserve type links', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[Call][pkg.run] [Origin][pkg.worker.run]',
		'api.md': '# ::: pkg',
		'pkg/__init__.py': 'from .worker import run, Job',
		'pkg/worker.py': [
			'class Job: pass',
			'async def _run(job: Job) -> Job: """Run one job."""',
			'if TYPE_CHECKING:',
			'    def run(job: PlatformJob): ...',
			'else:',
			'    run = _run',
			'    run.__name__ = run.__qualname__ = "run"'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const api = result.html.get('/content/api');
	assert.ok(
		api.includes('async def run(job: <a href="#pkg.Job">Job</a>) -&gt; <a href="#pkg.Job">Job</a>')
	);
	assert.doesNotMatch(api, /PlatformJob|_run/);
	assert.equal(result.html.get('/').split('href="/manual/content/api#pkg.run"').length, 3);
	assert.match(JSON.stringify(result.manifest.searchIndex), /Run one job/);
});

test('Python conditional function aliases reject computed, shadowed or unavailable implementations', async (t) => {
	const cases = {
		dynamic: '    run = _run()',
		ambiguous: '    run = _run or other',
		unrelated: '    run = _other',
		replaced: '    run = _run\nrun = replacement()',
		deleted: '    run = _run\ndel run',
		hidden: '    _run = replacement()\n    run = _run'
	};
	const files = {
		'index.md':
			'# Guide\n\n' +
			Object.keys(cases)
				.map((k) => '## ::: ' + k + '.run')
				.join('\n\n')
	};
	for (const [k, s] of Object.entries(cases))
		files[k + '/__init__.py'] = 'def _run(): pass\ndef _other(): pass\nif not TYPE_CHECKING:\n' + s;
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		Object.keys(cases).map((k) => k + '.run')
	);
});

test('Python conditional discovery does not assume a platform, version or shadowed type flag', async (t) => {
	const cases = {
		platform: 'if sys.platform == "win32": pass\nelse:\n    class Thing: pass',
		other: 'if TYPE_CHECKING or debug: pass\nelse:\n    class Thing: pass',
		extra: 'if TYPE_CHECKING: pass\nelif enabled: pass\nelse:\n    class Thing: pass',
		negated: 'if not TYPE_CHECKING and debug:\n    class Thing: pass',
		typeonly: 'if TYPE_CHECKING:\n    class Thing: pass',
		assigned: 'TYPE_CHECKING = True\nif TYPE_CHECKING: pass\nelse:\n    class Thing: pass',
		rebound: 'import typing\ntyping = fake\nif not typing.TYPE_CHECKING:\n    class Thing: pass',
		foreign:
			'from config import TYPE_CHECKING\nif TYPE_CHECKING: pass\nelse:\n    class Thing: pass',
		unknown: 'if feature(): pass\nelse:\n    class Thing: pass'
	};
	const files = {
		'index.md':
			'# API\n\n' +
			Object.keys(cases)
				.map((k) => '## ::: ' + k + '.Thing')
				.join('\n\n')
	};
	for (const [k, s] of Object.entries(cases)) files[k + '/__init__.py'] = s;
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		Object.keys(cases).map((k) => k + '.Thing')
	);
	assert.doesNotMatch(result.html.get('/'), /class Thing/);
});

test('Python lazy module attributes link literal names to the returned local import', async (t) => {
	const getter = [
		'def __getattr__(key: str) -> object:',
		'    """Load on demand."""',
		'    if key == "Client":',
		'        from .impl import Session as Local',
		'        return Local',
		'    elif key == "connect":',
		'        from .tools import connect',
		'        return connect',
		'    raise AttributeError(key)'
	].join('\n');
	const files = {
		'index.md':
			'# Guide\n\n[Open][kit.Client.open] [Source][kit.impl.Session.open] [Connect][kit.connect]',
		'api.md': '# ::: kit',
		'kit/__init__.py': 'if TYPE_CHECKING:\n    from .tools import connect\n' + getter,
		'kit/impl.py': 'class Session:\n    def open(self): """Open a device."""',
		'kit/tools.py': 'def connect(): """Create a connection."""'
	};
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.equal(result.html.get('/').split('href="/manual/content/api#kit.Client.open"').length, 3);
	assert.match(result.html.get('/content/api'), /id="kit.connect"/);
	assert.doesNotMatch(result.html.get('/content/api'), /Local|__getattr__|AttributeError/);
	assert.match(JSON.stringify(result.manifest.searchIndex), /Create a connection/);
	files['index.md'] = '# ::: kit.Client';
	files['kit/__init__.py'] = '__all__ = ["connect"]\n' + getter;
	const selected = await compileDocs(await fixture(t, files));
	assert.match(selected.html.get('/'), /Open a device/);
	assert.match(selected.html.get('/content/api'), /id="kit.connect"/);
	assert.doesNotMatch(selected.html.get('/content/api'), /kit.Client/);
});

test('Python lazy attribute discovery skips computed or ambiguous getters and foreign sources', async (t) => {
	const getter =
		'def __getattr__(key):\n    if key == "Client":\n        from .impl import Session\n        return Session';
	const cases = {
		call: getter + '()',
		wrong: getter.replace('return Session', 'return Other'),
		unrelated: getter.replace('if key', 'if something'),
		dupe: getter + '\n' + getter,
		conflict:
			getter +
			'\n    if key == "Client":\n        from .other import Client\n        return Client',
		shadow: getter + '\nClient = factory()',
		deleted: getter + '\ndel __getattr__',
		foreign: getter.replace('.impl', 'outside'),
		decorator: '@dynamic\n' + getter,
		extra: getter.replace('return Session', 'update()\n        return Session'),
		cycle: getter.replace('.impl import Session', ' . import Client as Session')
	};
	const files = {
		'index.md':
			'# Guide\n\n' +
			Object.keys(cases)
				.map((k) => '## ::: ' + k + '.Client')
				.join('\n\n'),
		'outside.py': 'class Session: pass'
	};
	for (const [k, s] of Object.entries(cases)) {
		files[k + '/__init__.py'] = s;
		files[k + '/impl.py'] = 'class Session: pass';
		files[k + '/other.py'] = 'class Client: pass';
	}
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		Object.keys(cases).map((k) => k + '.Client')
	);
});

test('Python lazy import guards supply package names, source links and refreshed declarations', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n[Open][kit.Client.open] [Source][kit._client.Session.open] [Connect][kit.connect]',
		'api.md': '# ::: kit\n    options:\n        summary: true',
		'kit/__init__.py': [
			'from typing import TYPE_CHECKING',
			'from ._lazy import install_lazy_importer as _install',
			'if TYPE_CHECKING or not install_lazy_importer():',
			'    from ._client import Session as Client, _private',
			'    from ._tools import connect as connect',
			'    from . import sub as sub',
			'    from external import Ignored',
			'    fix_package_names()',
			'if (typing.TYPE_CHECKING or not _install()):',
			'    from ._tools import finish'
		].join('\n'),
		'kit/_lazy.py': 'def install_lazy_importer(): raise RuntimeError("never called")',
		'kit/_client.py':
			'class Session:\n    def open(self): """Open a device."""\nclass _private: pass',
		'kit/_tools.py': 'def connect(): pass\ndef finish(): pass',
		'kit/sub.py': 'def hidden(): pass',
		'external.py': 'class Ignored: pass'
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	const api = result.html.get('/content/api');
	for (const symbol of ['Client', 'Client.open', 'connect', 'finish'])
		assert.equal(api.split('id="kit.' + symbol + '"').length, 2, symbol);
	assert.doesNotMatch(api, /never called|_private|Ignored|hidden|_install/);
	assert.match(api, /href="#kit.Client"/);
	assert.equal(result.html.get('/').split('href="/manual/content/api#kit.Client.open"').length, 3);
	assert.match(JSON.stringify(result.manifest.searchIndex), /Open a device/);
	const file = path.join(options.rootDir, 'docs/kit/_client.py');
	await fs.writeFile(file, 'class Session:\n    def save(self): pass');
	const changed = await compile([file]);
	assert.match(changed.html.get('/content/api'), /id="kit.Client.save"/);
	assert.equal(changed.contentIssues.filter((i) => i.kind === 'api-cross-reference').length, 2);
	assert.deepEqual(changed.html, (await compileDocs(options)).html);
});

test('Python lazy imports respect selection and follow intermediate wildcard and named aliases', async (t) => {
	const guard =
		'if TYPE_CHECKING or not _install_lazy_importer():\n    from .source import Client as Driver, skip';
	const files = {
		'index.md': '# Guide\n\n[Client][pkg.source.Client] [Driver][pkg.bridge.Driver]',
		'api.md': '# ::: pkg',
		'pkg/__init__.py': 'from .bridge import *',
		'pkg/bridge.py': guard + '\n__all__ = ["Driver"]',
		'pkg/source.py': 'class Client: """Driver API."""\ndef skip(): pass'
	};
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.equal(result.html.get('/').split('href="/manual/content/api#pkg.Driver"').length, 3);
	assert.doesNotMatch(result.html.get('/content/api'), /skip/);
	files['index.md'] = '# ::: pkg.Driver';
	files['api.md'] = '# ::: pkg.bridge\n    options:\n        members: [Driver]';
	const direct = await compileDocs(await fixture(t, files));
	assert.deepEqual([...direct.errors, ...direct.warnings], []);
	assert.match(direct.html.get('/'), /Driver API/);
	assert.match(direct.html.get('/content/api'), /Driver API/);
});

test('Python lazy discovery rejects unrelated guards, competing names and unknown imports', async (t) => {
	const cases = {
		plain: 'if enabled:',
		other: 'if TYPE_CHECKING or not enabled():',
		mixed: 'if TYPE_CHECKING and not install_lazy_importer():',
		args: 'if TYPE_CHECKING or not install_lazy_importer(exec(source)):',
		positive: 'if TYPE_CHECKING or install_lazy_importer():',
		secondary: 'else:\n    from .rival import Thing',
		shadow: 'Thing = replacement()',
		unsafe: '    globals().update(values)',
		alternative: '    from .rival import Thing',
		deleted: 'del Thing',
		star: '    from .rival import *',
		unavailable: ''
	};
	const files = {
		'index.md':
			'# API\n\n' +
			Object.keys(cases)
				.map((k) => '## ::: ' + k + '.Thing')
				.join('\n\n')
	};
	for (const [k, s] of Object.entries(cases)) {
		const guard = s.startsWith('if ') ? s : 'if TYPE_CHECKING or not install_lazy_importer():';
		files[k + '/__init__.py'] = guard + '\n    from .impl import Thing\n' + (s === guard ? '' : s);
		if (k !== 'unavailable') files[k + '/impl.py'] = 'class Thing: pass';
		files[k + '/rival.py'] = 'class Thing: pass';
	}
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		Object.keys(cases).map((k) => k + '.Thing')
	);
	assert.doesNotMatch(result.html.get('/'), /class Thing/);
});

test('package listings discover local optional imports and retain public and defining paths', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n[Public][kit.Driver.run] [Origin][kit._driver.Client.run] [Batch][kit.store]',
		'api.md': '# ::: kit\n    options:\n        summary: true',
		'filtered.md': '# ::: kit\n    options:\n        filters: ["^cached$"]',
		'kit/__init__.py': [
			'from ._utils import get_placeholder_class as _placeholder',
			'try:',
			'    from ._driver import Client as Driver, Store as store, _private',
			'except ImportError as err:',
			'    Driver = store = _private = _placeholder(err)',
			'try: from ._tools import enable',
			'except ModuleNotFoundError: enable = None',
			'try: from ._tools import stop',
			'except (ImportError, ModuleNotFoundError): stop: object = ...',
			'try: from ._tools import cached',
			'except ImportError: pass',
			'try: from external import External',
			'except ImportError: External = None',
			'try: from .missing import Absent',
			'except ImportError: Absent = None'
		].join('\n'),
		'kit/_driver.py':
			'class Client:\n    def run(self): """Load a driver."""\nclass Store: pass\nclass _private: pass',
		'kit/_tools.py': 'def enable(): pass\ndef stop(): pass\ndef cached(): pass',
		'kit/_utils.py': 'def get_placeholder_class(err): raise RuntimeError("never called")',
		'external.py': 'class External: pass'
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const api = result.html.get('/content/api');
	for (const symbol of ['Driver', 'Driver.run', 'store', 'enable', 'stop', 'cached'])
		assert.equal(api.split('id="kit.' + symbol + '"').length, 2, symbol);
	assert.doesNotMatch(api, /never called|placeholder|_private|External|Absent|id="kit.err"/);
	assert.match(api, /href="#kit.Driver"/);
	assert.match(result.html.get('/content/filtered'), /id="kit.cached"/);
	assert.doesNotMatch(result.html.get('/content/filtered'), /kit\.(Driver|store|enable|stop)/);
	assert.match(JSON.stringify(result.manifest.searchIndex), /Load a driver/);
	assert.equal(result.html.get('/').split('href="/manual/content/api#kit.Driver.run"').length, 3);
	const file = path.join(options.rootDir, 'docs/kit/_driver.py');
	await fs.writeFile(file, 'class Client:\n    def close(self): pass\nclass Store: pass');
	const changed = await compile([file]);
	assert.match(changed.html.get('/content/api'), /id="kit.Driver.close"/);
	assert.doesNotMatch(changed.html.get('/content/api'), /id="kit.Driver.run"/);
	assert.equal(changed.contentIssues.filter((i) => i.kind === 'api-cross-reference').length, 2);
	assert.deepEqual(changed.html, (await compileDocs(options)).html);
});

test('exception placeholders keep real declarations visible through multiple wildcard and named imports', async (t) => {
	const files = {
		'index.md':
			'# Guide\n\n[Bridge][pkg.backends.First] [Source][pkg._impl.First] [Save][pkg.formats.save]',
		'api.md': '# ::: pkg',
		'pkg/__init__.py': 'from .backends import *\nfrom .formats import *\nfrom .utils import *',
		'pkg/backends/__init__.py': [
			'try:',
			'    from .._impl import First, Second, Third',
			'except ImportError as exc:',
			'    First = Second = Third = get_placeholder_class(exc)  # unavailable'
		].join('\n'),
		'pkg/_impl.py': 'class First: pass\nclass Second: pass\nclass Third: pass',
		'pkg/formats.py': 'from ._save import save\n__all__ = ["save"]',
		'pkg/_save.py': [
			'def save(): """Save a record."""',
			'try: import driver',
			'except ImportError as problem:',
			'    save = get_placeholder_class(problem)',
			'    Unrelated = None'
		].join('\n'),
		'pkg/utils.py': 'def read(): pass'
	};
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const api = result.html.get('/content/api');
	for (const name of ['First', 'Second', 'Third', 'save', 'read'])
		assert.ok(api.includes('id="pkg.' + name + '"'), name);
	assert.doesNotMatch(api, /Unrelated|placeholder|problem/);
	delete files['api.md'];
	files['index.md'] = '# ::: pkg.First\n\n## ::: pkg.save';
	const individual = await compileDocs(await fixture(t, files));
	assert.deepEqual([...individual.errors, ...individual.warnings], []);
	assert.match(individual.html.get('/'), /Save a record/);
});

test('optional import discovery does not bypass competing replacements, exception aliases or unsafe targets', async (t) => {
	const cases = {
		alternate: 'except ImportError: from .rival import Thing',
		choice: 'except ImportError: Thing = Another',
		factory: 'except ImportError as err: Thing = replacement(err)',
		foreign: 'except ImportError as err: Thing = placeholder(other)',
		unpacked: 'except ImportError: Thing, other = None',
		dynamic: 'except ImportError:\n    Thing = None\n    globals().update(values)',
		star: 'except ImportError: from .rival import *',
		unrelated: 'except ImportError as err: Thing = get_placeholder_class(err, other)',
		conditional: 'except ImportError:\n    if enabled: Thing = None',
		deleted: 'except ImportError: del Thing',
		alias: 'except ImportError as Thing: pass',
		later: 'except ImportError: Thing = None\nThing = replacement()',
		earlier: 'except ImportError: Thing = None',
		repeated:
			'except ImportError: Thing = None\ntry: from .rival import Thing\nexcept ImportError: Thing = None',
		other: 'except ImportError: Thing = None\nif enabled: Thing = None',
		conflict: 'except ImportError: Thing = None',
		missing: 'except ImportError: Thing = None',
		cycle: 'except ImportError: Thing = None'
	};
	const files = {
		'index.md':
			'# API\n\n' +
			Object.keys(cases)
				.map((k) => '## ::: ' + k + '.Thing')
				.join('\n\n')
	};
	for (const [k, handler] of Object.entries(cases)) {
		files[k + '/__init__.py'] =
			'from .backend import *' + (k === 'conflict' ? '\nfrom .rival import *' : '');
		files[k + '/backend.py'] =
			(k === 'earlier' ? 'Thing = None\n' : '') + 'try: from .impl import Thing\n' + handler;
		if (k !== 'missing')
			files[k + '/impl.py'] = k === 'cycle' ? 'from .backend import Thing' : 'class Thing: pass';
		files[k + '/rival.py'] = 'class Thing: pass';
	}
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		Object.keys(cases).map((k) => k + '.Thing')
	);
	assert.doesNotMatch(result.html.get('/'), /class Thing/);
});

test('Python import handlers expose unambiguous local backports of external names', async (t) => {
	const files = {
		'index.md':
			'# Guide\n\n[Context][kit.compat.Context.enter] [Read][kit._slow.read] [Load][kit.load]',
		'api.md': '# ::: kit',
		'kit/__init__.py': 'from .compat import *',
		'kit/compat.py': [
			'__all__ = ["Context", "load", "close"]',
			'try: from contextlib import nullcontext as Context',
			'except ImportError:  # Python backport',
			'    class Context(object):',
			'        """Empty context."""',
			'        def enter(self): pass',
			'try: from accelerator import load',
			'except ModuleNotFoundError: from ._slow import read as load',
			'try: from accelerator import close',
			'except ImportError:',
			'    def close(handle: Context): """Close a handle."""'
		].join('\n'),
		'kit/_slow.py': 'def read(): """Read in Python."""',
		'accelerator.py': 'def load(): """Outside the package."""'
	};
	const options = await fixture(t, files);
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const html = result.html.get('/content/api');
	for (const symbol of ['Context', 'Context.enter', 'load', 'close'])
		assert.ok(html.includes('id="kit.' + symbol + '"'), symbol);
	assert.match(html, /Empty context/);
	assert.match(html, /Close a handle/);
	assert.match(html, /Read in Python/);
	assert.doesNotMatch(html, /Outside the package/);
	assert.equal(result.html.get('/').split('href="/manual/content/api#kit.load"').length, 3);
	assert.match(JSON.stringify(result.manifest.searchIndex), /Empty context/);
	const file = path.join(options.rootDir, 'docs/kit/compat.py');
	await fs.appendFile(file, '\nif enabled: Context = replacement()');
	const changed = await compile([file]);
	assert.doesNotMatch(changed.html.get('/content/api'), /Empty context/);
	assert.deepEqual(changed.html, (await compileDocs(options)).html);
});

test('Python fallback discovery requires a matching external import and a single local implementation', async (t) => {
	const cases = {
		competing: 'try: from .local import Thing\nexcept ImportError:\n    class Thing: pass',
		unknown:
			'try: from external import Thing\nexcept ImportError:\n    if condition:\n        class Thing: pass',
		broad: 'try: from external import Thing\nexcept Exception:\n    class Thing: pass',
		mismatch: 'try: from external import Other\nexcept ImportError:\n    class Thing: pass',
		deleted:
			'try: from external import Thing\nexcept ImportError:\n    class Thing: pass\ndel Thing',
		alias: 'try: from external import Thing\nexcept ImportError as Thing:\n    class Thing: pass',
		several:
			'try: from external import Thing\nexcept ImportError:\n    class Thing: pass\n    class Thing: pass',
		both: 'try: from external import Thing\nexcept ImportError: from other import Thing',
		unsafe:
			'try: from external import Thing\nexcept ImportError:\n    class Thing:\n        globals().update(values)'
	};
	const files = {
		'index.md':
			'# API\n\n' +
			Object.keys(cases)
				.map((k) => '## ::: ' + k + '.Thing')
				.join('\n\n')
	};
	for (const [k, handler] of Object.entries(cases)) {
		files[k + '/__init__.py'] = handler;
		files[k + '/local.py'] = 'class Thing: pass';
	}
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		Object.keys(cases).map((k) => k + '.Thing')
	);
	assert.doesNotMatch(result.html.get('/'), /class Thing/);
});

test('explicit Python exports and directives reject shadowed optional bindings', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: kit',
		'direct.md': '# ::: kit.Client',
		'chosen.md': '# ::: kit\n    options:\n        members: [Client]',
		'kit/__init__.py': [
			'__all__ = ["Client", "read"]',
			'try: from .driver import Client, read',
			'except ImportError:',
			'    from .backup import Client',
			'    read = None'
		].join('\n'),
		'kit/driver.py': 'class Client: pass\ndef read(): pass',
		'kit/backup.py': 'class Client: pass'
	});
	const result = await compileDocs(options);
	assert.match(result.html.get('/'), /id="kit.read"/);
	assert.doesNotMatch(result.html.get('/'), /class Client/);
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		['kit.Client', 'kit.Client', 'kit.Client']
	);
});

test('optional import handlers reserve their targets without hiding unrelated wildcard exports', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[Read][lib.read] [Origin][lib.core.read]',
		'api.md': '# ::: lib',
		'lib/__init__.py': 'from .core import *\nfrom .backends import *',
		'lib/core.py': [
			'def read(): """Read data."""',
			'class Client: pass',
			'class Problem: pass',
			'class Alias: pass',
			'class Extra: pass',
			'class Disabled: pass',
			'class Final: pass'
		].join('\n'),
		'lib/backends.py': [
			'try:',
			'    from .missing import Driver as Client',
			'except ImportError as Problem:',
			'    Client = Alias = placeholder(Problem)',
			'try:',
			'    import external as Extra',
			'except (ImportError, ModuleNotFoundError):',
			'    pass',
			'else:',
			'    Disabled = True',
			'finally:',
			'    Final = None',
			'try: import another',
			'except ModuleNotFoundError: pass'
		].join('\n')
	});
	const compile = createDocsCompiler(options);
	const result = await compile();
	assert.deepEqual([...result.errors, ...result.warnings], []);
	assert.equal(result.html.get('/').split('href="/manual/content/api#lib.read"').length, 3);
	assert.match(result.html.get('/content/api'), /id="lib.read"/);
	assert.doesNotMatch(result.html.get('/content/api'), /Client|Problem|Alias|Extra|Disabled|Final/);
	const file = path.join(options.rootDir, 'docs/lib/backends.py');
	await fs.appendFile(file, '\ntry: import plugin\nexcept ImportError as read: pass');
	const changed = await compile([file]);
	assert.doesNotMatch(changed.html.get('/content/api'), /lib.read/);
	assert.equal(changed.contentIssues.filter((i) => i.kind === 'api-cross-reference').length, 2);
	assert.deepEqual(changed.html, (await compileDocs(options)).html);
});

test('unknown or unsafe exception handlers cannot prove a competing name absent', async (t) => {
	const vetoes = {
		broad: 'except Exception: pass',
		bare: 'except: pass',
		mixed: 'except (ImportError, Exception): pass',
		partial: 'except ImportError: pass\nexcept OtherError: pass',
		star: 'except ImportError: from .unseen import *',
		nested: 'except ImportError:\n    if condition: Thing = None',
		dynamic: 'except ImportError: globals().update(values)',
		malformed: 'except ImportError as: pass',
		alias: 'except ModuleNotFoundError as Thing: pass',
		target: 'except ImportError as err: Thing, other = helpers(err)'
	};
	const files = {
		'index.md':
			'# API\n\n' +
			Object.keys(vetoes)
				.map((k) => '## ::: ' + k + '.Thing')
				.join('\n\n')
	};
	for (const [k, v] of Object.entries(vetoes)) {
		files[k + '/__init__.py'] = 'from .core import *\nfrom .plugins import *';
		files[k + '/core.py'] = 'class Thing: pass';
		files[k + '/plugins.py'] = 'try: import plugin\n' + v;
	}
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		Object.keys(vetoes).map((k) => k + '.Thing')
	);
	assert.doesNotMatch(result.html.get('/'), /class Thing/);
});

test('wildcard lookups refuse competing, incomplete and unsafe sources', async (t) => {
	const inputs = {
		duplicate: '__all__ = ["Thing"]\nclass Thing: pass',
		undeclared: '__all__ = ["Thing"]',
		conditional: 'if enabled:\n    class Thing: pass',
		conditionalAssignment: 'if enabled:\n    Thing = None',
		nested: 'from .empty import *\nif enabled:\n    Thing = None',
		classScope: 'class Other:\n    global Thing\n    Thing = 1',
		untracked: 'globals()[name] = object()',
		dynamic: 'globals().update(values)',
		namespace: 'sys.modules[__name__].__dict__.update(values)',
		setattr: 'setattr(sys.modules[__name__], name, value)',
		importedHook: 'from .hooks import lookup as __getattr__',
		mutableView: 'vars().update(values)',
		execute: 'result = exec(source)',
		evaluate: 'evaluate = eval(source)',
		conditionalExec: 'if enabled:\n    exec(source)',
		mutation: 'registry[dynamic] = value',
		walrus: 'other = factory(Thing := 1)',
		comprehension: 'other = [(Thing := x) for x in items]',
		hook: '__getattr__ = resolve',
		getattr: 'def __getattr__(name): return load(name)',
		unpacked: 'other, Thing = items',
		nestedTarget: '(head, [*rest, Thing]) = items',
		deleted: 'del Thing',
		updated: 'Thing += 1',
		chained: 'other = Thing = None',
		assignment: 'Thing = 0',
		parameter: 'def other(value=(Thing := 1)): pass',
		broken: 'class Thing(: pass',
		oversized: 'def Thing(value="' + 'x'.repeat(16384) + '"): pass',
		computed: '__all__ = dynamic()',
		partial: '__all__ = ["Other", *rest]',
		alias: '__all__ = ["Thing"]\nfrom .a import Another as Thing',
		cycle: '__all__ = ["Thing"]\nfrom . import *',
		missing: null,
		external: null,
		ambiguous: '__all__ = []',
		symlink: null
	};
	const files = {
		'index.md': Object.keys(inputs)
			.map((pkg) => '## ::: ' + pkg + '.Thing')
			.join('\n\n'),
		'ambiguous/b/__init__.py': '__all__ = []',
		'nested/empty.py': '',
		'other/b.py': '__all__ = []'
	};
	for (const [pkg, source] of Object.entries(inputs)) {
		const second = pkg === 'external' ? 'other.b' : '.b';
		files[pkg + '/__init__.py'] =
			'from .a import *\nfrom ' + second + ' import *\n__all__ = ["Thing"]';
		files[pkg + '/a.py'] =
			'__all__ = ["Thing"]\nclass Thing: """Do not render."""\nclass Another: pass';
		if (source) files[pkg + '/b.py'] = source;
	}
	const options = await fixture(t, files);
	await fs.symlink('../other/b.py', path.join(options.rootDir, 'docs/symlink/b.py'));
	const result = await compileDocs(options);
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		Object.keys(inputs).map((pkg) => pkg + '.Thing')
	);
	assert.doesNotMatch(result.html.get('/'), /Do not render/);
});

test('wildcards cannot bypass visibility, local bindings or competing conditional imports', async (t) => {
	const inputs = {
		excluded: '__all__ = []',
		assigned: 'Thing = None',
		imported: 'import external as Thing',
		conditional: 'if enabled:\n    from .b import *',
		alternate: 'if TYPE_CHECKING:\n    from .a import *\nelse:\n    from .b import *',
		invalid: 'from ..outside import *',
		mutated: 'from .b import *'
	};
	const files = {
		'index.md': [
			...Object.keys(inputs).map((pkg) => '## ::: ' + pkg + '.Thing'),
			'## ::: single._Hidden'
		].join('\n\n'),
		'single/__init__.py': 'from .a import *',
		'single/a.py': '__all__ = ["_Hidden"]\nclass _Hidden: pass'
	};
	for (const [pkg, statement] of Object.entries(inputs)) {
		files[pkg + '/__init__.py'] = 'from .a import *\n' + statement;
		files[pkg + '/a.py'] = '__all__ = ["Thing"]\nclass Thing: pass';
		files[pkg + '/b.py'] =
			'__all__ = []\nif enabled:\n    __all__.append("Thing")\nclass Thing: pass';
	}
	const result = await compileDocs(await fixture(t, files));
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		[...Object.keys(inputs).map((pkg) => pkg + '.Thing'), 'single._Hidden']
	);
});

test('edits to any wildcard source update API pages, warnings and links', async (t) => {
	const second = '__all__ = []\nclass Client: pass';
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[Run][pkg.Client.run]',
		'api.md': '::: pkg.Client',
		'method.md': '::: pkg.Client.stop',
		'pkg/__init__.py': 'from .a import *\nfrom .b import *',
		'pkg/a.py':
			'__all__ = ["Client"]\nclass Client:\n    def run(self): pass\n    def stop(self): pass',
		'pkg/b.py': second
	});
	const compile = createDocsCompiler(options);
	const file = path.join(options.rootDir, 'docs/pkg/b.py');
	const initial = await compile();
	assert.deepEqual(initial.warnings, []);
	assert.match(initial.html.get('/'), /href="\/manual\/content\/api#pkg.Client.run"/);
	await fs.writeFile(file, second.replace('[]', '["Client"]'));
	const ambiguous = await compile([file]);
	assert.deepEqual(
		ambiguous.contentIssues.map((i) => i.target),
		['pkg.Client.run', 'pkg.Client', 'pkg.Client.stop']
	);
	assert.doesNotMatch(ambiguous.html.get('/'), /href=/);
	assert.deepEqual(ambiguous.html, (await compileDocs(options)).html);
	await fs.unlink(file);
	assert.deepEqual((await compile([file])).contentIssues, ambiguous.contentIssues);
	await fs.writeFile(file, second);
	assert.deepEqual((await compile([file])).html, initial.html);
});

test('export checks respect filters and never guess between wildcard sources or follow external stars', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# API',
			'## ::: multi',
			'## ::: outside',
			'## ::: filtered\n    options:\n        filters: ["!^skip"]',
			'## ::: hidden\n    options:\n        members: false'
		].join('\n\n'),
		'multi/__init__.py': 'from .a import *\nfrom .b import *\n__all__ = ["run"]',
		'multi/a.py': 'def run(): pass',
		'multi/b.py': 'def run(): pass',
		'outside.py': 'from multi.a import *\n__all__ = ["run"]',
		'filtered.py': '__all__ = ["skip_this", "keep"]\ndef keep(): pass',
		'hidden.py': '"""Private members."""\n__all__ = ["missing"]'
	});
	const result = await compileDocs(options);
	assert.deepEqual(
		result.contentIssues.map((i) => i.target),
		['multi.run', 'outside.run']
	);
	assert.doesNotMatch(result.html.get('/'), /def run|skip_this|hidden.missing/);
	assert.match(result.html.get('/'), /id="filtered.keep"/);
});

test('Python API references decline ambiguous files, broken signatures, cycles, symlinks and unsafe settings', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Manual',
			'::: app.private',
			'::: app.cycle',
			'::: app.ambiguous',
			'::: app.broken',
			'::: app.go\n    handler: shell',
			'::: app.go\n    options: [',
			'::: app.go\n    options:\n        filters: ["(a+)+"]'
		].join('\n\n'),
		'app/__init__.py':
			'from . import cycle\nfrom external import private\ndef go(): pass\ndef broken(:\n    pass',
		'app/ambiguous.py': '"""Private A"""',
		'app/ambiguous/__init__.py': '"""Private B"""',
		'external.py': '"""Private C"""',
		'../private.py': '"""Private D"""'
	});
	await fs.symlink(
		path.join(options.rootDir, 'private.py'),
		path.join(options.rootDir, 'docs/app/private.py')
	);
	const result = await compileDocs(options);
	assert.equal(
		result.contentIssues.reduce((sum, item) => sum + item.occurrences, 0),
		7
	);
	assert.doesNotMatch(result.html.get('/'), /Private|def go/);
	for (const entry of ['/private', 'app/private.py'])
		await assert.rejects(
			compileDocs({ ...options, config: { pythonPackages: { app: entry } } }),
			/pythonPackages/
		);
});

test('Python API references separate literal Annotated parameter docs from the signature', async (t) => {
	const options = await fixture(t, {
		'index.md': '::: cli.option',
		'cli.py': [
			'def option(',
			'    arg: Annotated[str | None, Doc("""An **option**.',
			'',
			'    ' + 'Long example. '.repeat(1300) + '"""),] = None,',
			'    default: Annotated[int, Custom(5)] = 0,',
			'):',
			'    """Select an option."""',
			'    pass'
		].join('\n')
	});
	const { html, warnings } = await compileDocs(options);
	assert.deepEqual(warnings, []);
	assert.match(html.get('/'), /arg: str \| None = None/);
	assert.match(html.get('/'), /default: Annotated\[int, Custom\(5\)\]/);
	assert.match(html.get('/'), /An <strong>option<\/strong>/);
	assert.doesNotMatch(html.get('/'), /Doc\(/);
});

test('Python API filters exclude private and prefixed members and render symbolic docstring labels', async (t) => {
	const options = await fixture(t, {
		'index.md': '::: cli.Client\n    options:\n        filters: ["!^_", "!^skip", "!_old$"]',
		'cli.py': [
			'class Client:',
			'    """See [`cli.open`][] or [close][cli.close]. Keep `[a][cli.b]` literal."""',
			'    def _private(self): pass',
			'    def skip_this(self): pass',
			'    def connect_old(self): pass',
			'    def connect(self): pass'
		].join('\n')
	});
	const { html, warnings } = await compileDocs(options);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /unresolved API cross-reference: cli.open, cli.close/);
	assert.match(
		html.get('/'),
		/See <code>cli.open<\/code> or close\. Keep <code>\[a\]\[cli.b\]<\/code> literal/
	);
	assert.match(html.get('/'), /id="cli.Client.connect"/);
	assert.doesNotMatch(html.get('/'), /_private|skip_this|connect_old/);
});

test('Python cross-references link formatted docstring and parameter labels to final API IDs', async (t) => {
	const options = await fixture(t, {
		'index.md': '::: lib.open',
		'client.md':
			'---\nslug: api\n---\n# Client {#lib.Client.run}\n\n::: lib.Client\n    options:\n        show_root_heading: false',
		'lib.py': [
			'def open(name: Annotated[str, Doc("See [the **method**][lib.Client.run].")]):',
			'    """Return a [`lib.Client`][] or [open again][lib.open].',
			'',
			'    [missing][lib.Missing] [unsafe](javascript:bad) [local](secret.txt)',
			'    [external](https://example.org) ![image](secret.png)',
			'',
			'    `[literal][lib.open]`',
			'',
			'    ```md',
			'    [sample][lib.Client]',
			'    ```',
			'    """',
			'class Client:',
			'    def run(self):',
			'        """[lib.open][] and [run][lib.Client.run]"""'
		].join('\n')
	});
	const result = await compileDocs({ ...options, preview: true });
	assert.deepEqual(result.errors, []);
	assert.equal(result.warnings.length, 1);
	assert.deepEqual(result.contentIssues, [
		{ source: 'index.md', kind: 'api-cross-reference', target: 'lib.Missing', occurrences: 1 }
	]);
	assert.equal(result.unresolved.size, 0);
	assert.equal(result.assets.size, 0);
	const home = result.html.get('/');
	assert.match(home, /<a href="\/manual\/content\/api#lib.Client"><code>lib.Client<\/code><\/a>/);
	assert.match(home, /<a href="#lib.open">open again<\/a>/);
	assert.match(
		home,
		/<a href="\/manual\/content\/api#lib.Client.run-1">the <strong>method<\/strong><\/a>/
	);
	assert.match(home, /missing unsafe local\s+external image/);
	assert.match(home, /<code>\[literal\]\[lib.open\]<\/code>/);
	assert.match(home, /\[sample\]\[lib.Client\]/);
	assert.doesNotMatch(home, /javascript:|secret|example.org|data-ms-api/);
	const client = result.html.get('/content/api');
	assert.match(client, /<span id="lib.Client"><\/span>/);
	assert.match(client, /id="lib.Client.run-1"/);
	assert.match(
		client,
		/<a href="\/manual\/#lib.open">lib.open<\/a> and <a href="#lib.Client.run-1">run<\/a>/
	);
	assert.deepEqual(result.html, (await compileDocs(options)).html);
});

test('Python cross-references stay within the edition and never guess between published targets', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n::: lib.read\n\n## Other {#lib.fake}\n\n<span id="lib.fake2" data-ms-api="0"></span>',
		'one.md': '::: lib.A',
		'two.md': '::: lib.A',
		'draft.md': '---\ndraft: true\n---\n::: lib.Draft',
		'old/index.md': '::: lib.read',
		'old/one.md': '::: lib.A',
		'old/published.md': '::: lib.Draft',
		'lib.py': [
			'def read():',
			'    """[A][lib.A] [draft][lib.Draft] [fake][lib.fake] [other][lib.fake2]"""',
			'class A:',
			'    """[self][lib.A]"""',
			'class Draft: pass'
		].join('\n')
	});
	options.config = { versions: ['current', 'old'] };
	const { html, errors, warnings } = await compileDocs(options);
	assert.deepEqual(errors, []);
	assert.equal(warnings.length, 2);
	assert.match(
		warnings[0],
		/^index.md: unresolved API cross-reference: lib.A, lib.Draft, lib.fake and 1 more/
	);
	assert.match(warnings[1], /^old\/index.md: unresolved API cross-reference: lib.fake, lib.fake2/);
	assert.match(html.get('/'), /A draft fake other/);
	assert.doesNotMatch(html.get('/'), /data-ms-api|href=/);
	assert.match(html.get('/content/one'), /href="#lib.A">self/);
	assert.match(html.get('/content/old'), /href="\/manual\/content\/old\/one#lib.A">A/);
	assert.match(
		html.get('/content/old'),
		/href="\/manual\/content\/old\/published#lib.Draft">draft/
	);
});

test('incremental compilation refreshes incoming API links after target changes', async (t) => {
	const options = await fixture(t, {
		'index.md': '::: lib.open',
		'lib.py': 'def open():\n    """[run][lib.Client.run]"""\nclass Client:\n    def run(self): pass'
	});
	const compile = createDocsCompiler(options);
	const file = path.join(options.rootDir, 'docs/target.md');
	assert.doesNotMatch((await compile()).html.get('/'), /href=/);
	for (const [contents, expected] of [
		['::: lib.Client', '/manual/content/target#lib.Client.run'],
		['---\nslug: new\n---\n::: lib.Client', '/manual/content/new#lib.Client.run'],
		['::: lib.Client\n    options:\n        members: false', null],
		['::: lib.Client.run', '/manual/content/target#lib.Client.run'],
		[null, null]
	]) {
		if (contents) await fs.writeFile(file, contents);
		else await fs.unlink(file);
		const result = await compile([file]);
		assert.deepEqual(result.html, (await compileDocs(options)).html);
		if (expected) assert.ok(result.html.get('/').includes('href="' + expected + '">run'));
		else assert.doesNotMatch(result.html.get('/'), /href=/);
		assert.equal((await compile()).stats.rendered, 0);
	}
});

test('explicit API references validate per edition and refresh without editing the guide', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Guide',
			'[Read][kit.read] [**Read**][kit.read] [`kit.read`][]',
			'[wrapped]\n[kit.read]',
			'[other][external.read] [ordinary][] [version][v1.0]',
			'[defined][kit.link] [inline][kit.read](#guide) ![image][kit.read]',
			'\\[escaped][kit.read] `[sample][kit.read]` <code>[raw][kit.read]</code>',
			'~~~md\n[sample][kit.read]\n~~~',
			'[kit.link]: https://example.com'
		].join('\n\n'),
		'old/index.md': '# Old\n\n[Read][kit.read]',
		'old/api.md': '# ::: kit',
		'draft.md': '---\ndraft: true\n---\n# ::: kit.read',
		'kit.py': '"""Toolkit."""\ndef read(): pass'
	});
	options.config = { versions: ['current', 'old'] };
	const compile = createDocsCompiler(options);
	const initial = await compile();
	assert.deepEqual(initial.contentIssues, []);
	assert.match(initial.html.get('/content/old'), /href="\/manual\/content\/old\/api#kit.read"/);
	const file = path.join(options.rootDir, 'docs/api.md');
	await fs.writeFile(file, '# ::: kit\n    options:\n        members: false');
	const missing = await compile([file]);
	const expected = [
		{ source: 'index.md', kind: 'api-cross-reference', target: 'kit.read', occurrences: 4 }
	];
	assert.deepEqual(missing.contentIssues, expected);
	assert.deepEqual(missing.errors, []);
	assert.deepEqual(missing.linkWarnings, missing.warnings);
	assert.equal(missing.warnings.length, 1);
	assert.match(missing.warnings[0], /index.md: unresolved API cross-reference: kit.read/);
	assert.equal(missing.html.get('/'), initial.html.get('/'));
	const preview = await compileDocs({ ...options, preview: true });
	assert.deepEqual(preview.contentIssues, expected);
	assert.deepEqual(preview.html, missing.html);
	await fs.writeFile(file, '# ::: kit');
	const fixed = await compile([file]);
	assert.deepEqual([...fixed.contentIssues, ...fixed.warnings], []);
	assert.equal(fixed.html.get('/').match(/href="\/manual\/content\/api#kit.read"/g)?.length, 4);
	const duplicate = path.join(options.rootDir, 'docs/second.md');
	await fs.writeFile(duplicate, '# ::: kit.read');
	const ambiguous = await compile([duplicate]);
	assert.deepEqual(ambiguous.contentIssues, expected);
	assert.deepEqual(ambiguous.html, (await compileDocs(options)).html);
	await fs.unlink(duplicate);
	assert.deepEqual((await compile([duplicate])).contentIssues, []);
	await fs.unlink(file);
	assert.deepEqual((await compile([file])).contentIssues, []);
});

test('API validation distinguishes authored docstring references from suggested type links', async (t) => {
	const options = await fixture(t, {
		'index.md': '# ::: lib.run',
		'lib.py': [
			'from .other import Model',
			'def run(a: Annotated[Model, Doc("See [details][lib.Missing].")]) -> Model:',
			'    """[Missing][lib.Missing] [external][third.party] [read][lib.read]',
			'',
			'    Args:',
			'        a (lib.Unknown): `[sample][lib.ignore]`',
			'    """'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual(result.contentIssues, [
		{ source: 'index.md', kind: 'api-cross-reference', target: 'lib.Missing', occurrences: 2 },
		{ source: 'index.md', kind: 'api-cross-reference', target: 'lib.read', occurrences: 1 }
	]);
	assert.equal(result.warnings.length, 1);
	assert.match(result.html.get('/'), /Missing external read/);
	assert.doesNotMatch(result.html.get('/'), /href=|data-ms-api/);
});

test('Markdown guide cross-references respect definitions and preserve unresolved syntax and examples', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Guide',
			'[**Client**][pkg.Client] and [`pkg.Client.run`][]. [API][pkg] [wrapped]\n[pkg.Client]',
			'[ordinary][pkg.open] [explicit](#guide) [label][pkg.Hidden] [`pkg.No`][].',
			'[label][pkg.Client](#guide) ![image][pkg.Client] `[code][pkg.Client]`',
			'<code>[raw][pkg.Client]</code>',
			'~~~md\n[sample][pkg.Client]\n~~~',
			'[pkg.open]: https://example.org'
		].join('\n\n'),
		'api.md': '::: pkg',
		'pkg.py': 'class Client:\n    def run(self): pass\ndef open(): pass'
	});
	const { html, errors, warnings, assets } = await compileDocs(options);
	assert.deepEqual(errors, []);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /unresolved API cross-reference: pkg.Hidden, pkg.No\./);
	assert.equal(assets.size, 0);
	const guide = html.get('/');
	assert.match(guide, /href="\/manual\/content\/api#pkg.Client"><strong>Client<\/strong><\/a>/);
	assert.match(
		guide,
		/href="\/manual\/content\/api#pkg.Client.run"><code>pkg.Client.run<\/code><\/a>/
	);
	assert.match(guide, /href="https:\/\/example.org"[^>]*>ordinary/);
	assert.match(guide, /\[label\]\[pkg.Hidden\] \[<code>pkg.No<\/code>\]\[\]/);
	assert.match(guide, /\[label\]<a href="#guide">pkg.Client<\/a> !\[image\]\[pkg.Client\]/);
	for (const label of ['raw', 'code', 'sample'])
		assert.ok(innerText(parseDocument(guide)).includes('[' + label + '][pkg.Client]'));
	assert.match(guide, /href="\/manual\/content\/api#pkg">API/);
	assert.match(guide, /href="\/manual\/content\/api#pkg.Client">wrapped/);
	assert.equal(guide.match(/href=/g).length, 7);
	assert.doesNotMatch(guide, /data-ms-api/);
});

test('Python signatures link only declared bases and type positions, retaining exact source text', async (t) => {
	const options = await fixture(t, {
		'index.md': '::: sdk.client',
		'model.md': '::: sdk.Model',
		'sdk/__init__.py': 'from .types import Data as Model',
		'sdk/types.py': 'class Data:\n    def save(self): pass',
		'sdk/client.py': [
			'from .types import Data as Base',
			'from . import types as model',
			'if TYPE_CHECKING:',
			'    from . import Model',
			'class Client(Base, metaclass=Base):',
			'    """See [save][sdk.types.Data.save]."""',
			'    data: model.Data',
			'    def send(self, first: Annotated[Base, Doc("A value.")], second: list[Model] | None = None) -> "Client": pass',
			'def plain(Base=Base, text="Model", arg: Literal["Model"] = "Client", other: Annotated[int, Base] = 0): pass',
			'def unknown(arg: Data, arg2: Other.Client) -> external.Model: pass'
		].join('\n')
	});
	const { html, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const home = html.get('/');
	const modelLink = '<a href="/manual/content/model#sdk.Model">';
	assert.ok(home.includes('class Client(' + modelLink + 'Base</a>, metaclass=Base)'));
	assert.ok(home.includes('data: ' + modelLink + 'model.Data</a>'));
	assert.ok(
		home.includes('first: ' + modelLink + 'Base</a>, second: list[' + modelLink + 'Model</a>]')
	);
	assert.match(home, /&quot;<a href="#sdk.client.Client">Client<\/a>&quot;/);
	assert.match(home, /href="\/manual\/content\/model#sdk.Model.save">save/);
	assert.equal(home.match(/href=/g).length, 6);
	const snippets = findAll((node) => node.name === 'pre', parseDocument(home).children).map(
		innerText
	);
	assert.ok(
		snippets.includes('def send(self, first: Base, second: list[Model] | None = None) -> "Client"')
	);
	assert.ok(
		snippets.includes(
			'def plain(Base=Base, text="Model", arg: Literal["Model"] = "Client", other: Annotated[int, Base] = 0)'
		)
	);
});

test('direct API declarations take precedence over ambiguous re-exports', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[See type][acme.impl.Thing]',
		'one.md': '::: acme.First',
		'two.md': '::: acme.Second',
		'acme/__init__.py': 'from .impl import Thing as First\nfrom .impl import Thing as Second',
		'acme/impl.py': 'class Thing: pass'
	});
	const compile = createDocsCompiler(options);
	assert.doesNotMatch((await compile()).html.get('/'), /href=/);
	const direct = path.join(options.rootDir, 'docs/actual.md');
	await fs.writeFile(direct, '::: acme.impl.Thing');
	assert.match(
		(await compile([direct])).html.get('/'),
		/href="\/manual\/content\/actual#acme.impl.Thing"/
	);
});

test('Python summaries and structured docstrings link published members, modules and scoped types', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'::: tools\n    options:\n        summary:\n            classes: true\n            functions: true',
		'models.md': '::: tools.models',
		'tools/__init__.py': [
			'"""Toolkit.',
			'',
			'Modules:',
			'    models: Models for [`Client`][].',
			'    unknown: Available separately.',
			'"""',
			'class Client:',
			'    """See [open][Client.open].',
			'',
			'    Attributes:',
			'        item (models.Item): Current item.',
			'    """',
			'    def open(self):',
			'        """Choose a client.',
			'',
			'        Args:',
			'            client (list[Client]): Existing clients.',
			'',
			'                See [details][tools.models.Item].',
			'',
			'                ```md',
			'                [example][tools.Client]',
			'                ```',
			'        """',
			'    def _hidden(self): pass',
			'DEFAULT: str = "private"'
		].join('\n'),
		'tools/models.py': 'class Item: pass'
	});
	const { html, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const home = html.get('/');
	assert.match(home, /href="\/manual\/content\/models#tools.models"><code>models<\/code>/);
	assert.match(home, /href="\/manual\/content\/models#tools.models.Item">models.Item/);
	assert.match(home, /href="\/manual\/content\/models#tools.models.Item">details/);
	assert.match(home, /list\[<a href="#tools.Client">Client<\/a>\]/);
	assert.equal(home.match(/href="#tools.Client"><code>Client/g).length, 2);
	assert.equal(home.match(/href="#tools.Client.open"/g).length, 2);
	assert.match(home, /\[example\]\[tools.Client\]/);
	assert.doesNotMatch(home, /href="#tools.DEFAULT"|_hidden|private|tools.unknown/);
});

test('documented Python special methods and attributes appear under the exported class name', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n[iterate][api.Items.__iter__] [fields][api.impl.Collection.__match_args__]',
		'api.md': '## ::: api\n    options:\n        summary: true',
		'api/__init__.py': 'from .impl import Collection as Items\n__all__ = ["Items"]',
		'api/impl.py': [
			'class Collection:',
			'    __match_args__: tuple[str, ...] = ("internal-value",)',
			'    """Fields used for pattern matching."""',
			'    def __init__(self):',
			'        self.__state__ = load("secret")',
			'        """Current state."""',
			'    def __iter__(self) -> Cursor:',
			'        """Iterate through the collection."""',
			'    @classmethod',
			'    def __new__(cls):',
			'        """Allocate a collection."""',
			'    class Cursor:',
			'        def __next__(self):',
			'            """Read the next item."""'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	const api = result.html.get('/content/api');
	const guide = result.html.get('/');
	assert.match(guide, /href="\/manual\/content\/api#api.Items.__iter__">iterate/);
	assert.match(guide, /href="\/manual\/content\/api#api.Items.__match_args__">fields/);
	assert.match(api, /-&gt; <a href="#api.Items.Cursor">Cursor/);
	const entries = result.manifest.searchIndex.find((p) => p.route === '/content/api').sections;
	for (const [member, code, text] of [
		['__iter__', 'def __iter__(self) -> Cursor', 'Iterate through the collection.'],
		['__new__', 'def __new__(cls)', 'Allocate a collection.'],
		['__match_args__', '__match_args__: tuple[str, ...]', 'Fields used for pattern matching.'],
		['__state__', '__state__', 'Current state.'],
		['Cursor.__next__', 'def __next__(self)', 'Read the next item.']
	]) {
		const id = 'api.Items.' + member;
		assert.ok(api.includes('id="' + id + '"'));
		assert.ok(api.includes('href="#' + id + '"'));
		const matches = entries.filter((entry) => entry.id === id);
		assert.equal(matches.length, 1);
		assert.equal(matches[0].code, code);
		assert.equal(matches[0].text, text);
	}
	assert.doesNotMatch(api + JSON.stringify(entries), /internal-value|secret/);
});

test('Python special member discovery respects visibility, explicit selections and filters', async (t) => {
	const options = await fixture(t, {
		'index.md': '::: tools',
		'filtered.md': '::: tools.Box\n    options:\n        filters: ["!^__r"]',
		'selected.md': '::: tools.Box\n    options:\n        members: [__len__, __tag__]',
		'none.md': '::: tools.Box\n    options:\n        members: false',
		'tools.py': [
			'__version__ = "1.0"',
			'"""Module metadata."""',
			'class Box:',
			'    __tag__: str',
			'    def __init__(self): pass',
			'    def __call__(self): pass',
			'    def __repr__(self): """Display the box."""',
			'    def __str__(self): """Describe the box."""',
			'    def __len__(self): pass',
			'    def __bool__(self): """   """',
			'    def __hash__(self): return "not a docstring"',
			'    def __eq__(self, other): f"dynamic"',
			'    def _helper(self): """Private."""',
			'    def __hidden(self): """Mangled."""',
			'    def ___extra__(self): """Extra prefix."""',
			'    def __extra___(self): """Extra suffix."""',
			'    def ____(self): """Empty name."""'
		].join('\n')
	});
	const { html, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const ids = (route) => [...html.get(route).matchAll(/id="tools\.Box\.(\w+)"/g)].map((m) => m[1]);
	assert.deepEqual(ids('/'), ['__init__', '__call__', '__repr__', '__str__']);
	assert.doesNotMatch(html.get('/'), /__version__|Module metadata/);
	assert.deepEqual(ids('/content/filtered'), ['__init__', '__call__', '__str__']);
	assert.deepEqual(ids('/content/selected'), ['__len__', '__tag__']);
	assert.deepEqual(ids('/content/none'), []);
});

test('Python type-checking blocks supply documented special members only as class fallbacks', async (t) => {
	const options = await fixture(t, {
		'index.md': '::: models.Record',
		'method.md': '::: models.Record.__init_subclass__',
		'models.py': [
			'class Record:',
			'    __hash__ = None',
			'    def __iter__(self): """Runtime iterator."""',
			'    if TYPE_CHECKING:',
			'        @classmethod',
			'        def __init_subclass__(cls, **kwargs: str):',
			'            """Configure a subclass."""',
			'        def __iter__(self): """Type-only iterator."""',
			'        def __repr__(self): """Type-only description."""',
			'        def helper(self): """Unrelated helper."""',
			'        def __len__(self): pass',
			'        def __hash__(self): """Disabled at runtime."""',
			'        if DEBUG:',
			'            def __copy__(self): """Nested branch."""',
			'    def __repr__(self): """Runtime description."""',
			'    if typing.TYPE_CHECKING:',
			'        __signature__: str',
			'        """Constructor signature."""',
			'    if TYPE_CHECKING and debug:',
			'        def __str__(self): """Conditional."""',
			'    if TYPE_CHECKING:',
			'        def __eq__(self, other): """Ambiguous."""',
			'    else:',
			'        def __eq__(self, other): pass'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	const home = result.html.get('/');
	assert.match(home, /id="models.Record.__init_subclass__"/);
	assert.match(home, /id="models.Record.__signature__"/);
	assert.match(home, /Constructor signature/);
	assert.match(home, /Runtime iterator/);
	assert.match(home, /Runtime description/);
	assert.doesNotMatch(home, /Type-only|helper|__len__|__hash__|__copy__|__str__|__eq__/);
	const method = result.html.get('/content/method');
	assert.match(method, /def __init_subclass__\(cls, \*\*kwargs: str\)/);
	assert.match(method, /Configure a subclass/);
});

test('direct Python references follow inherited members in C3 order through local imports', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# API',
			'## ::: pkg.Client.run',
			'## ::: pkg.Client.Options.timeout',
			'## ::: pkg.Client.region',
			'## ::: pkg.Client.local',
			'## ::: pkg.Outer.Nested.run',
			'## ::: pkg.client.Wrapped.run'
		].join('\n\n'),
		'guide.md': '# Use the client\n\n[Start][pkg.client.Client.run]',
		'pkg/__init__.py': 'from .client import Client, Outer',
		'pkg/base.py': [
			'__all__ = ["Root"]',
			'class Root:',
			'    def run(self): """Root implementation."""',
			'    def local(self): """Superseded implementation."""',
			'    def __init__(self):',
			'        self.region: str = "hidden"',
			'    class Options:',
			'        timeout: int'
		].join('\n'),
		'pkg/mixins.py': [
			'from .base import *',
			'class Left(Root): pass',
			'class Right(Root):',
			'    def run(self): """Right implementation."""'
		].join('\n'),
		'pkg/client.py': [
			'import pkg.mixins as mix',
			'from .mixins import Left as First',
			'class Client(First[str], mix.Right, metaclass=Meta):',
			'    def local(self): """Own implementation."""',
			'class Outer:',
			'    class Base:',
			'        def run(self): """Nested implementation."""',
			'    class Nested(Base): pass',
			'class Wrapped((Client)): pass'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const home = result.html.get('/');
	assert.match(home, /id="pkg.Client.run"/);
	assert.equal(home.match(/Right implementation/g).length, 2);
	assert.match(home, /Nested implementation/);
	assert.match(home, /Own implementation/);
	assert.match(home, /timeout: int/);
	assert.match(home, /region: str/);
	assert.doesNotMatch(home, /Root implementation|Superseded implementation|hidden/);
	assert.match(result.html.get('/content/guide'), /href="\/manual\/#pkg.Client.run"/);
});

test('local base bindings can use wildcard imports without exposing them as public re-exports', async (t) => {
	const options = await fixture(t, {
		'index.md': '::: lib\n    options:\n        inherited_members: true',
		'direct.md': '::: lib.other.Client.run',
		'hidden.md': '::: lib.Base',
		'lib/__init__.py': 'from .base import *\n__all__ = ["Client"]\nclass Client(Base): pass',
		'lib/base.py': '__all__ = ["Base"]\nclass Base:\n    def run(self): pass',
		'lib/other.py': 'from .simple import *\nclass Client(Base): pass',
		'lib/simple.py': 'class Base:\n    def run(self): pass'
	});
	const result = await compileDocs(options);
	assert.deepEqual(
		result.contentIssues.map((item) => item.target),
		['lib.Base']
	);
	assert.match(result.html.get('/'), /id="lib.Client.run"/);
	assert.doesNotMatch(result.html.get('/'), /id="lib.Base/);
	assert.match(result.html.get('/content/direct'), /id="lib.other.Client.run"/);
});

test('inherited Python lookups reject shadowed, unsafe, cyclic and inconsistent bases', async (t) => {
	const names = [
		'Hidden',
		'Instance',
		'Cycle',
		'Conflict',
		'Duplicate',
		'Dynamic',
		'Unpacked',
		'Foreign',
		'Keyword',
		'Ambiguous',
		'Linked'
	];
	const options = await fixture(t, {
		'index.md': ['# Guide', ...names.map((key) => '## ::: sdk.' + key + '.run')].join('\n\n'),
		'sdk/__init__.py': [
			'from other import Base as External',
			'from .ambiguous import Base as AmbiguousBase',
			'from .linked import Base as LinkedBase',
			'class Base:',
			'    def run(self): """Do not show."""',
			'class Hidden(Base):',
			'    run = None',
			'class Instance(Base):',
			'    def __init__(self):',
			'        self.run = None',
			'class Cycle(Back, Base): pass',
			'class Back(Cycle): pass',
			'class A(Base): pass',
			'class B(Base): pass',
			'class X(A, B): pass',
			'class Y(B, A): pass',
			'class Conflict(X, Y): pass',
			'class Duplicate(Base, Base): pass',
			'class Dynamic(factory(Base)): pass',
			'class Unpacked(*Base): pass',
			'class Foreign(External): pass',
			'class Keyword(metaclass=Base): pass',
			'class Ambiguous(AmbiguousBase): pass',
			'class Linked(LinkedBase): pass'
		].join('\n'),
		'other.py': 'class Base:\n    def run(self): """External method."""',
		'sdk/ambiguous.py': 'class Base:\n    def run(self): pass',
		'sdk/ambiguous/__init__.py': 'class Base:\n    def run(self): pass'
	});
	await fs.symlink('../other.py', path.join(options.rootDir, 'docs/sdk/linked.py'));
	const result = await compileDocs(options);
	assert.deepEqual(
		result.contentIssues.map((issue) => issue.target),
		names.map((key) => 'sdk.' + key + '.run')
	);
	assert.doesNotMatch(result.html.get('/'), /def run|Do not show|External method/);
});

test('inherited members keep subclass anchors, defining scopes, summaries and searchable prose', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n[Run][pkg.Client.run] [Source][pkg.client.Real.run] [Base][pkg.base.Base.run] [Field][pkg.Client.region]',
		'api.md':
			'## ::: pkg.Client\n    options:\n        inherited_members: true\n        summary: true',
		'base.md': '::: pkg.Parent',
		'types.md': '::: pkg.base.Result',
		'pkg/__init__.py': 'from .base import Base as Parent\nfrom .client import Real as Client',
		'pkg/base.py': [
			'class Result: pass',
			'class Base:',
			'    def __init__(self):',
			'        self.region: str = "internal-value"',
			'        """Service region."""',
			'    def run(self) -> Result:',
			'        """Start the worker and return a [result][Result]."""',
			'    def close(self): """Superseded."""',
			'    class Options:',
			'        timeout: int'
		].join('\n'),
		'pkg/client.py': [
			'from .base import Base',
			'class Result: pass',
			'class Real(Base):',
			'    """See [run][Real.run].',
			'',
			'    Attributes:',
			'        region: Deployment location.',
			'    """',
			'    def close(self): """Close this client."""'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.warnings, ...result.errors], []);
	const page = result.html.get('/content/api');
	assert.equal(page.match(/id="pkg.Client.region"/g).length, 1);
	assert.equal(page.match(/href="#pkg.Client.run"/g).length, 2);
	assert.equal(page.match(/href="\/manual\/content\/types#pkg.base.Result"/g).length, 2);
	assert.match(page, /<h3 id="pkg.Client.run">/);
	assert.match(page, /id="pkg.Client.Options.timeout"/);
	assert.match(page, /Close this client/);
	assert.doesNotMatch(page, /Superseded|internal-value|pkg.Client.region-1/);
	const home = result.html.get('/');
	assert.equal(home.match(/href="\/manual\/content\/api#pkg.Client.run"/g).length, 2);
	assert.match(home, /href="\/manual\/content\/base#pkg.Parent.run"/);
	assert.match(home, /href="\/manual\/content\/api#pkg.Client.region"/);
	assert.match(
		result.manifest.pages.find((page) => page.route === '/content/api').searchText,
		/Start the worker/
	);
});

test('inherited properties keep the getter signature and prose after setters and deleters', async (t) => {
	const options = await fixture(t, {
		'index.md': '::: api.Client\n    options:\n        inherited_members: true',
		'api.py': [
			'class Base:',
			'    @property',
			'    def token(self) -> str:',
			'        """Current session token."""',
			'    @token.setter',
			'    def token(self, value: str) -> None: pass',
			'    @token.deleter',
			'    def token(self) -> None: pass',
			'class Client(Base): pass'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings], []);
	const home = result.html.get('/');
	assert.equal(home.match(/id="api.Client.token"/g).length, 1);
	assert.match(innerText(parseDocument(home)), /def token\(self\) -> str/);
	assert.match(result.manifest.pages[0].searchText, /Current session token/);
});

test('inherited member selection is opt-in and does not mutate cached classes or base pages', async (t) => {
	const page = (args) => '::: kit.Child\n    options:\n        ' + args.join('\n        ');
	const all = 'inherited_members: true';
	const options = await fixture(t, {
		'index.md': page([all]),
		'after.md': '::: kit.Child',
		'disabled.md': page(['inherited_members: false']),
		'empty.md': page(['inherited_members: []']),
		'selected.md': page([all, 'members: [run, local, run, __len__]']),
		'list.md': page(['inherited_members: [stop, _helper, stop]', 'filters: ["!^stop"]']),
		'only.md': page(['members: false', 'inherited_members: [run]']),
		'filtered.md': page([all, 'filters: ["!^_", "!^stop"]']),
		'module.md': '::: kit\n    options:\n        members: [Child]\n        inherited_members: true',
		'kit.py': [
			'class Base:',
			'    def run(self): pass',
			'    def stop(self): pass',
			'    def __iter__(self): """Iterate."""',
			'    def __len__(self): pass',
			'    def _helper(self): pass',
			'    def __detail(self): """Documented double underscore."""',
			'    def masked(self): pass',
			'class Child(Base):',
			'    masked = None',
			'    def local(self): pass'
		].join('\n')
	});
	const { html, warnings, errors } = await compileDocs(options);
	assert.deepEqual([...warnings, ...errors], []);
	const ids = (route) => [...html.get(route).matchAll(/id="kit\.Child\.(\w+)"/g)].map((m) => m[1]);
	assert.deepEqual(ids('/'), ['local', 'run', 'stop', '__iter__', '__detail']);
	assert.deepEqual(ids('/content/module'), ids('/'));
	for (const route of ['after', 'disabled', 'empty'])
		assert.deepEqual(ids('/content/' + route), ['local']);
	assert.deepEqual(ids('/content/selected'), ['run', 'local', '__len__']);
	assert.deepEqual(ids('/content/list'), ['local', 'stop', '_helper']);
	assert.deepEqual(ids('/content/only'), ['run']);
	assert.deepEqual(ids('/content/filtered'), ['local', 'run']);
});

test('inherited member diagnostics keep local declarations and reject unsafe or incomplete selection', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# API',
			'## ::: kit.Cycle\n    options:\n        inherited_members: true',
			'## ::: kit.Dynamic\n    options:\n        inherited_members: true',
			'## ::: kit.Child\n    options:\n        inherited_members: [run, missing]',
			'## ::: kit.Bad\n    options:\n        inherited_members: ["../secret"]'
		].join('\n\n'),
		'kit.py': [
			'class Cycle(Cycle):',
			'    def local(self): pass',
			'class Dynamic(factory()): pass',
			'class Base:',
			'    def run(self): pass',
			'class Child(Base): pass',
			'class Bad(Base): pass'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual(
		result.contentIssues.map(({ target, option }) => [target, option]),
		[
			['kit.Cycle', 'inherited_members'],
			['kit.Dynamic', 'inherited_members'],
			['kit.Child.missing', undefined],
			['kit.Bad', 'inherited_members']
		]
	);
	assert.match(result.html.get('/'), /id="kit.Cycle.local"/);
	assert.match(result.html.get('/'), /id="kit.Child.run"/);
	assert.doesNotMatch(result.html.get('/'), /kit.Bad.run|secret/);
});

test('inherited nested classes stop at the public path limit and keep the rest of the page', async (t) => {
	const chain = Array.from(
		{ length: 28 },
		(_, i) => 'class C' + (i + 1) + ':\n    class Inner(C' + i + '): pass'
	);
	const options = await fixture(t, {
		'index.md': '::: kit.C28\n    options:\n        inherited_members: true\n\n## Further reading',
		'kit.py': ['class C0: pass', ...chain].join('\n')
	});
	const result = await compileDocs(options);
	assert.equal(result.contentIssues[0].option, 'inherited_members');
	const home = result.html.get('/');
	assert.ok(home.includes('id="kit.C28' + '.Inner'.repeat(22) + '"'));
	assert.ok(!home.includes('id="kit.C28' + '.Inner'.repeat(23)));
	assert.match(home, /Further reading/);
});

test('base source edits update inherited members, missing imports and incoming guide links', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[Run][api.Child.run] [Origin][api.base.Base.run]',
		'child.md': '::: api.Child\n    options:\n        inherited_members: true',
		'api/__init__.py': 'from .base import Base\nclass Child(Base): pass'
	});
	const file = path.join(options.rootDir, 'docs/api/base.py');
	const compile = createDocsCompiler(options);
	const before = await compile();
	assert.deepEqual(
		before.contentIssues.map((i) => i.target),
		['api.Child.run', 'api.base.Base.run', 'api.Child']
	);
	assert.equal(before.contentIssues[2].option, 'inherited_members');
	await fs.writeFile(file, 'class Base:\n    def run(self): """Inherited operation."""');
	const added = await compile([file]);
	assert.deepEqual(added.contentIssues, []);
	assert.match(added.html.get('/'), /href="\/manual\/content\/child#api.Child.run"/);
	assert.match(added.html.get('/'), /href="\/manual\/content\/child#api.Child.run">Origin/);
	assert.match(added.html.get('/content/child'), /Inherited operation/);
	await fs.writeFile(file, 'class Base:\n    def stop(self): pass');
	const updated = await compile([file]);
	assert.doesNotMatch(updated.html.get('/'), /href=/);
	assert.match(updated.html.get('/content/child'), /id="api.Child.stop"/);
	assert.deepEqual(updated.html, (await compileDocs(options)).html);
	await fs.unlink(file);
	const removed = await compile([file]);
	assert.deepEqual(removed.html, before.html);
	assert.deepEqual(removed.contentIssues, before.contentIssues);
});

test('nested Python classes expand their own members under the public name', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n[fields][api.Form.Meta.fields] [method][api.schema.Schema.Meta.as_dict]',
		'api.md': '## ::: api\n    options:\n        summary: { classes: true, attributes: true }',
		'api/__init__.py': 'from .schema import Schema as Form\n__all__ = ["Form"]',
		'api/schema.py': [
			'class Schema:',
			'    @dataclass',
			'    class Meta:',
			'        """Options for [this schema][Schema]."""',
			'        fields: list[str] = load("private-default")',
			'        """Fields to include."""',
			'        def __init__(self):',
			'            self.enabled: bool = True',
			'        @property',
			'        def size(self) -> int: pass',
			'        def as_dict(self) -> dict[str, str]:',
			'            """Export these options."""',
			'            class Local:',
			'                hidden: str',
			'        class _Private:',
			'            secret: str',
			'        if DEBUG:',
			'            class Debug: pass',
			'    def create(self, options: Schema.Meta): pass'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	const api = result.html.get('/content/api');
	assert.match(api, /<h4 id="api.Form.Meta"><code>Meta<\/code>/);
	assert.match(api, /<h5 id="api.Form.Meta.fields">/);
	assert.match(api, /id="api.Form.Meta.enabled"/);
	assert.match(api, /def size\(self\) -&gt; int/);
	assert.match(api, /href="#api.Form">this schema/);
	assert.match(api, /href="#api.Form.Meta"><code>Meta<\/code>/);
	assert.match(api, /href="#api.Form.Meta.fields"><code>fields<\/code>/);
	assert.match(api, /options: <a href="#api.Form.Meta">Schema.Meta<\/a>/);
	assert.doesNotMatch(api, /href="#api.Form.Meta.as_dict"|api.Form.fields|id="api.schema/);
	assert.match(result.html.get('/'), /href="\/manual\/content\/api#api.Form.Meta.fields"/);
	assert.match(result.html.get('/'), /href="\/manual\/content\/api#api.Form.Meta.as_dict"/);
	const entries = result.manifest.searchIndex.find(
		(page) => page.route === '/content/api'
	).sections;
	const fields = entries.filter((entry) => entry.id === 'api.Form.Meta.fields');
	assert.equal(fields.length, 1);
	assert.equal(fields[0].code, 'fields: list[str]');
	assert.equal(fields[0].text, 'Fields to include.');
	assert.doesNotMatch(api + JSON.stringify(entries), /private-default|_Private|secret|Local|Debug/);
});

test('nested Python directives resolve deep re-exports and select members at the requested level', async (t) => {
	const options = await fixture(t, {
		'index.md': '::: kit.Client.Options\n    options:\n        members: [Flags, label]',
		'method.md': '::: kit.Client.Options.Flags.check',
		'field.md': '::: kit.impl.Service.Options.Flags.mode',
		'filtered.md': '::: kit.Client.Options\n    options:\n        filters: ["^label$"]',
		'hidden.md': '::: kit.Client.Options\n    options:\n        members: false',
		'kit/__init__.py': 'from .impl import Service as Client',
		'kit/impl.py': [
			'class Service:',
			'    class Options:',
			'        label: str',
			'        other: str',
			'        class Flags:',
			'            mode: int',
			'            def check(self):',
			'                """Check flags."""',
			'    class Other:',
			'        class Flags:',
			'            mode: bool'
		].join('\n')
	});
	const { html, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	assert.match(html.get('/'), /Options.Flags.mode[\s\S]*Options.label/);
	assert.doesNotMatch(html.get('/'), /other|mode: bool/);
	assert.match(html.get('/content/method'), /<h1 id="kit.Client.Options.Flags.check">/);
	assert.match(html.get('/content/method'), /Check flags/);
	assert.doesNotMatch(html.get('/content/method'), /mode: int/);
	assert.match(html.get('/content/field'), /mode: int/);
	assert.match(html.get('/content/filtered'), /Options.label/);
	assert.doesNotMatch(html.get('/content/filtered'), /Flags|other/);
	assert.doesNotMatch(html.get('/content/hidden'), /Flags|label|other/);
});

test('nested Python type links respect enclosing declarations and module bindings', async (t) => {
	const options = await fixture(t, {
		'index.md': '::: lib',
		'lib.py': [
			'class Base: pass',
			'class Parent(Base):',
			'    """See [nested][Options.kind]."""',
			'    def build(self, base: Base) -> "Options": pass',
			'    class Base: pass',
			'    class Options(Base):',
			'        kind: str',
			'        def copy(self) -> "Parent.Options": pass',
			'class Other:',
			'    def run(self, arg: Base) -> Options: pass'
		].join('\n')
	});
	const { html, warnings } = await compileDocs(options);
	assert.deepEqual(warnings, []);
	const page = html.get('/');
	assert.match(page, /class Parent\(<a href="#lib.Base">Base<\/a>\)/);
	assert.match(page, /class Options\(<a href="#lib.Parent.Base">Base<\/a>\)/);
	assert.match(page, /href="#lib.Parent.Options.kind">nested/);
	assert.match(page, /base: <a href="#lib.Parent.Base">Base<\/a>/);
	assert.match(page, /&quot;<a href="#lib.Parent.Options">Options<\/a>&quot;/);
	assert.match(page, /href="#lib.Parent.Options">Parent.Options/);
	assert.match(page, /arg: <a href="#lib.Base">Base<\/a>\) -&gt; Options/);
});

test('nested Python lookups track module precedence, ambiguity and missing members on edits', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n::: pkg.Outer.Inner\n    options:\n        members: [run]',
		'pkg/__init__.py': 'class Outer:\n    class Inner:\n        def run(self): """Nested method."""'
	});
	const compile = createDocsCompiler(options);
	const original = await compile();
	assert.match(original.html.get('/'), /Nested method/);
	const dir = path.join(options.rootDir, 'docs/pkg/Outer');
	const file = dir + '.py';
	await fs.writeFile(file, 'class Inner:\n    def run(self): """Module method."""');
	const changed = await compile([file]);
	assert.match(changed.html.get('/'), /Module method/);
	assert.doesNotMatch(changed.html.get('/'), /Nested method/);
	await fs.writeFile(file, 'class Inner: pass');
	const missing = await compile([file]);
	assert.equal(missing.contentIssues[0].target, 'pkg.Outer.Inner.run');
	await fs.mkdir(dir);
	const init = path.join(dir, '__init__.py');
	await fs.writeFile(init, 'class Inner: pass');
	const ambiguous = await compile([init]);
	assert.equal(ambiguous.contentIssues[0].target, 'pkg.Outer.Inner');
	assert.doesNotMatch(ambiguous.html.get('/'), /Nested method/);
	await fs.unlink(file);
	await fs.unlink(init);
	assert.deepEqual((await compile([file, init])).html, original.html);
});

test('nested Python class discovery bounds recursive expansion and keeps sibling declarations', async (t) => {
	const classes = Array.from({ length: 28 }, (_, i) => ' '.repeat(i) + 'class C' + i + ':');
	const limit = 'demo.' + Array.from({ length: 23 }, (_, i) => 'C' + i).join('.');
	const options = await fixture(t, {
		'index.md': '# ::: demo',
		'direct.md': '# Guide\n\n::: ' + limit + '.C23',
		'demo.py': [...classes, ' '.repeat(classes.length) + 'pass', 'class Sibling: pass'].join('\n')
	});
	const { html, contentIssues } = await compileDocs(options);
	assert.ok(html.get('/').includes('<h6 id="' + limit + '">'));
	assert.doesNotMatch(html.get('/'), /C23/);
	assert.match(html.get('/'), /id="demo.Sibling"/);
	assert.deepEqual(
		contentIssues.map((issue) => issue.target),
		[limit + '.C23']
	);
});

test('Python instance attributes support re-exports, summaries, type links and search', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[items][pkg.Client.items] [label][pkg.client.Session.label]',
		'client.md': '::: pkg.Client\n    options:\n        summary: { attributes: true }',
		'model.md': '::: pkg.Item',
		'pkg/__init__.py': 'from .client import Session as Client\nfrom .models import Item',
		'pkg/models.py': 'class Item: pass',
		'pkg/client.py': [
			'from .models import Item as Entry',
			'class Session:',
			'    """Client.',
			'',
			'    Attributes:',
			'        items: Current entries.',
			'    """',
			'    def __init__(self):',
			'        self.items: list[Entry] = fetch("opaque-value")',
			'        """Collected **records**. See [item][Entry]."""',
			'        self.label = make_label(',
			'            "never render this"',
			'        )  # public label',
			'        """Display name for this session.',
			'',
			'        <script>unsafe()</script>',
			'        """',
			'        self.count: int',
			'        self._secret: str = "hidden"',
			'        self.undocumented = "implementation detail"'
		].join('\n')
	});
	const result = await compileDocs(options);
	assert.deepEqual([...result.errors, ...result.warnings, ...result.contentIssues], []);
	const client = result.html.get('/content/client');
	assert.equal(client.match(/id="pkg.Client.items"/g)?.length, 1);
	assert.match(client, /<h2 id="pkg.Client.items">/);
	assert.match(client, /items: list\[<a href="\/manual\/content\/model#pkg.Item">Entry<\/a>\]/);
	assert.match(client, /Collected <strong>records<\/strong>/);
	assert.match(client, /href="\/manual\/content\/model#pkg.Item">item/);
	assert.match(client, /href="#pkg.Client.label"><code>label<\/code>/);
	assert.match(client, /count: int/);
	assert.match(client, /&lt;script&gt;/);
	assert.doesNotMatch(client, /<script>/);
	assert.match(result.html.get('/'), /href="\/manual\/content\/client#pkg.Client.items"/);
	assert.match(result.html.get('/'), /href="\/manual\/content\/client#pkg.Client.label"/);
	const search = JSON.stringify(result.manifest.searchIndex);
	assert.match(search, /Display name for this session/);
	assert.doesNotMatch(
		client + search,
		/opaque-value|make_label|never render|_secret|undocumented|implementation detail/
	);
});

test('Python instance attributes respect class declarations and explicit member selection', async (t) => {
	const options = await fixture(t, {
		'index.md': '::: client.Client\n    options:\n        members: [state, mode, owner, size, run]',
		'field.md': '::: client.Client.state',
		'filtered.md': '::: client.Client\n    options:\n        filters: ["^state$"]',
		'hidden.md': '::: client.Client\n    options:\n        members: false',
		'client.py': [
			'class Client:',
			'    mode: str',
			'    """Class documentation."""',
			'    owner: str',
			'    def __init__(this, /):',
			'        this.state: int = 0',
			'        this.state = load_state()',
			'        """State after setup."""',
			'        this.mode: int = 4',
			'        """Conflicting documentation."""',
			'        this.owner = get_name()',
			'        """Current owner."""',
			'        this.size: str = "shadow"',
			'        this.run: str = "shadow"',
			'        this.other: bool = True',
			'    @property',
			'    def size(self) -> int: pass',
			'    def run(self): pass'
		].join('\n')
	});
	const { html, warnings, errors } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const home = html.get('/');
	assert.match(home, /mode: str/);
	assert.match(home, /Class documentation/);
	assert.match(home, /owner: str/);
	assert.match(home, /Current owner/);
	assert.match(home, /def size\(self\) -&gt; int/);
	assert.match(home, /def run\(self\)/);
	assert.doesNotMatch(home, /Conflicting|mode: int|\.other|__init__|shadow/);
	for (const url of ['/', '/content/field', '/content/filtered']) {
		assert.equal(html.get(url).match(/id="client.Client.state"/g)?.length, 1);
		assert.match(html.get(url), /state: int/);
		assert.match(html.get(url), /State after setup/);
	}
	assert.doesNotMatch(html.get('/content/filtered'), /\.mode|\.owner|\.other|__init__/);
	assert.doesNotMatch(html.get('/content/hidden'), /\.state|\.mode|__init__/);
});

test('Python instance discovery skips indirect assignments, invalid syntax and unrelated scopes', async (t) => {
	const options = await fixture(t, {
		'index.md': '::: example',
		'example.py': [
			'def __init__(self): self.module_field: int = 0',
			'class Example:',
			'    def __init__(self, other):',
			'        other.foreign: str = "private"',
			'        self.parent.nested: str = "private"',
			'        self.table[0] = 3',
			'        """Subscript."""',
			'        self.first = self.second = 1',
			'        """Chain."""',
			'        self.left, self.right = pair',
			'        """Unpacked."""',
			'        self.missing = value',
			'        "Part of a tuple", 1',
			'        if other:',
			'            self.branch: int = 0',
			'        def local(): self.local_field: str = "private"',
			'        self.invalid: int =',
			'        self.valid: str = get_value()',
			'    def update(self): self.changed: str = "private"',
			'class Factory:',
			'    @classmethod',
			'    def __init__(cls): cls.factory_field: str = "private"',
			'class Static:',
			'    @staticmethod',
			'    def __init__(self): self.static_field: int = 0'
		].join('\n')
	});
	const { html } = await compileDocs(options);
	assert.match(html.get('/'), /id="example.Example.valid"/);
	assert.doesNotMatch(
		html.get('/'),
		/module_field|foreign|nested|Subscript|Chain|Unpacked|missing|branch|local_field|invalid|changed|factory_field|static_field|get_value/
	);
});

test('docstring-only instance attributes are destinations without exposing filtered or private members', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n[items][pkg.Client.items] [state][pkg.Client.state] [unrelated][pkg.Client.id]',
		'client.md': '::: pkg.Client',
		'pkg.py': [
			'class Client:',
			'    """Client.',
			'',
			'    Attributes:',
			'        Client.items (list): Items in the client.',
			'        state (str): Current state.',
			'        _private (str): Internal.',
			'        Other.id (int): External.',
			'    """',
			'    state: str',
			'    def __init__(self):',
			'        self.items = ["never reveal"]'
		].join('\n')
	});
	const { html } = await compileDocs(options);
	const client = html.get('/content/client');
	assert.match(html.get('/'), /href="\/manual\/content\/client#pkg.Client.items"/);
	assert.match(client, /<span id="pkg.Client.items"><code>Client.items<\/code><\/span>/);
	assert.match(client, /<h2 id="pkg.Client.state">/);
	assert.doesNotMatch(
		client,
		/pkg.Client.state-1|id="pkg.Client._private"|pkg.Client.id|never reveal/
	);
	await fs.writeFile(
		path.join(options.rootDir, 'docs/client.md'),
		'::: pkg.Client\n    options:\n        members: false'
	);
	const filtered = await compileDocs(options);
	assert.doesNotMatch(filtered.html.get('/'), /href=/);
});

test('guide symbols follow additions and removals without changing unrelated Markdown or search text', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Guide\n\n[use][lib.run] and [literal][pkg.name]',
		'lib.py': 'def run(): pass'
	});
	const compile = createDocsCompiler(options);
	const before = await compile();
	assert.match(
		before.manifest.pages[0].searchText,
		/\[use\]\[lib.run\] and \[literal\]\[pkg.name\]/
	);
	const file = path.join(options.rootDir, 'docs/target.md');
	await fs.writeFile(file, '::: lib.run');
	const linked = await compile([file]);
	assert.match(linked.html.get('/'), /href="\/manual\/content\/target#lib.run">use<\/a>/);
	assert.match(linked.manifest.pages[0].searchText, /use and \[literal\]\[pkg.name\]/);
	await fs.writeFile(file, '---\nslug: moved\n---\n::: lib.run');
	assert.match(
		(await compile([file])).html.get('/'),
		/href="\/manual\/content\/moved#lib.run">use<\/a>/
	);
	await fs.unlink(file);
	const removed = await compile([file]);
	assert.deepEqual(removed.html, before.html);
	assert.deepEqual(removed.manifest.searchIndex, before.manifest.searchIndex);
});

test('linking API names in headings preserves previous bookmarks and explicit heading IDs', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n## [`Run`][lib.run] command\n\n## Start [**now**][lib.run] {#start-here}',
		'api.md':
			'# API\n\n::: lib.run\n\n[old](index.md#runlibrun-command) [separated](index.md#run-lib-run-command) [manual](index.md#start-now-lib-run)',
		'lib.py': 'def run(): pass'
	});
	const { html, errors, warnings } = await compileDocs(options);
	assert.deepEqual([...errors, ...warnings], []);
	const guide = html.get('/');
	assert.match(guide, /<h2 id="run-command"><a href="\/manual\/content\/api#lib.run">/);
	for (const id of ['runlibrun-command', 'run-lib-run-command', 'start-here', 'start-now-lib-run'])
		assert.ok(guide.includes('id="' + id + '"'));
	assert.equal(html.get('/content/api').match(/href="\/manual\/#run-command"/g).length, 2);
	assert.match(html.get('/content/api'), /href="\/manual\/#start-here"/);
});
