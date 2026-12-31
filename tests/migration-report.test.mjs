import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { URL } from 'node:url';
import { promisify } from 'node:util';
import { runInNewContext } from 'node:vm';
import { planImport, planReview } from '../scripts/import.mjs';
import { readSitemap, verifyBookmarks } from '../scripts/migration-report.mjs';

import { compileDocs } from '../scripts/compile-docs.mjs';
import { compareMigration } from '../src/lib/server/import-report.js';

const cli = path.resolve(import.meta.dirname, '../scripts/create-site.mjs');
const execute = promisify(execFile);

async function fixture(t, files) {
	const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'mark-static-migration-'));
	t.after(() => fs.rm(cwd, { force: true, recursive: true }));
	const file = (name) => path.join(cwd, name);
	for (const [name, text] of Object.entries(files)) {
		await fs.mkdir(path.dirname(file(name)), { recursive: true });
		await fs.writeFile(file(name), text);
	}
	const run = (...args) =>
		execute(process.execPath, [cli, ...args], { cwd, env: { ...process.env, BASE_PATH: '' } });
	const inspect = async (...args) => JSON.parse((await run('import', '--json', ...args)).stdout);
	return { cwd, run, file, inspect };
}

const xml = (...urls) =>
	'<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
	urls.map((url) => '<url><loc>' + url + '</loc></url>').join('') +
	'</urlset>';

test('MkDocs import previews old paths and a strict build preserves both bookmarked sections', async (t) => {
	const { file, inspect, run } = await fixture(t, {
		'mkdocs.yml': [
			'site_name: Acorn Manual',
			'nav:',
			'  - Welcome: index.md',
			'  - First run: install.md',
			'  - Commands: api.md'
		].join('\n'),
		'docs/index.md':
			'# Acorn\n\nRead [installation](install.md#quick-start) and [the API](api.md#methods).',
		'docs/install.md': '# Installation\n\n## Quick start\n\nInstallStepSample',
		'docs/api.md': '# API\n\n## Methods\n\nCommandListSample'
	});
	const plan = await inspect('--dry-run');
	assert.equal(plan.pages, 3);
	assert.equal(plan.config.redirects, undefined);
	assert.deepEqual(plan.migration.includedPages, [
		{ source: 'index.md', route: '/' },
		{ source: 'install.md', route: '/content/install' },
		{ source: 'api.md', route: '/content/api' }
	]);
	assert.deepEqual(
		plan.migration.mappings.map(({ from, to, status }) => [from, to, status]),
		[
			['/', '/', 'published'],
			['/install/', '/content/install', 'proposed'],
			['/api/', '/content/api', 'proposed']
		]
	);
	assert.deepEqual(plan.migration.redirects, []);
	const { stdout } = await run('import');
	assert.match(stdout, /2 proposed redirects/);
	assert.match(stdout, /\/install\/ → \/content\/install/);
	assert.match(stdout, /--accept-redirects/);
	const draft = await inspect('--accept-redirects');
	assert.deepEqual(draft.config.redirects, { '/install': 'install.md', '/api': 'api.md' });
	assert.equal(draft.migration.redirects.length, 2);
	await assert.rejects(fs.access(file('markstatic.config.js')), { code: 'ENOENT' });
	const saved = await inspect('--accept-redirects', '--write');
	assert.deepEqual(saved.migration, draft.migration);
	assert.deepEqual(saved.migration.unresolved, []);
	await run('build', '--strict');
	for (const [page, hash] of [
		['install', 'quick-start'],
		['api', 'methods']
	]) {
		const stub = await fs.readFile(file('build/' + page + '/index.html'), 'utf8');
		const location = new URL(`https://manual.test/${page}/?ref=handbook#${hash}`);
		let target;
		location.replace = (href) => {
			target = href;
		};
		runInNewContext(stub.match(/<script>([\s\S]*?)<\/script>/)[1], { URL, location });
		assert.equal(target, `https://manual.test/content/${page}?ref=handbook#${hash}`);
		const article = await fs.readFile(file('build/content/' + page + '.html'), 'utf8');
		assert.ok(article.includes('id="' + hash + '"'));
	}
	await assert.rejects(run('import', '--write', '--accept-redirects'), /Refusing to overwrite/);
});

