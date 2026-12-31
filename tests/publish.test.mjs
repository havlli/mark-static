import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { unzipSync } from 'fflate';
import { collectSite, deploySite, publish } from '../scripts/publish.mjs';

const id = '76543210-0001-4abc-9999-000000000001';
const api = 'https://api.netlify.com/api/v1';
const url = 'https://example-manual.netlify.app/';
const html = '<script src="/_app/immutable/entry/start.test.js"></script><h1>Books</h1>';
const entries = { 'index.html': Buffer.from(html), 'content/install.html': Buffer.from('install') };
const token = 'placeholder';
const ready = { id: 'abc123', site_id: id, state: 'ready', ssl_url: url };
const response = (value) => ({ ok: true, json: async () => value, text: async () => value });

async function fixture(t) {
	const root = await fs.mkdtemp(path.join(tmpdir(), 'publish-'));
	t.after(() => fs.rm(root, { recursive: true, force: true }));
	return root;
}

test('Netlify deployment creates, uploads, waits and checks the public homepage without credentials', async () => {
	const seen = [];
	const request = async (target, options) => {
		seen.push(target);
		assert.equal(options.redirect, 'error');
		if (target === url) {
			assert.equal(options.headers, undefined);
			return response(html);
		}
		assert.equal(options.headers.Authorization, 'Bearer ' + token);
		if (target === api + '/sites') {
			assert.equal(options.method, 'POST');
			return response({ id });
		}
		if (target === api + '/sites/' + id + '/deploys') {
			assert.equal(options.headers['Content-Type'], 'application/zip');
			const files = unzipSync(options.body);
			assert.deepEqual(Object.keys(files), Object.keys(entries));
			assert.equal(Buffer.from(files['index.html']).toString(), html);
			return response({ id: 'abc123', state: 'uploading' });
		}
		assert.equal(options.method, 'GET');
		return response(ready);
	};
	assert.deepEqual(await deploySite(entries, { token, request, wait: async () => {} }), {
		url,
		site: id
	});
	assert.deepEqual(seen, [
		api + '/sites',
		api + '/sites/' + id + '/deploys',
		api + '/deploys/abc123',
		url
	]);
});

test('updates use the requested site and fall back to a verified deployment URL', async () => {
	const immutable = 'https://abc123--example-manual.netlify.app/';
	const request = async (target) => {
		if (target === api + '/sites/' + id + '/deploys')
			return response({ ...ready, deploy_ssl_url: immutable });
		if (target === url) return response(html.replace('Books', 'Previous edition'));
		assert.equal(target, immutable);
		return response(html);
	};
	assert.equal((await deploySite(entries, { site: id, token, request })).url, immutable);
});

test('publication refuses bad destinations, review flags, API errors and unverifiable output', async () => {
	await assert.rejects(publish(['--review']), /Unknown option/);
	await assert.rejects(publish(['--include-drafts']), /Unknown option/);
	await assert.rejects(publish(['--yes', '--dry-run']), /Choose/);
	await assert.rejects(publish(['--site', id, '--zip', 'file.zip']), /without --site/);
	await assert.rejects(deploySite(entries, { site: '../x', token }), /site ID/);
	await assert.rejects(deploySite(entries, { site: id }), /NETLIFY_AUTH_TOKEN/);
	const attempt = (request) => deploySite(entries, { token, site: id, request });
	await assert.rejects(
		attempt(async () => ({ ok: false, status: 401 })),
		/HTTP 401/
	);
	await assert.rejects(
		attempt(async () => response({ id: 'a', state: 'error' })),
		/Deployment failed/
	);
	await assert.rejects(
		attempt(async () => response({ ...ready, draft: true })),
		/production deployment/
	);
	let requests = 0;
	await assert.rejects(
		attempt(async () => {
			requests++;
			return response({ ...ready, ssl_url: 'https://private.example.org/' });
		}),
		/could not be verified/
	);
	assert.equal(requests, 1);
});

