import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { strFromU8, unzipSync } from 'fflate';
import { compileDocs, createDocsCompiler, sourceOf } from '../scripts/compile-docs.mjs';
import { defaultDirectory, discoverInputs } from '../scripts/detect-import.mjs';
import { describeInput, loadProject } from '../scripts/project.mjs';
import { repositoryDocs } from '../scripts/repository-recovery.mjs';

const cli = path.resolve(import.meta.dirname, '../scripts/create-site.mjs');
const execute = promisify(execFile);

async function fixture(t, files) {
	const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'mark-static-inputs-')));
	t.after(() => fs.rm(root, { recursive: true, force: true }));
	const file = (name) => path.join(root, name);
	async function write(name, body) {
		await fs.mkdir(path.dirname(file(name)), { recursive: true });
		await fs.writeFile(file(name), body);
	}
	for (const [name, body] of Object.entries(files)) await write(name, body);
	const run = (...args) => execute(process.execPath, [cli, ...args], { cwd: root });
	return { root, file, write, run };
}

test('explicit Markdown files own the only route and keep relative images and local edits', async (t) => {
	const note = 'One page.MD';
	const { root, file, write } = await fixture(t, {
		[note]:
			'---\nslug: ignored\n---\n# Manual\n\n![Flow](./images/flow%20chart.png)\n\n[Self](One%20page.MD#manual)',
		'images/flow chart.png': 'image',
		'images/unused.png': 'private',
		'index.md': '---\ninvalid: [\n---\nPrivate',
		'README.md': '# Private',
		'other/page.md': '# Private',
		'.git/config': '[remote "origin"]\nurl = https://github.com/acme/repo'
	});
	const project = await loadProject({ 'no-config': true }, file(note));
	assert.equal(project.content, file(note));
	assert.equal(project.singleFile, true);
	assert.equal(project.autoRepair, false);
	assert.equal(describeInput({ ...project, root }), 'Using One page.MD (1 Markdown file).');
	const watched = new Set();
	const compile = createDocsCompiler({
		rootDir: root,
		contentDir: project.content,
		config: project.config,
		watchImage: (target) => watched.add(target),
		basePath: '/guide'
	});
	const one = await compile();
	assert.deepEqual([...one.errors, ...one.warnings], []);
	assert.equal(one.stats.parsed, 1);
	assert.equal(one.manifest.firstPageRoute, '/');
	assert.equal(one.manifest.pages.length, 1);
	assert.equal(sourceOf(one.manifest.pages[0]), note);
	assert.deepEqual(
		one.manifest.searchIndex.map((page) => page.route),
		['/']
	);
	assert.match(one.html.get('/'), /src="\/guide\/content\/images\/flow%20chart.png"/);
	assert.match(one.html.get('/'), /href="\/guide\/#manual"/);
	assert.deepEqual([...one.assets], [['images/flow chart.png', file('images/flow chart.png')]]);
	assert.deepEqual([...watched], [file('images/flow chart.png')]);
	await write(note, 'Local edit without a title.');
	const changed = await compile([file(note)]);
	assert.match(changed.html.get('/'), /Local edit/);
	assert.equal(changed.assets.size, 0);
	assert.deepEqual(changed.warnings, []);
	await fs.rm(file(note));
	await fs.symlink(file('README.md'), file(note));
	await assert.rejects(compile([file(note)]), /regular.*\.md file/);
	await fs.unlink(file(note));
	await write(note + '/index.md', '# New directory');
	await assert.rejects(compile([file(note)]), /regular.*\.md file/);
});