test('inventory counts draft, unsupported and skipped sources without exposing their content', async (t) => {
	const { file, inspect, run } = await fixture(t, {
		'docs/index.md': '# Manual\n\n[Missing](missing.md)',
		'docs/guide/draft.md': '---\ndraft: true\nredirect_from: /secret\n---\n# Secret',
		'docs/guide/example.mdx': '# Extra',
		'docs/guide/notes.rst': 'Secret',
		'docs/.cache/secret.md': 'Secret',
		'docs/node_modules/pkg/secret.mdx': 'Secret',
		'markstatic.config.js': 'throw new Error("Untrusted config ran")'
	});
	await fs.symlink(file('docs/index.md'), file('docs/link.md'));
	const plan = await inspect();
	assert.equal(plan.pages, 1);
	assert.deepEqual(plan.migration.omittedPages, [
		{ source: 'guide/draft.md', reason: 'draft' },
		{ source: 'guide/example.mdx', reason: 'MDX disabled' },
		{ source: 'guide/notes.rst', reason: 'unsupported extension' },
		{ source: 'link.md', reason: 'symlink' }
	]);
	assert.equal(plan.migration.unresolved.length, 1);
	assert.equal(plan.migration.unresolved[0].kind, 'link');
	assert.equal(plan.migration.unresolved[0].source, 'index.md');
	assert.doesNotMatch(JSON.stringify(plan), /secret/i);
	assert.match((await run('import')).stdout, /1 included, 4 omitted.*1 unresolved issue/);
	assert.equal((await inspect('--static-mdx')).migration.omittedPages.length, 3);
	await assert.rejects(run('import', '--accept-redirects', '--write'), /Refusing to overwrite/);
});

test('sitemap entries match exact local pages and preserve active redirects offline', async (t) => {
	const { file, inspect } = await fixture(t, {
		'docs/index.md': '# Manual\n\n[Moved](/old-name/#steps)',
		'docs/guide/index.md': '---\nredirect_from: /welcome\n---\n# Guide',
		'docs/setup.md': '---\npermalink: /old-name/\n---\n# Setup\n\n## Steps',
		'docs/other.md': '# Other',
		'docs/x.md': '---\ndraft: true\n---\n# Draft',
		'sitemap.xml': xml(
			'https://manual.test/guide.html',
			'https://manual.test/guide/',
			'https://manual.test/guide/index.html',
			'https://manual.test/welcome/',
			'https://manual.test/other.html',
			'https://manual.test/other.html#absent',
			'https://manual.test/x/',
			'https://manual.test/missing/',
			'https://manual.test/another/setup/',
			'https://manual.test/a/%2e%2e/setup',
			'https://manual.test/?token=secret',
			'https://secret@manual.test/guide/',
			'https://foreign.test/guide/'
		)
	});
	const args = ['--sitemap', 'sitemap.xml'];
	const plan = await inspect(...args);
	assert.deepEqual(plan.config.redirects, {
		'/welcome': 'guide/index.md',
		'/old-name': 'setup.md'
	});
	assert.equal(plan.migration.redirects.length, 2);
	assert.deepEqual(
		plan.migration.conflicts.map((row) => row.from),
		['/x/']
	);
	assert.deepEqual(
		plan.migration.unmapped.filter((row) => row.from).map((row) => row.from),
		['/other.html#absent', '/missing/', '/another/setup/']
	);
	assert.equal(plan.migration.unmapped.filter((row) => row.entry).length, 4);
	assert.doesNotMatch(JSON.stringify(plan), /secret|foreign\.test|manual\.test/);
	const accepted = await inspect(...args, '--accept-redirects', '--write');
	assert.deepEqual(accepted.config.redirects, {
		...plan.config.redirects,
		'/guide': 'guide/index.md',
		'/other.html': 'other.md'
	});
	assert.deepEqual(accepted.migration.unresolved, []);
	assert.doesNotMatch(
		await fs.readFile(file('markstatic.config.js'), 'utf8'),
		/sitemap|migration|secret/
	);
});

