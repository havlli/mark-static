import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { URL } from 'node:url';
import { promisify } from 'node:util';
import { runInNewContext } from 'node:vm';
import { planImport } from '../scripts/import.mjs';
import { readSitemap } from '../scripts/migration-report.mjs';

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
		'docs/guide/notes.markdown': 'Secret',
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
		{ source: 'guide/notes.markdown', reason: 'unsupported extension' },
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