test('file inputs cannot expand includes, serve downloads or stage protected images', async (t) => {
	const { root, file } = await fixture(t, {
		'notes/README.md': [
			'# Public',
			'{{#include private.txt}}',
			'--8<-- "secret.md"',
			'[Download](private.txt) [Sibling](secret.md)',
			'![Private](.hidden.png) ![Data](private.txt) ![Outside](../outside.png)',
			'![Linked](linked.png) ![Other](nested/other.png) ![Hidden](.hidden/../unused.png)'
		].join('\n\n'),
		'notes/private.txt': 'secret payload',
		'notes/secret.md': 'secret payload',
		'notes/.hidden.png': 'secret payload',
		'notes/unused.png': 'secret payload',
		'notes/nested/.git': 'gitdir: ../private',
		'notes/nested/other.png': 'secret payload',
		'outside.png': 'secret payload'
	});
	await fs.symlink(file('outside.png'), file('notes/linked.png'));
	const result = await compileDocs({ rootDir: root, contentDir: 'notes/README.md', config: {} });
	assert.equal(result.assets.size, 0);
	assert.equal(result.companionFiles.size, 0);
	assert.equal(result.manifest.pages.length, 1);
	assert.doesNotMatch(result.html.get('/'), /secret payload/);
	assert.doesNotMatch(JSON.stringify(result.manifest), /secret payload/);
	assert.match(result.errors.join('\n'), /Image target not found/);
});

test('a configured file keeps site options and plugins without using folder settings', async (t) => {
	const { root, file, run } = await fixture(t, {
		'README.md': '# Original',
		'src/routes/unused': '',
		'scripts/generate-content.mjs': '',
		'static/secret.txt': 'private',
		'plugins/local.mjs':
			"export default { transformMarkdown: text => text.replace('Original', 'Changed') };",
		'project.mjs': `export default {
			content: { dir: 'README.md' }, site: { name: 'Team' }, theme: { preset: 'mono' },
			homepage: { startPage: 'other.md' }, navigation: [], versions: ['current', 'missing'],
			imageRoot: '../missing', includeRoots: { examples: 'missing' }, redirects: { '/old': 'other.md' },
			plugins: ['./plugins/local.mjs']
		}`
	});
	const project = await loadProject({ config: file('project.mjs') });
	assert.equal(project.standalone, false);
	assert.equal(project.config.site.name, 'Team');
	assert.equal(project.config.theme.preset, 'mono');
	const result = await compileDocs({
		rootDir: root,
		contentDir: project.content,
		config: project.config
	});
	assert.match(result.html.get('/'), /Changed/);
	assert.equal(result.redirects.size, 0);
	assert.deepEqual(result.errors, []);
	await run('check', '--config', 'project.mjs');
});

test('CLI validates single-file inputs and import saves only the requested page', async (t) => {
	const { root, file, run } = await fixture(t, {
		'README.md': '# Home\n\n![Logo](logo.svg)',
		'logo.svg': '<svg></svg>',
		'private.md': '# Secret',
		'draft.md': '---\ndraft: true\n---\n# Draft',
		'docs/_drafts/notes.markdown': '# Draft notes',
		'.hidden.md': '# Hidden',
		'input.txt': '# Text'
	});
	await fs.symlink(file('README.md'), file('linked.md'));
	for (const name of ['linked.md', 'input.txt', '.hidden.md'])
		await assert.rejects(run('check', name), /regular.*\.md file/);
	await assert.rejects(run('check', 'missing.md'), /Markdown file not found/);
	await assert.rejects(run('check', 'README.md', '--repository', root), /--repository requires/);
	await assert.rejects(run('check', 'draft.md'), /No Markdown content pages/);
	await run('check', 'draft.md', '--include-drafts');
	await assert.rejects(run('check', 'docs/_drafts/notes.markdown'), /No Markdown content pages/);
	await run('check', 'docs/_drafts/notes.markdown', '--include-drafts');
	const plan = JSON.parse((await run('import', 'README.md', '--json', '--write')).stdout);
	assert.equal(plan.config.content.dir, 'README.md');
	assert.deepEqual(plan.migration.includedPages, [{ source: 'README.md', route: '/' }]);
	assert.deepEqual(plan.migration.omittedPages, []);
	assert.doesNotMatch(JSON.stringify(plan), /private.md|draft.md|hidden.md/);
	assert.match((await run('check')).stdout, /Using README\.md \(1 Markdown file\)/);
});