test('ambiguous MkDocs sources, reserved paths and conflicting frontmatter never win by order', async (t) => {
	const { cwd, file } = await fixture(t, {
		'mkdocs.yml': 'site_name: Test\nextra:\n  icon: !!python/name:never_execute',
		'docs/index.md': '# Manual',
		'docs/good/index.md': '# Valid',
		'docs/404.md': '# Reserved',
		'docs/guide.md': '# First',
		'docs/guide/index.md': '# Second',
		'docs/one.md': '---\nredirect_from: /duplicate\npermalink: /old\n---\n# One',
		'docs/two.md': '---\nredirect_from: /duplicate\npermalink: /OLD\n---\n# Two',
		'docs/content/good.md': '# Reserved by the new route',
		'docs/disabled.md': '# Public',
		'docs/disabled/index.md': '---\ndraft: true\n---\n# Draft'
	});
	const plan = await planImport(
		cwd,
		file('docs'),
		false,
		false,
		undefined,
		[],
		undefined,
		undefined,
		{ acceptRedirects: true }
	);
	assert.deepEqual(plan.config.redirects, {
		'/good': 'good/index.md',
		'/one': 'one.md',
		'/two': 'two.md'
	});
	assert.deepEqual(
		new Set(plan.migration.conflicts.map((item) => item.from)),
		new Set(['/404/', '/guide/', '/duplicate', '/old', '/OLD', '/content/good/', '/disabled/'])
	);
	assert.deepEqual(
		new Set(plan.migration.conflicts.find((item) => item.from === '/guide/').sources),
		new Set(['guide.md', 'guide/index.md'])
	);
});

test('static MkDocs settings respect docs_dir, nested sites, HTML URLs and the sitemap base', async (t) => {
	const { file, inspect } = await fixture(t, {
		'mkdocs.yaml':
			'site_name: Manual\ndocs_dir: manual\nuse_directory_urls: false\nsite_url: https://manual.test/project/',
		'manual/v1/guide/index.md': '# Start\n\n[Install](/v1/guide/install.html)',
		'manual/v1/guide/install.md': '# Installation',
		'sitemap.xml': xml(
			'https://manual.test/project/v1/guide/install.html',
			'https://manual.test/outside/'
		)
	});
	const before = await inspect('manual/v1/guide');
	assert.equal(before.migration.unresolved.length, 1);
	const plan = await inspect('manual/v1/guide', '--sitemap', 'sitemap.xml', '--accept-redirects');
	assert.deepEqual(plan.migration.unresolved, []);
	assert.deepEqual(plan.config.redirects, {
		'/v1/guide/index.html': 'index.md',
		'/v1/guide/install.html': 'install.md'
	});
	assert.deepEqual(plan.migration.mappings.find((item) => item.source === 'install.md').evidence, [
		'MkDocs',
		'sitemap'
	]);
	assert.equal(plan.migration.unmapped.length, 1);
	await fs.writeFile(file('mkdocs.yaml'), 'docs_dir: !ENV [SECRET_VALUE]\n');
	const invalid = await inspect('manual/v1/guide', '--accept-redirects');
	assert.equal(invalid.config.redirects, undefined);
	assert.doesNotMatch(JSON.stringify(invalid), /SECRET_VALUE/);
	assert.equal(invalid.migration.conflicts.length, 1);
});

test('sitemap input is bounded local XML and cannot follow a link, index or declaration', async (t) => {
	const { file, inspect } = await fixture(t, {
		'docs/index.md': '# Manual',
		'docs/start.md': '---\nredirect_from: /begin\n---\n# Start',
		'mkdocs.yml': 'site_name: Test',
		'valid.xml': xml('https://manual.test/'),
		'malformed.xml': '<urlset><url><loc>/guide/</loc>',
		'entity.xml': '<!DOCTYPE urlset [<!ENTITY x SYSTEM "file:///x">]>' + xml('&x;'),
		'index.xml':
			'<sitemapindex><sitemap><loc>https://manual.test/other.xml</loc></sitemap></sitemapindex>',
		'large.xml': 'x'.repeat(2 * 1024 * 1024 + 1),
		'many.xml': xml(...Array(10001).fill('/guide/'))
	});
	await fs.symlink(file('valid.xml'), file('link.xml'));
	assert.deepEqual(readSitemap(file('valid.xml')), ['https://manual.test/']);
	for (const name of [
		'malformed.xml',
		'entity.xml',
		'index.xml',
		'large.xml',
		'many.xml',
		'link.xml'
	])
		assert.throws(() => readSitemap(file(name)), /sitemap/);
	assert.throws(() => readSitemap('https://manual.test/remote.xml'), /local XML sitemap/);
	await assert.rejects(
		inspect('--sitemap', 'link.xml', '--accept-redirects', '--write'),
		/sitemap/
	);
	const saved = await inspect('--write');
	assert.deepEqual(saved.config.redirects, { '/begin': 'start.md' });
	assert.equal(saved.migration.mappings.find((item) => item.from === '/start/').status, 'proposed');
});