test('site collection excludes markers, blocks symlinks and rejects review output', async (t) => {
	const dir = await fixture(t);
	await fs.writeFile(path.join(dir, 'index.html'), html);
	await fs.writeFile(path.join(dir, '.mark-static-build'), 'mark-static\n/');
	assert.deepEqual(Object.keys(await collectSite(dir)), ['index.html']);
	await fs.writeFile(path.join(dir, 'mark-static-review.html'), 'report');
	await assert.rejects(collectSite(dir), /production site/);
	await fs.symlink(tmpdir(), path.join(dir, 'other'), 'junction');
	await assert.rejects(collectSite(dir), /regular files/);
});

test('the CLI exports only the selected file and protects an existing ZIP', async (t) => {
	const cwd = await fixture(t);
	const cli = path.resolve(import.meta.dirname, '../scripts/create-site.mjs');
	const run = (...args) =>
		promisify(execFile)(process.execPath, [cli, ...args], {
			cwd,
			env: { ...process.env, NETLIFY_AUTH_TOKEN: '' }
		});
	await fs.writeFile(path.join(cwd, 'README.md'), '# One public page');
	await fs.writeFile(path.join(cwd, 'secret.md'), '# PrivateNeighbor');
	await fs.mkdir(path.join(cwd, 'build'));
	await fs.writeFile(path.join(cwd, 'build/private.json'), 'PrivateBuild');
	assert.match((await run('sources')).stdout, /README.md/);
	const { stdout } = await run('publish', 'README.md', '--zip', 'site.zip');
	assert.match(stdout, /Nothing was uploaded/);
	assert.doesNotMatch(stdout, /npm run preview/);
	const raw = await fs.readFile(path.join(cwd, 'site.zip'));
	const archive = unzipSync(raw);
	assert.match(Buffer.from(archive['index.html']).toString(), /One public page/);
	assert.ok(Object.keys(archive).some((file) => file.startsWith('mark-static-search-')));
	for (const item of Object.values(archive))
		assert.doesNotMatch(Buffer.from(item).toString(), /PrivateNeighbor|PrivateBuild/);
	await assert.rejects(run('publish', 'README.md', '--zip', 'site.zip'), /File already exists/);
	assert.deepEqual(await fs.readFile(path.join(cwd, 'site.zip')), raw);
	assert.equal(await fs.readFile(path.join(cwd, 'build/private.json'), 'utf8'), 'PrivateBuild');
	await run('setup', 'github-pages', 'README.md');
	assert.match(
		await fs.readFile(path.join(cwd, '.github/workflows/deploy.yml'), 'utf8'),
		/ build README.md/
	);
});

test('dry run lists production files without credentials, drafts or saved output', async (t) => {
	const cwd = await fixture(t);
	const cli = path.resolve(import.meta.dirname, '../scripts/create-site.mjs');
	await fs.mkdir(path.join(cwd, 'docs'));
	await fs.writeFile(path.join(cwd, 'docs/index.md'), '# Manual');
	await fs.writeFile(path.join(cwd, 'docs/secret.md'), '---\ndraft: true\n---\n# Private');
	await fs.writeFile(
		path.join(cwd, 'markstatic.config.js'),
		'if (process.env.NETLIFY_AUTH_TOKEN) throw Error("Unexpected deploy credential"); export default {}'
	);
	const { stdout } = await promisify(execFile)(
		process.execPath,
		[cli, 'publish', '--site', id, '--dry-run'],
		{
			cwd,
			env: { ...process.env, NETLIFY_AUTH_TOKEN: 'placeholder', INCLUDE_DRAFTS: 'true' }
		}
	);
	assert.match(stdout, /Would replace the public Netlify site/);
	assert.match(stdout, /index.html/);
	assert.match(stdout, /No files uploaded or saved/);
	assert.doesNotMatch(stdout, /secret|placeholder|Wrote site to/);
	assert.deepEqual((await fs.readdir(cwd)).sort(), ['docs', 'markstatic.config.js']);
});