test('discovery identifies a focused manual without publishing the checkout or arbitrary src', async (t) => {
	const { root, file, write } = await fixture(t, {
		'README.md': '# Project',
		'src/private.md': '# Unrelated',
		'unrelated/docs/guide.md': '# Unrelated',
		'node_modules/module/docs/page.md': '# Dependency',
		'.hidden/docs/index.md': '# Private',
		'apps/other/.git': 'gitdir: ../elsewhere',
		'apps/other/docs/index.md': '# Nested checkout'
	});
	await fs.symlink(file('unrelated/docs'), file('docs'), 'junction');
	assert.deepEqual(discoverInputs(root), []);
	assert.equal(defaultDirectory(root), file('README.md'));
	assert.throws(() => repositoryDocs({ root }), /--repository-path/);
	for (const dir of [
		'src/docs',
		'book',
		'guide/src',
		'book/src',
		'docs/source/guide',
		'docs/en/docs',
		'docs/guide/en',
		'posts/en',
		'packages/client/docs',
		'manuals/client'
	]) {
		const project = file('fixture-' + dir.replaceAll('/', '-'));
		await write(path.relative(root, project) + '/' + dir + '/intro.md', '# Intro');
		assert.equal(defaultDirectory(project), path.join(project, dir));
		assert.equal(repositoryDocs({ root: project }), path.join(project, dir));
	}
	await write('src/SUMMARY.md', '# Summary');
	assert.equal(defaultDirectory(root), file('src'));
	await fs.unlink(file('src/SUMMARY.md'));
	await write('book.toml', '[book]');
	assert.equal(defaultDirectory(root), file('src'));
});

test('a sole root README selects one file, never sibling directories or an ambiguous root', async (t) => {
	const readme = 'ReadMe.MARKDOWN';
	const { root, file, write, run } = await fixture(t, {
		[readme]: '# Single public page\n\n![Logo](logo.png)',
		'logo.png': 'image',
		'notes/other.md': '---\ninvalid: [\n---\nNOT_SELECTED',
		'.hidden.md': '# NOT_SELECTED'
	});
	assert.equal(defaultDirectory(root), file(readme));
	assert.match((await run('check')).stdout, /Using ReadMe.MARKDOWN \(1 Markdown file\)/);
	assert.match((await run('sources')).stdout, /ReadMe.MARKDOWN \(1 Markdown file\)/);
	assert.match((await run('setup', 'static', readme, '--dry-run')).stdout, /build ReadMe.MARKDOWN/);
	const plan = JSON.parse((await run('import', '--json')).stdout);
	assert.deepEqual(plan.config.content, { dir: readme });
	assert.deepEqual(plan.migration.includedPages, [{ source: readme, route: '/' }]);
	assert.doesNotMatch(JSON.stringify(plan), /NOT_SELECTED|other\.md/);
	for (const competing of ['notes.md', 'notes.markdown', 'notes.mdx']) {
		await write(competing, '# Other');
		assert.throws(() => defaultDirectory(root), /mark-static dev ReadMe\.MARKDOWN/);
		await fs.unlink(file(competing));
	}
	await write('README.md', '# Another README');
	assert.throws(
		() => defaultDirectory(root),
		/mark-static dev README\.md or mark-static dev ReadMe\.MARKDOWN/
	);
	await fs.unlink(file('README.md'));
	await write('docs/start.markdown', '# Start');
	assert.equal(defaultDirectory(root), file('docs'));
	assert.deepEqual(discoverInputs(root), [{ path: 'docs', pages: 1, mdx: 0, truncated: false }]);
	await fs.unlink(file('docs/start.markdown'));
	await fs.rmdir(file('docs'));
	await fs.unlink(file(readme));
	await fs.symlink(file('notes/other.md'), file('README.markdown'));
	assert.throws(() => defaultDirectory(root), /Cannot identify/);
});