test('a single-file inventory and saved config never include sibling Markdown', async (t) => {
	const { inspect, run } = await fixture(t, {
		'README.md': '# Only article',
		'sibling.md': '---\nredirect_from: /private\n---\n# Private',
		'mkdocs.yml': 'site_name: Other site'
	});
	const plan = await inspect('README.md', '--write');
	assert.deepEqual(plan.config, { content: { dir: 'README.md' } });
	assert.deepEqual(plan.migration.includedPages, [{ source: 'README.md', route: '/' }]);
	assert.deepEqual(plan.migration.omittedPages, []);
	assert.doesNotMatch(JSON.stringify(plan), /sibling|private|MkDocs/i);
	assert.match((await run('check')).stdout, /Checked 1/);
	await assert.rejects(inspect('README.md', '--accept-redirects'), /Markdown directory/);
});

function downloadReport(overrides = {}) {
	const source = 'https://manual.example.org/docs/';
	return JSON.stringify({
		kind: 'website',
		source,
		scope: source,
		pages: [{ file: 'docs/index.md', url: source }],
		images: [],
		skipped: [],
		skippedCount: 0,
		...overrides
	});
}

test('older downloads are checked against the rendered links, even from outside the project', async (t) => {
	const { file, inspect, run } = await fixture(t, {
		'manual/docs/index.md': [
			'# Manual',
			'[Back](https://manual.example.org/outside#anchor) [Another](https://manual.example.org/docs/next)',
			'[Other](https://manual.example.org.evil.example.org/)',
			'```js\n  const url = "https://manual.example.org/";\n  use(url);\n```'
		].join('\n\n'),
		'manual/docs/hide.md':
			'---\nprivate: true\n---\n# Hidden\n\n[Private](https://manual.example.org/secret)',
		'manual/mark-static-import.json': downloadReport()
	});
	const plan = await inspect('manual/docs');
	assert.equal(plan.migration.download.sourceLinks, 2);
	assert.equal(plan.migration.download.partial, true);
	assert.equal(plan.migration.comparison[0].externalLinks, 3);
	assert.deepEqual(plan.migration.comparison[0].code, { source: 1, rendered: 1, matched: 1 });
	assert.deepEqual(plan.migration.omittedPages, [{ source: 'hide.md', reason: 'private' }]);
	await assert.rejects(
		run('check', 'manual/docs'),
		/Partial import.*2 links or images still on the original site/
	);
	// A single-file selection must not consult the surrounding project's report.
	assert.match((await run('check', 'manual/docs/index.md')).stdout, /Checked 1/);
	await fs.writeFile(file('manual/docs/index.md'), '# Updated');
	assert.equal((await inspect('manual/docs')).migration.download.partial, false);
	assert.match((await run('check', 'manual/docs')).stdout, /Checked 1/);
});

