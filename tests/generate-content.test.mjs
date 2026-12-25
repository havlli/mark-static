import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createContentManifest } from '../scripts/generate-content.mjs';

async function createFixture() {
	return fs.mkdtemp(path.join(os.tmpdir(), 'mark-static-'));
}

async function writeMarkdown(contentDir, segments, markdown) {
	const directory = path.join(contentDir, ...segments);
	await fs.mkdir(directory, { recursive: true });
	await fs.writeFile(path.join(directory, 'content.md'), markdown);
}

async function writeMarkdownFile(contentDir, segments, markdown) {
	const filePath = path.join(contentDir, ...segments);
	await fs.mkdir(path.dirname(filePath), { recursive: true });
	await fs.writeFile(filePath, markdown);
}

test('generates stable routes for arbitrary nested content folders', async () => {
	const contentDir = await createFixture();

	await writeMarkdown(
		contentDir,
		['01.Guides', '02.API v2', '003.Auth Flow'],
		`---
title: OAuth Flow
description: Configure API authentication.
tags:
  - auth
  - api
---

# Auth Flow

Body content for search.`
	);

	const manifest = await createContentManifest({ contentDir });
	const [page] = manifest.pages;

	assert.equal(manifest.pages.length, 1);
	assert.equal(page.title, 'OAuth Flow');
	assert.equal(page.route, '/content/guides/api-v2/auth-flow');
	assert.equal(page.assetsBase, '/content/01.Guides/02.API%20v2/003.Auth%20Flow');
	assert.deepEqual(page.tags, ['auth', 'api']);
	assert.equal(page.headings[0].id, 'auth-flow');
	assert.equal(manifest.firstPageRoute, page.route);
	assert.equal(manifest.navigation[0].children[0].children[0].route, page.route);
});

test('generates pages from markdown files dropped into folders', async () => {
	const contentDir = await createFixture();

	await writeMarkdownFile(
		contentDir,
		['01.Guides', '02.Installation.md'],
		`---
title: Installation
description: Install the project.
---

# Install

Drop a Markdown file into the docs tree.`
	);

	const manifest = await createContentManifest({ contentDir });
	const [page] = manifest.pages;

	assert.equal(manifest.pages.length, 1);
	assert.equal(page.title, 'Installation');
	assert.equal(page.route, '/content/guides/installation');
	assert.equal(page.assetsBase, '/content/01.Guides');
	assert.equal(page.contentFile, '/content/01.Guides/02.Installation.md');
	assert.equal(manifest.navigation[0].children[0].route, page.route);
});

test('uses index markdown files as folder landing pages', async () => {
	const contentDir = await createFixture();

	await writeMarkdownFile(contentDir, ['Guides', 'index.md'], '# Guides');
	await writeMarkdownFile(contentDir, ['Guides', '01.Quick Start.md'], '# Quick Start');

	const manifest = await createContentManifest({ contentDir });
	const [landing, child] = manifest.pages;

	assert.equal(manifest.pages.length, 2);
	assert.equal(landing.route, '/content/guides');
	assert.equal(landing.contentFile, '/content/Guides/index.md');
	assert.equal(child.route, '/content/guides/quick-start');
	assert.equal(manifest.navigation[0].route, landing.route);
	assert.equal(manifest.navigation[0].children[0].route, child.route);
});

test('fails when sibling folders resolve to the same slug', async () => {
	const contentDir = await createFixture();

	await writeMarkdown(contentDir, ['Guides', '01.API'], '# Numbered API');
	await writeMarkdown(contentDir, ['Guides', 'API'], '# Plain API');

	await assert.rejects(
		() => createContentManifest({ contentDir }),
		/Duplicate slug "api" below Guides/
	);
});

test('still rejects unrelated names that normalize to the same slug', async () => {
	const contentDir = await createFixture();

	await writeMarkdown(contentDir, ['Guides', 'API'], '# Directory API');
	await writeMarkdownFile(contentDir, ['Guides', '01.API.md'], '# File API');

	await assert.rejects(
		() => createContentManifest({ contentDir }),
		/Duplicate slug "api" below Guides/
	);
});

test('requires an unambiguous file and directory pair without explicit slug overrides', async (t) => {
	const contentDir = await createFixture();
	t.after(() => fs.rm(contentDir, { recursive: true, force: true }));
	await writeMarkdownFile(contentDir, ['guide', 'start.md'], '# Start');
	await writeMarkdownFile(contentDir, ['guide.md'], '---\nslug: guide\n---\n# Explicit');
	await assert.rejects(createContentManifest({ contentDir }), /Duplicate slug "guide"/);
	await writeMarkdownFile(contentDir, ['guide.md'], '# Guide');
	await writeMarkdownFile(contentDir, ['01.guide.md'], '# Also Guide');
	await assert.rejects(createContentManifest({ contentDir }), /Duplicate slug "guide"/);
});

