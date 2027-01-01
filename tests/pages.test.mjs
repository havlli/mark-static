import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { checkPages } from '../scripts/pages.mjs';
import { redirectHtml } from '../scripts/redirects.mjs';

const cli = path.resolve(import.meta.dirname, '../scripts/create-site.mjs');
const execute = promisify(execFile);
const url = 'https://acme.github.io/manual/';
const repo = 'Acme/manual';
const homepage = '<!doctype html><h1>Manual</h1>';
const digest = createHash('sha256').update(homepage).digest('hex');
const html = (text = homepage) =>
	new globalThis.Response(text, { headers: { 'content-type': 'text/html; charset=UTF-8' } });
const redirect = (location) =>
	new globalThis.Response(null, { status: 301, headers: { location } });

async function fixture(t) {
	const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'mark-static-pages-')));
	t.after(() => fs.rm(root, { recursive: true, force: true }));
	const file = (name) => path.join(root, name);
	const run = async (...args) =>
		(await execute(process.execPath, [cli, ...args], { cwd: root })).stdout;
	const setup = (...args) => run('setup', 'github-pages', ...args);
	return { root, file, run, setup };
}

test('Pages dry run generates production, deployment and independent verification jobs', async (t) => {
	const { root, file, setup } = await fixture(t);
	const flags = [
		'--bookmark',
		'/install/?ref=handbook#quick-start',
		'--bookmark',
		'/api/?ref=handbook#methods'
	];
	const dry = await setup('--dry-run', '--repo', repo, ...flags);
	assert.match(dry, /npx mark-static pages --repo Acme\/manual --bookmark/);
	assert.match(dry, /public bookmarks only/i);
	assert.deepEqual(await fs.readdir(root), []);
	await setup(...flags);
	const source = await fs.readFile(file('.github/workflows/deploy.yml'), 'utf8');
	assert.equal(dry.slice(dry.indexOf('name: Deploy')).trim(), source.trim());
	assert.match(await setup(...flags), /Already configured/);
	await assert.rejects(setup(), /Refusing to overwrite/);
	const { on, jobs } = parse(source);
	assert.deepEqual(on.push.branches, ['main']);
	assert.equal(jobs.build.if, "github.ref == 'refs/heads/main'");
	assert.equal(jobs.build.permissions.pages, 'read');
	assert.equal(jobs.deploy.permissions.pages, 'write');
	assert.equal(jobs.deploy.needs, 'build');
	assert.deepEqual(jobs.verify.needs, ['build', 'deploy']);
	assert.deepEqual(jobs.verify.permissions, {});
	assert.equal(
		jobs.verify.steps.some((step) => step.uses?.includes('checkout')),
		false
	);
	assert.doesNotMatch(source, /--review|--include-drafts|Acme|--repo/);
	const build = jobs.build.steps.find((step) => step.name === 'Build documentation');
	assert.equal(build.env.BASE_PATH, '${{ steps.pages.outputs.base_path }}');
	assert.equal(build.env.MARK_STATIC_SITE_URL, '${{ steps.pages.outputs.origin }}');
	const verify = jobs.verify.steps.at(-1);
	assert.equal(verify.env.SITE_URL, '${{ needs.deploy.outputs.page_url }}');
	assert.equal(verify.env.HOMEPAGE, '${{ needs.build.outputs.homepage }}');
	assert.match(verify.run, /pages --url "\$SITE_URL" --homepage-sha256 "\$HOMEPAGE"/);
	assert.match(verify.run, /GITHUB_STEP_SUMMARY/);
	for (const flag of [flags[1], flags[3]])
		assert.ok(verify.run.includes("--bookmark '" + flag + "'"));
});