test('partial download is visible in review and build without exposing report data in the site', async (t) => {
	const marker = 'REPORT_PRIVATE_MARKER';
	const { file, inspect, run } = await fixture(t, {
		'docs/index.md':
			'# Home\n\n[More](https://manual.example.org/docs/more)\n\n![Logo](logo.png)\n\n```py\nif True:\n    print(1)\n```',
		'docs/logo.png': 'image',
		'docs/guide.markdown': '---\npermalink: /old-guide/\n---\n# Guide',
		'docs/private.md': '---\nprivate: true\n---\n# SecretBody',
		'docs/hide.md': '---\nhidden: true\n---\n# SecretBody',
		'docs/next.md': '---\npublished: false\n---\n# SecretBody',
		'docs/other.rst': 'SecretBody',
		'sitemap.xml': xml('https://manual.example.org/old-guide/', 'https://manual.example.org/lost/'),
		'mark-static-import.json': downloadReport({
			skipped: [
				{ source: marker, reason: 'Page limit' },
				{ source: 'file://secret', reason: marker }
			],
			skippedCount: 15,
			partial: true,
			dependencyCount: 15,
			dependencies: [{ file: 'docs/index.md', url: 'https://example.org/?token=' + marker }],
			images: [{ file: 'docs/logo.png', url: marker }],
			code: { blocks: 1, reconstructed: 1, warnings: 1 },
			codeWarnings: [{ file: 'docs/index.md', reason: marker, block: 1 }],
			next: ['<script>' + marker + '</script>']
		})
	});
	const plan = await inspect();
	const { download, comparison, omittedPages } = plan.migration;
	assert.deepEqual(omittedPages.map((item) => item.reason).sort(), [
		'hidden',
		'private',
		'unpublished',
		'unsupported extension'
	]);
	assert.match(plan.warnings.join(' '), /Partial import/);
	assert.equal(download.partial, true);
	assert.equal(download.skippedCount, 15);
	assert.equal(download.dependencyCount, 15);
	assert.equal(download.sourceLinks, 1);
	assert.equal(comparison.find((item) => item.source === 'index.md').images, 1);
	assert.doesNotMatch(JSON.stringify(plan), /REPORT_PRIVATE_MARKER|SecretBody/);
	assert.match((await run('import')).stdout, /Partial import.*15 skipped.*--max-pages/);
	await assert.rejects(run('check'), /Partial import.*15 skipped/);
	await run('build', '--review', '--base', '/manual', '--sitemap', 'sitemap.xml');
	const read = (name) => fs.readFile(file(name), 'utf8');
	const review = await read('build-review/mark-static-review.html');
	assert.match(review, /Migration comparison/);
	assert.match(review, /Partial import.*15 skipped/);
	assert.match(review, /2 included · 4 omitted/);
	assert.match(review, /1 rendered · 1 matched/);
	assert.match(review, /1 reconstructed/);
	assert.match(review, /Check original code block 1/);
	assert.match(review, /1 · Page limit/);
	assert.match(review, /14 · Other or unlisted/);
	assert.match(review, /1 local · 0 external/);
	assert.match(review, /href="\/manual\/content\/guide"/);
	assert.match(review, /old-guide/);
	assert.match(review, /1 proposed · 1 unresolved/);
	assert.match(review, /--sitemap &lt;file&gt; --accept-redirects --dry-run/);
	assert.doesNotMatch(
		review,
		/SecretBody|private\.md|hide\.md|next\.md|REPORT_PRIVATE_MARKER|<script/
	);
	assert.match(await read('build-review/index.html'), /Partial import/);
	await run('import', '--write', '--accept-redirects');
	const build = await run('build');
	assert.match(build.stderr, /Partial import.*15 skipped/);
	assert.match(build.stdout, /Verified 1 historical URL/);
	const output = await fs.readdir(file('build'), { recursive: true, withFileTypes: true });
	for (const entry of output.filter((item) => item.isFile())) {
		assert.notEqual(entry.name, 'mark-static-import.json');
		if (!/\.(?:json|html|js)$/.test(entry.name)) continue;
		assert.doesNotMatch(
			await fs.readFile(path.join(entry.parentPath, entry.name), 'utf8'),
			/REPORT_PRIVATE_MARKER|SecretBody|Partial import|Migration comparison|private\.md/
		);
	}
	const previous = await read('build/index.html');
	await assert.rejects(run('build', '--strict'), /Partial import.*15 skipped/);
	assert.equal(await read('build/index.html'), previous);
});

test('implicit import reports and reviewer selections reject unsafe and oversized files', async (t) => {
	const { file, run, inspect } = await fixture(t, {
		'docs/index.md': '# Manual',
		'other.json': downloadReport({ partial: true, skippedCount: 5 }),
		'selection.json': JSON.stringify({ version: 1, repairs: ['a'.repeat(20)] })
	});
	const target = file('mark-static-import.json');
	await fs.symlink(file('other.json'), target);
	await assert.rejects(run('check'), /Cannot verify import completeness/);
	assert.deepEqual((await inspect()).migration.download, { partial: true, invalid: true });
	await fs.unlink(target);
	await fs.symlink(file('selection.json'), target);
	await assert.rejects(run('import', '--review-file', target, '--write'), /Invalid review/);
	await fs.unlink(target);
	for (const text of [
		'{malformed',
		downloadReport({ source: 'https://user:PRIVATE@example.org/' }),
		downloadReport({ pages: [{ file: 'docs/../PRIVATE.md' }] }),
		downloadReport({ code: { blocks: 2, reconstructed: 0, warnings: 'PRIVATE' } }),
		downloadReport({ skippedCount: -5 }),
		'x'.repeat(8 * 1024 * 1024 + 1)
	]) {
		await fs.writeFile(target, text);
		assert.deepEqual((await inspect()).migration.download, { partial: true, invalid: true });
	}
	await assert.rejects(fs.access(file('markstatic.config.js')), { code: 'ENOENT' });
});