test('supports an index, Hugo section or README at the root and inside folders', async (t) => {
	for (const name of ['README.md', 'index.md', '_index.md']) {
		const contentDir = await createFixture();
		t.after(() => fs.rm(contentDir, { recursive: true, force: true }));
		await writeMarkdownFile(contentDir, [name], '# Manual');
		await writeMarkdownFile(contentDir, ['Guides', name], '# Guides');
		await writeMarkdownFile(contentDir, ['Guides', 'Install.md'], '# Install');
		await writeMarkdownFile(contentDir, ['.git', 'ignored.md'], '# Ignored');
		await writeMarkdownFile(contentDir, ['node_modules', 'ignored.md'], '# Ignored');
		const manifest = await createContentManifest({ contentDir });
		assert.deepEqual(
			manifest.pages.map((p) => p.route),
			['/', '/content/guides', '/content/guides/install']
		);
		assert.equal(manifest.firstPageRoute, '/');
		assert.equal(manifest.navigation[0].title, 'Manual');
		assert.equal(manifest.searchIndex[0].route, '/');
	}
});

test('keeps existing landings ahead of Hugo sections and requires opt-in for MDX', async (t) => {
	const contentDir = await createFixture();
	t.after(() => fs.rm(contentDir, { recursive: true, force: true }));
	await writeMarkdownFile(contentDir, ['README.md'], '# Manual');
	await writeMarkdownFile(contentDir, ['_index.md'], '# Introduction');
	await writeMarkdownFile(contentDir, ['Guide', '_INDEX.mdx'], '# Guide');
	const plain = await createContentManifest({ contentDir });
	assert.deepEqual(
		plain.pages.map((page) => page.route),
		['/', '/content/index']
	);
	assert.equal(plain.pages[0].title, 'Manual');
	const mdx = await createContentManifest({ contentDir, config: { staticMdx: true } });
	assert.equal(mdx.pages.find((page) => page.title === 'Guide').route, '/content/guide');
});

test('excludes draft metadata from the breadcrumbs of published children', async (t) => {
	const contentDir = await createFixture();
	t.after(() => fs.rm(contentDir, { recursive: true, force: true }));
	await writeMarkdownFile(
		contentDir,
		['Guides', 'index.md'],
		'---\ndraft: true\nslug: hidden-slug\ntitle: Secret\n---\n# Hidden'
	);
	await writeMarkdownFile(contentDir, ['Guides', 'Start.md'], '# Start');
	const manifest = await createContentManifest({ contentDir, includeDrafts: false });
	assert.deepEqual(
		manifest.pages.map((p) => p.route),
		['/content/guides/start']
	);
	assert.doesNotMatch(JSON.stringify(manifest), /secret|hidden/i);
	const preview = await createContentManifest({ contentDir, includeDrafts: true });
	assert.equal(preview.pages[0].title, 'Secret');
});

test('previews Markdown as data without JavaScript frontmatter', async (t) => {
	const contentDir = await createFixture();
	t.after(() => fs.rm(contentDir, { recursive: true, force: true }));
	await writeMarkdownFile(contentDir, ['README.md'], '---js\n({ title: "script" })\n---\n# Manual');
	await assert.rejects(createContentManifest({ contentDir }), /JavaScript frontmatter/);
	await writeMarkdownFile(contentDir, ['README.md'], '---\n\n# Normal heading');
	const manifest = await createContentManifest({ contentDir });
	assert.equal(manifest.pages[0].title, 'Normal heading');
});

test('reports the source of invalid frontmatter even alongside recoverable titles', async (t) => {
	const contentDir = await createFixture();
	t.after(() => fs.rm(contentDir, { recursive: true, force: true }));
	for (const [header, expected] of [
		['title: { text: Hello }', /"title" must be a string/],
		['title: [Hello]', /"title" must be a string/],
		['title: 42', /"title" must be a string/],
		['title: bind:\ndescription: false', /"description" must be a string/],
		['title: {#if ...}\ndraft: "false"', /"draft" must be true or false/],
		['title: bind:\ntags: [api, 12]', /"tags" must be a string or string array/],
		['title: bind:\nslug: [bad]', /"slug" must be a string/],
		['title: bind:\ntitle: Other', /duplicated mapping key/],
		['title: {#if ...}\ntags: [broken', /invalid frontmatter/],
		['title: "unfinished: example', /invalid frontmatter/],
		['title: bind:\nextra: !!js/function "function () {}"', /unknown tag/]
	]) {
		await writeMarkdownFile(contentDir, ['guide.md'], '---\n' + header + '\n---\nBody');
		await assert.rejects(createContentManifest({ contentDir }), (error) => {
			assert.match(error.message, /^guide\.md: /);
			assert.match(error.message, expected);
			return true;
		});
	}
});