test('local import and production ZIP agree on public pages, data, search and assets', async (t) => {
	const { file, run } = await fixture(t, {
		'docs/index.markdown': '# Manual\n\n[Details](guide/topic.markdown#steps)',
		'docs/guide/topic.markdown': '# Details\n\n## Steps\n\nPUBLIC_ARTICLE',
		'docs/guide/README.md':
			'---\nprivate: true\ntitle: OMIT_TITLE\nslug: omit-slug\n---\nOMIT_PRIVATE',
		'docs/unlisted.md': '---\nhidden: true\nredirect_from: /omit-redirect\n---\nOMIT_HIDDEN',
		'docs/early.markdown': '---\npublished: false\n---\nOMIT_EARLY\n\n![Logo](omit-image.png)',
		'docs/omit-image.png': 'OMIT_IMAGE',
		'docs/plans.md': '---\ndraft: true\n---\nOMIT_DRAFT',
		'docs/note.draft.markdown': '# OMIT_FILENAME',
		'docs/_drafts/a.md': '# OMIT_DIRECTORY'
	});
	const plan = JSON.parse((await run('import', '--json')).stdout);
	assert.deepEqual(plan.migration.includedPages.map(({ source }) => source).sort(), [
		'guide/topic.markdown',
		'index.markdown'
	]);
	assert.deepEqual(plan.migration.omittedPages, [
		{ source: '_drafts/a.md', reason: 'draft' },
		{ source: 'early.markdown', reason: 'unpublished' },
		{ source: 'guide/README.md', reason: 'private' },
		{ source: 'note.draft.markdown', reason: 'draft' },
		{ source: 'plans.md', reason: 'draft' },
		{ source: 'unlisted.md', reason: 'hidden' }
	]);
	assert.doesNotMatch(JSON.stringify(plan), /OMIT_|omit-slug|omit-redirect/);
	await run('publish', '--zip', 'site.zip');
	const zip = unzipSync(await fs.readFile(file('site.zip')));
	assert.match(strFromU8(zip['index.html']), /content\/guide\/topic#steps/);
	assert.match(strFromU8(zip['content/guide/topic.html']), /PUBLIC_ARTICLE/);
	assert.match(strFromU8(zip['content/guide/topic/__data.json']), /PUBLIC_ARTICLE/);
	const search = Object.keys(zip).filter((name) => /search.*\.json$/.test(name));
	assert.ok(search.some((name) => strFromU8(zip[name]).includes('PUBLIC_ARTICLE')));
	assert.deepEqual(
		Object.keys(zip)
			.filter((name) => /\.m(?:d|arkdown)$/i.test(name))
			.sort(),
		['mark-static-markdown/content/guide/topic.md', 'mark-static-markdown/index.md']
	);
	for (const [name, bytes] of Object.entries(zip)) {
		assert.doesNotMatch(name, /(?:unlisted|early|plans|draft|omit-)/i);
		assert.doesNotMatch(strFromU8(bytes), /OMIT_|omit-slug|omit-redirect|omit-image/, name);
	}
});

test('discovery offers competing manuals, languages and framework scopes with bounded counts', async (t) => {
	const { root, file, run } = await fixture(t, {
		'docs/index.md': '# Overview',
		'docs/en/docs/index.md': '# English',
		'docs/pt-BR/docs/index.md': '# Portuguese',
		'docs/framework/react/index.md': '# React',
		'docs/framework/react/start.md': '# Start',
		'docs/framework/react/extra.mdx': '# Extra',
		'docs/framework/vue/index.md': '# Vue',
		'docs/node_modules/pkg/hidden.md': '# Private',
		'docs/.temp/private.md': '# Private',
		'website/docs/index.md': '# Website'
	});
	await fs.symlink(file('docs/index.md'), file('docs/linked.md'));
	const roots = discoverInputs(root);
	assert.deepEqual(
		roots.map(({ path, pages, mdx }) => [path, pages, mdx]),
		[
			['docs', 6, 1],
			['docs/en/docs', 1, 0],
			['docs/framework/react', 2, 1],
			['docs/framework/vue', 1, 0],
			['docs/pt-BR/docs', 1, 0],
			['website/docs', 1, 0]
		]
	);
	assert.throws(
		() => defaultDirectory(root),
		/Multiple documentation directories.*docs\/framework\/react \(2 Markdown files, 1 MDX\)/
	);
	assert.throws(() => repositoryDocs({ root }), /--repository-path/);
	assert.equal(
		repositoryDocs({ root, subdir: 'docs/framework/react' }),
		file('docs/framework/react')
	);
	assert.match(
		(await run('check', 'docs/framework/react')).stdout,
		/Using docs\/framework\/react \(2 Markdown files, 1 MDX\)/
	);
});

test('discovery offers user guides alongside full docs, localized mdBooks and exercise manuals', async (t) => {
	const { root, file } = await fixture(t, {
		'project/docs/README.md': '# All docs',
		'project/docs/source/user-guide/intro.md': '# Guide',
		'project/docs/source/user-guide/setup.md': '# Setup',
		'books/en/book.toml': '[book]',
		'books/en/src/start.md': '# Start',
		'books/zh-CN/src/SUMMARY.md': '# Summary',
		'books/zh-CN/src/start.md': '# Start',
		'books/fr/src/private.md': '# Not a book',
		'books/de/.git': 'gitdir: ../private',
		'books/de/src/SUMMARY.md': '# Other checkout',
		'lessons/exercises/README.md': '# Exercises',
		'lessons/exercises/01_intro/README.md': '# Intro',
		'lessons/solutions/01_intro/README.md': '# Private'
	});
	const choices = (dir) => discoverInputs(file(dir)).map(({ path, pages }) => [path, pages]);
	assert.deepEqual(choices('project'), [
		['docs', 3],
		['docs/source/user-guide', 2]
	]);
	assert.deepEqual(choices('books'), [
		['en/src', 1],
		['zh-CN/src', 2]
	]);
	assert.throws(() => defaultDirectory(file('books')), /en\/src.*zh-CN\/src/);
	assert.deepEqual(choices('lessons'), [['exercises', 2]]);
	assert.equal(defaultDirectory(file('lessons')), path.join(root, 'lessons/exercises'));
});

test('a partial discovery count requires an explicit path', async (t) => {
	const { root } = await fixture(t, {
		'docs/index.md': '# Public',
		['docs/' + 'section/'.repeat(20) + 'private.md']: '# Too deep'
	});
	assert.deepEqual(discoverInputs(root), [{ path: 'docs', pages: 1, mdx: 0, truncated: true }]);
	assert.throws(() => defaultDirectory(root), /explicitly.*partial count/);
});

test('the chooser lists filenames and counts without executing code or creating a project', async (t) => {
	const { run, root } = await fixture(t, {
		'markstatic.config.js': 'throw Error("do not run")',
		'docs/guides/tutorial.md': '# Guide',
		'docs/.private.md': '# Internal',
		'README.md': '# Project',
		'CHANGELOG.md': '# Releases'
	});
	const before = await fs.readdir(root);
	const { stdout } = await run('sources');
	assert.match(stdout, /Project configuration/);
	assert.match(stdout, /docs \(1 Markdown file\)\s+guides\/tutorial.md/);
	assert.ok(stdout.indexOf('README.md') < stdout.indexOf('CHANGELOG.md'));
	assert.doesNotMatch(stdout, /private|Internal/);
	assert.equal((await run()).stdout, stdout);
	await assert.rejects(run('sources', 'extra'), /without arguments/);
	assert.deepEqual(await fs.readdir(root), before);
});