test(
	'generated upload guard rejects review builds, symlinks and missing homepages',
	{ skip: process.platform === 'win32' },
	async (t) => {
		const { root, file, setup } = await fixture(t);
		await setup();
		const { jobs } = parse(await fs.readFile(file('.github/workflows/deploy.yml'), 'utf8'));
		const step = jobs.build.steps.find((item) => item.id === 'production');
		assert.equal(jobs.build.steps.at(-2), step);
		const guard = () =>
			execute('bash', ['-e', '-c', step.run], {
				cwd: root,
				env: { PATH: process.env.PATH, GITHUB_OUTPUT: file('output') }
			});
		await fs.mkdir(file('build'));
		await assert.rejects(guard());
		await fs.writeFile(file('build/index.html'), homepage);
		await fs.writeFile(file('build/.mark-static-build'), 'mark-static-review\n/manual');
		await assert.rejects(guard());
		await fs.writeFile(file('build/.mark-static-build'), 'mark-static\n/manual');
		await fs.writeFile(file('build/mark-static-review.html'), 'private');
		await assert.rejects(guard());
		await fs.unlink(file('build/mark-static-review.html'));
		await fs.symlink(root, file('build/escape'));
		await assert.rejects(guard());
		await fs.unlink(file('build/escape'));
		await guard();
		assert.equal(await fs.readFile(file('output'), 'utf8'), 'homepage=' + digest + '\n');
	}
);

test('two historical links resolve through the deployed base, preserving queries and translated fragments', async () => {
	const response = new Map([
		[url, () => html()],
		[
			url + 'install/?ref=handbook',
			() =>
				html(
					redirectHtml(
						{
							targets: new Map([['', { page: { route: '/content/install' } }]])
						},
						'/manual'
					)
				)
		],
		[url + 'content/install?ref=handbook', () => html('<h2 id="quick-start">Start</h2>')],
		[url + 'api?ref=handbook&v=1', () => redirect('/manual/api/?ref=handbook&v=1')],
		[
			url + 'api/?ref=handbook&v=1',
			() =>
				html(
					redirectHtml(
						{
							targets: new Map([
								['', { page: { route: '/content/overview' } }],
								['méthods', { page: { route: '/content/api' }, id: 'métodos' }]
							])
						},
						'/manual'
					)
				)
		],
		[url + 'content/api?ref=handbook&v=1', () => html('<a name="m&#233;todos">Methods</a>')]
	]);
	const calls = [];
	const request = async (target, options) => {
		calls.push(target);
		assert.equal(options.credentials, 'omit');
		assert.equal(options.redirect, 'manual');
		assert.equal(options.cache, 'no-store');
		assert.equal(options.headers, undefined);
		assert.ok(options.signal);
		return response.get(target)();
	};
	const bookmarks = ['/install/?ref=handbook#quick-start', '/api?ref=handbook&v=1#m%C3%A9thods'];
	const result = await checkPages({ url: url.slice(0, -1), bookmarks }, { request });
	assert.equal(result.verified, true);
	assert.equal(result.workflow, undefined);
	assert.deepEqual(calls, Array.from(response.keys()));
	assert.deepEqual(
		result.checks.map((check) => check.url),
		[
			url,
			url + 'content/install?ref=handbook#quick-start',
			url + 'content/api?ref=handbook&v=1#m%C3%A9todos'
		]
	);
});