test('approved sitemap bookmarks are checked again against the rendered files and later edits', async (t) => {
	const { cwd, file, run, inspect } = await fixture(t, {
		'docs/index.md': '# Manual',
		'docs/start.markdown': '# Getting started\n\n## Installation\n\nInstall',
		'mkdocs.yml': 'site_name: Guide',
		'sitemap.xml': xml(
			'https://manual.example.org/start/#installation',
			'https://manual.example.org/start.html#installation',
			'https://manual.example.org/start/#deleted'
		)
	});
	const plan = await inspect('--sitemap', 'sitemap.xml', '--accept-redirects', '--write');
	assert.deepEqual(plan.config.redirects, {
		'/start': 'start.markdown',
		'/start#installation': 'start.markdown#installation'
	});
	assert.deepEqual(plan.migration.unmapped, [
		{ from: '/start/#deleted', reason: 'Missing heading.' }
	]);
	const { stdout } = await run('build', '--strict', '--base', '/manual');
	assert.match(stdout, /Verified 2 historical URLs/);
	const { redirects } = await compileDocs({
		rootDir: cwd,
		contentDir: 'docs',
		config: plan.config
	});
	const verify = () => verifyBookmarks(file('build'), redirects, '/manual');
	assert.equal(await verify(), 2);
	await fs.writeFile(file('build/content/start.html'), '<main>Installation</main>');
	await assert.rejects(verify(), /Missing bookmarked section/);
	await fs.writeFile(file('build/start/index.html'), '<p>Stale redirect</p>');
	await assert.rejects(verify(), /Missing or changed redirect/);
	await fs.writeFile(file('docs/start.markdown'), '# Getting started\n\n## New heading');
	await assert.rejects(run('check'), /Invalid redirect destination/);
});

test('project review puts rules with the greatest reach first without changing approval IDs', async (t) => {
	const { cwd, file, inspect } = await fixture(t, {
		'docs/index.md': '# Home\n\n[A](/legacy/a) [B](/legacy/b) [C](/legacy/b) [Other](guide.mdx)',
		'docs/a.md': '# First\n\n[B](/legacy/b)',
		'docs/b.md': '# Second',
		'docs/guide.mdx': '# Extra'
	});
	const { options } = await planReview({ root: cwd, content: file('docs') });
	assert.equal(options[0].setting, 'urlPrefixes');
	assert.equal(options[0].occurrences, 4);
	assert.equal(options[0].affectedPages, 2);
	assert.equal(options[0].destinations, 2);
	assert.equal(options[1].setting, 'staticMdx');
	await fs.writeFile(
		file('selection.json'),
		JSON.stringify({ version: 2, repairs: [], recovery: [options[0].id] })
	);
	const replay = await inspect('--review-file', 'selection.json', '--dry-run');
	assert.deepEqual(replay.config.urlPrefixes, { '/legacy/': '/' });
	assert.equal(replay.config.staticMdx, undefined);
	assert.equal(replay.beforeRepairs.errors - replay.errors.length, 4);
});

test('code comparison catches changed indentation and preserves neither source nor rendered text', () => {
	const manifest = { pages: [{ contentFile: '/content/index.md', route: '/' }] };
	const html = new Map([['/', '<pre><code>if ok:\n<span>print(1)</span>\n</code></pre>']]);
	const pages = new Map([
		['index.md', { resources: [], body: '```py\nif ok:\n    print(1)\n```' }]
	]);
	const { comparison } = compareMigration({ manifest, html }, pages);
	assert.deepEqual(comparison[0].code, { source: 1, rendered: 1, matched: 0 });
	assert.doesNotMatch(JSON.stringify(comparison), /print/);
});
