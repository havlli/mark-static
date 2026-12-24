import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { compileDocs, createDocsCompiler } from '../scripts/compile-docs.mjs';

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