test('bookmark verification fails closed on dropped query, missing anchors, redirects and non-pages', async () => {
	const moved = redirectHtml({ targets: new Map([['', { page: { route: '/elsewhere' } }]]) });
	const destination = { page: { route: '/manual/start' } };
	const dropped = redirectHtml({
		targets: new Map([
			['', destination],
			['intro', destination]
		])
	});
	const attempts = [
		[() => html(dropped), /dropped the anchor/],
		[() => redirect('/manual/start'), /changed the query/],
		[() => redirect('/manual/start?ref=other'), /changed the query/],
		[() => redirect('https://outside.test/manual/?ref=docs'), /outside/],
		[() => redirect('https://user@acme.github.io/manual/?ref=docs'), /outside/],
		[() => redirect('/manual-other/?ref=docs'), /outside/],
		[() => redirect('/manual/../manual/start?ref=docs'), /outside/],
		[() => redirect('/manual/foo%2fbar?ref=docs'), /outside/],
		[() => redirect('/manual/%2e%2e/manual/?ref=docs'), /outside/],
		[() => html(moved), /outside/],
		[
			() => html(moved.replace('target.search = location.search;', 'throw Error();')),
			/Unrecognized/
		],
		[
			() =>
				html(
					'<script>const text = \'<b id="intro">\'</script><template><a id="intro">Hello</a></template><p>Welcome</p>'
				),
			/Missing exact/
		],
		[() => html('<h2 id="Intro">Start</h2>'), /Missing exact/],
		[() => html('<title>404</title><p id="intro">Missing</p>'), /missing page/],
		[
			() => html('<meta name="robots" content="noindex, nofollow"><p id="intro">Private</p>'),
			/noindex/
		],
		[() => new globalThis.Response('<h2 id="intro">Hi</h2>'), /Expected HTML/],
		[() => new globalThis.Response('secret', { status: 404 }), /HTTP 404/],
		[
			() => {
				throw new Error('secret');
			},
			/Request failed/
		]
	];
	for (const [response, reason] of attempts) {
		const calls = [];
		const request = async (target) => {
			calls.push(target);
			return target === url ? html() : response();
		};
		const result = await checkPages({ url, bookmarks: ['/old?ref=docs#intro'] }, { request });
		assert.equal(result.verified, false);
		assert.match(result.checks[1].reason, reason);
		assert.deepEqual(calls, [url, url + 'old?ref=docs']);
		assert.doesNotMatch(JSON.stringify(result), /secret/);
	}
});

test('deployment digest detects a stale site, retries and bounds redirect loops', async () => {
	let requests = 0;
	const wait = async () => {};
	const request = async () => (++requests === 3 ? html() : html('<h1>Old</h1>'));
	const fresh = await checkPages({ url, homepage: digest }, { request, wait });
	assert.equal(fresh.verified, true);
	assert.equal(requests, 3);
	const stale = await checkPages({ url, homepage: digest }, { request, wait });
	assert.equal(stale.verified, false);
	assert.match(stale.checks[0].reason, /production build/);
	assert.equal(requests, 6);
	const loop = await checkPages({ url }, { request: async () => redirect(url) });
	assert.equal(loop.verified, false);
	assert.match(loop.checks[0].reason, /Too many redirects/);
});

test('setup and live verification reject unsafe input before making requests or writing a workflow', async (t) => {
	const { run, setup, root } = await fixture(t);
	let requests = 0;
	const reject = async (options) =>
		assert.rejects(
			checkPages(options, {
				request: async () => {
					requests++;
				}
			}),
			/--repo|HTTPS site URL|--bookmark|SHA-256/
		);
	for (const value of [
		'https://outside.test/',
		'//outside.test',
		'/old/../next',
		'/old/%2e%2E',
		'/%252e%252e',
		'/bad%2fpath',
		'/bad\\path',
		'/old/%5c',
		'/a%00',
		'/a#%',
		"/a?ref='bad",
		'/a?ref=${{ secrets.TOKEN }}',
		'/a\nrun: bad'
	]) {
		await reject({ repo, bookmarks: ['/ok', value] });
		await assert.rejects(setup('--bookmark', value), /--bookmark/);
	}
	for (const value of [
		'http://example.org',
		'https://a.example.org:443/',
		'https://local:1234',
		'https://user@example.com/',
		'https://docs.example.org/../manual',
		'https://127.0.0.1/',
		'https://example.org/?secret',
		'https://example.org/#intro',
		'https://example.org/%2f'
	]) {
		await reject({ repo, url: value });
	}
	await reject({ repo: 'bad/..' });
	await reject({ url, homepage: 'invalid' });
	await reject({ url, bookmarks: Array(33).fill('/old') });
	assert.equal(requests, 0);
	await assert.rejects(
		run('setup', 'netlify', '--bookmark', '/old'),
		/only with setup github-pages/
	);
	await assert.rejects(setup('--base', '//'), /Expected a path/);
	assert.deepEqual(await fs.readdir(root), []);
});

test('public run status remains separate from the live URL, with no trust in API-supplied links', async () => {
	const run = {
		id: 42,
		event: 'push',
		head_branch: 'main',
		head_sha: 'a'.repeat(40),
		status: 'completed',
		conclusion: 'success',
		html_url: 'https://untrusted.test/'
	};
	for (const [response, status] of [
		[globalThis.Response.json({ workflow_runs: [run] }), 'success'],
		[globalThis.Response.json({ workflow_runs: [{ ...run, conclusion: 'failure' }] }), 'failure'],
		[
			globalThis.Response.json({ workflow_runs: [{ ...run, status: 'in_progress' }] }),
			'in_progress'
		],
		[
			globalThis.Response.json({ workflow_runs: [{ ...run, head_branch: 'develop' }] }),
			'unavailable'
		],
		[globalThis.Response.json({ workflow_runs: [] }), 'no_runs'],
		[new globalThis.Response('secret', { status: 403 }), 'unavailable']
	]) {
		const calls = [];
		const request = async (target, options) => {
			calls.push(target);
			if (target === url) return html();
			assert.equal(options.redirect, 'error');
			assert.equal(options.credentials, 'omit');
			assert.equal(options.headers.Authorization, undefined);
			return response;
		};
		const result = await checkPages({ repo }, { request });
		assert.equal(result.workflow.status, status);
		assert.equal(result.verified, status === 'success');
		assert.equal(result.checks[0].status, 'verified');
		assert.doesNotMatch(JSON.stringify(result), /untrusted|secret/);
		if (status === 'success')
			assert.equal(result.workflow.url, 'https://github.com/Acme/manual/actions/runs/42');
		assert.deepEqual(calls, [
			'https://api.github.com/repos/Acme/manual/actions/workflows/deploy.yml/runs?branch=main&per_page=1',
			url
		]);
	}
});

test('pages CLI detects the repository and returns a failing JSON report for broken live bookmarks', async (t) => {
	const { root, file } = await fixture(t);
	await fs.mkdir(file('.git'));
	await fs.writeFile(
		file('.git/config'),
		'[remote "origin"]\nurl = git@github.com:Acme/Acme.github.io.git\n'
	);
	await fs.writeFile(file('markstatic.config.js'), 'throw new Error("never execute the project")');
	await fs.writeFile(
		file('mock.mjs'),
		`
		globalThis.fetch = async (target) => {
			if (target.startsWith('https://api.github.com/repos/Acme/Acme.github.io/'))
				return Response.json({workflow_runs: [{
					id: 42, event: 'workflow_dispatch', head_branch: 'main', status: 'completed', conclusion: 'success'
				}]});
			if (target === 'https://acme.github.io/' || target === 'https://manual.example.org/docs/')
				return new Response('<h1>Manual</h1>', {headers: {'content-type': 'text/html'}});
			return new Response('private response body', {status:404});
		};
	`
	);
	const pages = (...args) =>
		execute(process.execPath, ['--import', file('mock.mjs'), cli, 'pages', ...args], { cwd: root });
	const success = await pages();
	assert.match(success.stdout, /Pages workflow on main · success/);
	assert.match(success.stdout, /Verified https:\/\/acme\.github\.io\//);
	await assert.rejects(
		pages('--bookmark', '/old/?ref=handbook#missing', '--json'),
		({ stdout, code }) => {
			const report = JSON.parse(stdout);
			assert.equal(code, 1);
			assert.equal(report.repo, 'Acme/Acme.github.io');
			assert.equal(report.workflow.status, 'success');
			assert.equal(report.verified, false);
			assert.equal(report.checks[1].reason, 'HTTP 404');
			assert.doesNotMatch(stdout, /private response body/);
			return true;
		}
	);
	const custom = JSON.parse(
		(await pages('--url', 'https://manual.example.org/docs', '--json')).stdout
	);
	assert.equal(custom.workflow, undefined);
	assert.equal(custom.verified, true);
});
