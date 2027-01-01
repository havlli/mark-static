import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { runInNewContext } from 'node:vm';
import { unzipSync } from 'fflate';
import { collectSite, deploySite, publish } from '../scripts/publish.mjs';
import { deploymentChecks } from '../src/lib/netlify.js';
import { connectNetlify } from '../src/website/netlify-oauth.js';
import { changes, publishReader, readerDestination } from '../src/website/try-publish.js';

const id = '76543210-0001-4abc-9999-000000000001';
const api = 'https://api.netlify.com/api/v1';
const url = 'https://example-manual.netlify.app/';
const html = '<script src="/_app/immutable/entry/start.test.js"></script><h1>Books</h1>';
const preview = 'https://abc123--example-manual.netlify.app/';
const entries = {
	'index.html': Buffer.from(html),
	'content/install.html': Buffer.from('install'),
	'content/help/Diagram A.png': Buffer.from([255, 0, 128, 58]),
	'favicon.png': Buffer.from('icon'),
	'_app/image.svg': Buffer.from('icon')
};
const token = 'secret-placeholder';
const wait = async () => {};
const ready = { id: 'abc123', site_id: id, state: 'ready', draft: true, deploy_ssl_url: preview };
const response = (value) => globalThis.Response.json(value);
const origin = 'https://manuals.github.io';
const callbackPath = '/mark-static/netlify-callback.html';

function signIn() {
	const popup = {
		location: new globalThis.URL(origin + callbackPath),
		close() {
			this.closed = true;
		}
	};
	const browser = {
		crypto: globalThis.crypto,
		location: new globalThis.URL(origin + '/mark-static/?reader=private#try-files'),
		open(href) {
			this.auth = new globalThis.URL(href);
			return popup;
		},
		addEventListener(type, receive) {
			this[type] = receive;
		},
		removeEventListener(type, receive) {
			assert.equal(receive, this[type]);
			delete this[type];
		},
		setInterval(check) {
			this.check = check;
		},
		clearInterval() {
			delete this.check;
		},
		setTimeout(expire) {
			this.expire = expire;
		},
		clearTimeout() {
			delete this.expire;
		}
	};
	const controller = new globalThis.AbortController();
	const connected = connectNetlify('public-id', callbackPath, {
		browser,
		signal: controller.signal
	});
	const state = browser.auth.searchParams.get('state');
	const send = (fragment, other) =>
		browser.message({
			origin,
			source: popup,
			data: { type: 'mark-static:netlify', fragment },
			...other
		});
	return { browser, popup, connected, controller, state, send };
}

test('Netlify OAuth accepts only the initiating popup at the exact Pages callback and clears the fragment', async () => {
	const { browser, popup, state, connected, send } = signIn();
	assert.equal(browser.auth.origin + browser.auth.pathname, 'https://app.netlify.com/authorize');
	assert.ok(state);
	assert.deepEqual(Object.fromEntries(browser.auth.searchParams), {
		client_id: 'public-id',
		response_type: 'token',
		redirect_uri: origin + callbackPath,
		state
	});
	const spoof = 'state=' + state + '&access_token=other';
	send(spoof, { origin: 'https://unrelated.example' });
	send(spoof, { source: {} });
	popup.location.pathname = '/other/netlify-callback.html';
	send(spoof);
	assert.ok(!popup.closed);

	const callback = await fs.readFile(
		new globalThis.URL('../static/netlify-callback.html', import.meta.url),
		'utf8'
	);
	const script = callback.match(/<script>([\s\S]*?)<\/script>/)[1];
	for (const pathname of ['/other/', '/mark-static/']) {
		popup.location.href = origin + callbackPath + '#access_token=' + token + '&state=' + state;
		const history = {
			replaceState(data, title, path) {
				assert.equal(path, callbackPath);
				popup.location.href = origin + path;
			}
		};
		const opener = {
			location: { pathname },
			postMessage(data, target) {
				assert.equal(popup.location.hash, '');
				assert.equal(target, origin);
				assert.equal(pathname, '/mark-static/');
				browser.message({ origin, source: popup, data });
			}
		};
		runInNewContext(script, { location: popup.location, history, window: { opener } });
		assert.equal(popup.location.hash, '');
	}
	assert.equal(await connected, token);
	assert.ok(popup.closed);
	assert.ok(!browser.message && !browser.check && !browser.expire);
});

test('OAuth rejects replay, malformed credentials and denied access without exposing callback data', async () => {
	const old = signIn();
	old.controller.abort();
	await assert.rejects(old.connected, /cancelled/);
	for (const fragment of [
		'access_token=' + token,
		'state=' + old.state + '&access_token=' + token,
		'state=STATE&state=STATE&access_token=' + token,
		'state=STATE&access_token=first&access_token=' + token,
		'state=STATE&error=access_denied&error_description=' + token,
		'state=STATE&access_token=' + token + '%0A'
	]) {
		const { browser, popup, connected, send, state } = signIn();
		assert.notEqual(state, old.state);
		send(fragment.replaceAll('STATE', state));
		await assert.rejects(connected, (error) => {
			assert.match(error.message, /Netlify/);
			assert.ok(!error.message.includes(token));
			return true;
		});
		assert.ok(popup.closed);
		assert.ok(!browser.message && !browser.check && !browser.expire);
	}
});

test('OAuth fails safely when unavailable, blocked, cancelled or timed out', async () => {
	const browser = { location: { origin }, crypto: globalThis.crypto, open: () => null };
	for (const path of ['https://unrelated.example' + callbackPath, callbackPath + '?x', '/wrong']) {
		await assert.rejects(connectNetlify('id', path, { browser }), /unavailable/);
	}
	await assert.rejects(connectNetlify('', callbackPath, { browser }), /unavailable/);
	await assert.rejects(connectNetlify('id', callbackPath, { browser }), /pop-ups/);
	const cancelled = signIn();
	cancelled.popup.close();
	cancelled.browser.check();
	await assert.rejects(cancelled.connected, /cancelled/);
	const expired = signIn();
	expired.browser.expire();
	await assert.rejects(expired.connected, /timed out/);
	assert.ok(expired.popup.closed);
});

async function fixture(t) {
	const root = await fs.mkdtemp(path.join(tmpdir(), 'publish-'));
	t.after(() => fs.rm(root, { recursive: true, force: true }));
	return root;
}

// Model the API and both public origins separately. A draft can be ready
// without changing production. Only the restore endpoint switches versions.
function netlify({ site = id, live = 'old', intercept } = {}) {
	const calls = [];
	const restores = [];
	const state = { live, calls, restores };
	const request = async (target, options) => {
		calls.push({ target, ...options });
		const override = intercept?.(target, state, options);
		if (override) return override;
		if (target === api + '/sites') {
			state.live = null;
			return response({ id: site });
		}
		if (target === api + '/sites/' + site)
			return response({
				id: site,
				ssl_url: url,
				published_deploy: state.live && { id: state.live, site_id: site }
			});
		if (target === api + '/sites/' + site + '/deploys') {
			const { files } = JSON.parse(options.body);
			return response({
				...ready,
				site_id: site,
				state: 'prepared',
				required: Object.values(files)
			});
		}
		if (target.startsWith(api + '/deploys/abc123/files/')) return response({});
		if (target === api + '/deploys/abc123') return response({ ...ready, site_id: site });
		if (target.endsWith('/restore')) {
			state.live = target.split('/').at(-2);
			restores.push(state.live);
			return response({ id: state.live });
		}
		if (target.startsWith(preview) || (target.startsWith(url) && state.live === ready.id)) {
			const name = decodeURIComponent(new globalThis.URL(target).pathname.slice(1)) || 'index.html';
			const bytes = entries[name] ?? entries[name + '.html'];
			if (bytes) return new globalThis.Response(bytes);
		}
		return new globalThis.Response(null, { status: 404 });
	};
	return { state, request, wait, token };
}

test('creates a draft, uploads requested files once, verifies samples and promotes to the stable URL', async () => {
	const provider = netlify();
	const { calls, restores } = provider.state;
	assert.deepEqual(await deploySite(entries, provider), { site: id, url });
	assert.deepEqual(restores, ['abc123']);
	assert.equal(calls[0].target, api + '/sites');
	assert.equal(calls[0].method, 'POST');
	const upload = calls[1];
	assert.equal(upload.target, api + '/sites/' + id + '/deploys');
	assert.equal(upload.method, 'POST');
	assert.equal(upload.headers['Content-Type'], 'application/json');
	const files = Object.fromEntries(
		Object.entries(entries).map(([name, bytes]) => [
			'/' + name,
			createHash('sha1').update(bytes).digest('hex')
		])
	);
	assert.deepEqual(JSON.parse(upload.body), { draft: true, files });
	const puts = calls.filter((call) => call.method === 'PUT');
	assert.equal(puts.length, new Set(Object.values(files)).size);
	assert.ok(puts.some((call) => call.target.endsWith('/files/content/help/Diagram%20A.png')));
	for (const { target, body, headers } of puts) {
		assert.ok(target.startsWith(api + '/deploys/abc123/files/'));
		assert.equal(headers['Content-Type'], 'application/octet-stream');
		assert.deepEqual(body, entries[decodeURIComponent(target.split('/files/')[1])]);
	}
	const checks = [];
	for (const { target, redirect, credentials, headers } of calls) {
		assert.equal(redirect, 'error');
		assert.equal(credentials, 'omit');
		if (target.startsWith(api + '/')) assert.equal(headers.Authorization, 'Bearer ' + token);
		else {
			assert.equal(headers, undefined);
			checks.push(target);
		}
	}
	assert.deepEqual(
		checks,
		[preview, url].flatMap((base) => [
			base,
			base + 'content/install',
			base + 'content/help/Diagram%20A.png'
		])
	);
	const promotion = calls.findIndex((call) => call.target.endsWith('/restore'));
	assert.equal(calls[promotion].target, api + '/sites/' + id + '/deploys/abc123/restore');
	assert.equal(calls[promotion].method, 'POST');
	assert.ok(calls.findIndex((call) => call.target === checks[2]) < promotion);
	assert.ok(calls.findIndex((call) => call.target === url) > promotion);
});

test('the browser publishes only the reviewed HTML and verification headers, with tokens confined to API requests', async () => {
	const blob = new globalThis.Blob([html]);
	for (const destination of [undefined, { site: id, url }]) {
		const { request, state, wait } = netlify();
		assert.deepEqual(await publishReader(blob, token, destination, { request, wait }), {
			site: id,
			url
		});
		const uploads = state.calls.filter((call) => call.method === 'PUT');
		assert.deepEqual(uploads.map((call) => call.target.split('/files/')[1]).sort(), [
			'_headers',
			'index.html'
		]);
		const contents = (name) =>
			Buffer.from(uploads.find((call) => call.target.endsWith('/' + name)).body).toString();
		assert.equal(contents('index.html'), html);
		assert.match(contents('_headers'), /Access-Control-Allow-Origin: \*/);
		assert.ok(!contents('_headers').includes(token));
		assert.deepEqual(
			state.calls
				.filter((call) => !call.target.startsWith(api))
				.map((call) => [call.target, call.headers]),
			[
				[preview, undefined],
				[url, undefined]
			]
		);
		assert.equal(
			state.calls.some((call) => call.target === api + '/sites'),
			!destination
		);
	}
});

test('a project keeps only public deployment metadata and compares Markdown and image contents', () => {
	const a = 'a'.repeat(64);
	const b = 'b'.repeat(64);
	const manifest = { 'index.md': a, 'old.md': a, 'img/a.png': a, 'old.svg': b, 'stay.md': b };
	const saved = {
		site: id,
		url,
		pages: ['index.md', 'old.md', 'stay.md'],
		manifest,
		deploy: 'old'
	};
	assert.deepEqual(readerDestination({ ...saved, token, blob: html }), saved);
	for (const invalid of [
		{ site: '' },
		{ url: 'https://other.invalid/' },
		{ deploy: undefined },
		{ deploy: '../bad' },
		{ pages: ['missing.md'] },
		{ manifest: { ...manifest, 'index.md': token } },
		{ manifest: { ...manifest, '../private.md': a } },
		{ manifest: { ...manifest, 'private.md': a } }
	])
		assert.equal(readerDestination({ ...saved, ...invalid }), null);
	assert.deepEqual(
		changes(manifest, { 'index.md': b, 'img/a.png': b, 'stay.md': b, 'new.md': a, 'new.jpg': b }),
		{
			added: ['new.md', 'new.jpg'],
			removed: ['old.md', 'old.svg'],
			edited: ['index.md', 'img/a.png']
		}
	);
});

test('a verified project receives the new deployment ID and rejects stale or incomplete records before upload', async () => {
	const blob = new globalThis.Blob([html]);
	const saved = {
		site: id,
		url,
		deploy: 'old',
		pages: ['index.md'],
		manifest: { 'index.md': 'a'.repeat(64) }
	};
	for (const destination of [null, saved]) {
		const provider = netlify();
		const result = await publishReader(blob, token, destination, {
			...provider,
			includeDeploy: true
		});
		assert.deepEqual(result, { site: id, url, deploy: ready.id });
		assert.equal(provider.state.live, result.deploy);
	}
	for (const live of ['newer', null]) {
		const provider = netlify({ live });
		await assert.rejects(
			publishReader(blob, token, saved, { ...provider, includeDeploy: true }),
			/changed since.*No files were uploaded/
		);
		assert.deepEqual(
			provider.state.calls.map(({ method }) => method),
			['GET']
		);
		assert.equal(provider.state.live, live);
	}
	for (const deploy of [null, undefined, '../bad']) {
		const provider = netlify();
		await assert.rejects(
			publishReader(blob, token, { ...saved, deploy }, provider),
			/Cannot verify/
		);
		assert.equal(provider.state.calls.length, 0);
	}
});

test('selection checks only the homepage for a self-contained export and skips redirect stubs', () => {
	const single = {
		'index.html': entries['index.html'],
		'404.html': Buffer.from('missing'),
		'content.html': Buffer.from('index'),
		'favicon.png': entries['favicon.png'],
		'_app/image.svg': entries['_app/image.svg']
	};
	assert.deepEqual(deploymentChecks(single), [{ path: '/', file: 'index.html' }]);
	assert.equal(
		deploymentChecks({
			...single,
			...entries,
			'__data.json': Buffer.from('{}'),
			'content/before.html': Buffer.from('redirect'),
			'content/install/__data.json': Buffer.from('{}')
		})[1].path,
		'/content/install'
	);
});

test('updates tolerate brief CDN lag but never report the temporary draft URL as live', async () => {
	let attempts = 0;
	const provider = netlify({
		intercept(target) {
			if (target === url && !attempts++) return new globalThis.Response('Previous edition');
		}
	});
	assert.deepEqual(await deploySite(entries, { ...provider, site: id }), { site: id, url });
	assert.equal(attempts, 2);
	assert.equal(provider.state.calls[0].target, api + '/sites/' + id);
	assert.deepEqual(provider.state.restores, [ready.id]);
});

test('a failed draft check never changes production, including wrong 200 responses', async () => {
	for (const file of ['', 'content/install', 'content/help/Diagram%20A.png']) {
		const provider = netlify({
			intercept(target) {
				if (target === preview + file) return new globalThis.Response('Not the expected bytes');
			}
		});
		await assert.rejects(deploySite(entries, { ...provider, site: id }), /Could not verify/);
		assert.deepEqual(provider.state.restores, []);
		assert.equal(provider.state.live, 'old');
	}
});

test('failure after promotion restores the previous deploy, including an ambiguous API timeout', async () => {
	for (const failure of ['image', 'timeout']) {
		const provider = netlify({
			intercept(target, state) {
				if (target === url + 'content/help/Diagram%20A.png') return new globalThis.Response(html);
				if (failure === 'timeout' && target.endsWith('/abc123/restore')) {
					state.live = ready.id;
					throw new Error(token);
				}
			}
		});
		await assert.rejects(deploySite(entries, { ...provider, site: id }), (error) => {
			assert.match(error.message, /Restored the previous deployment/);
			assert.doesNotMatch(error.message, /secret-placeholder/);
			return true;
		});
		assert.equal(provider.state.live, 'old');
		assert.equal(provider.state.restores.at(-1), 'old');
	}
});

test('simultaneous changes are not overwritten on promotion or rollback', async () => {
	for (const changedAt of [preview, url]) {
		const provider = netlify({
			intercept(target, state) {
				if (target === changedAt) state.live = 'other';
			}
		});
		await assert.rejects(
			deploySite(entries, { ...provider, site: id }),
			/changed|Could not verify/
		);
		assert.equal(provider.state.live, 'other');
		assert.deepEqual(provider.state.restores, changedAt === url ? ['abc123'] : []);
	}
});

test('rollback verifies a lost restore response and stops if the site address changes', async () => {
	for (const renamed of [false, true]) {
		const provider = netlify({
			intercept(target, state) {
				if (target === url) return new globalThis.Response('wrong');
				if (target.endsWith('/old/restore')) {
					state.live = 'old';
					throw new Error(token);
				}
				if (renamed && target === api + '/sites/' + id && state.live === ready.id)
					return response({
						id,
						ssl_url: 'https://renamed.netlify.app/',
						published_deploy: { id: state.live }
					});
			}
		});
		await assert.rejects(
			deploySite(entries, { ...provider, site: id, expectedDeploy: 'old' }),
			renamed ? /Could not confirm rollback/ : /Restored the previous deployment/
		);
		assert.equal(provider.state.live, renamed ? ready.id : 'old');
	}
});

test('a failed rollback tells the user which deployment to recover without exposing API details', async () => {
	const provider = netlify({
		intercept(target) {
			if (target === url) return new globalThis.Response('bad');
			if (target.endsWith('/old/restore')) return new globalThis.Response(token, { status: 403 });
		}
	});
	await assert.rejects(deploySite(entries, { ...provider, site: id }), (error) => {
		assert.match(error.message, /Could not confirm rollback.*Previous deploy old/);
		assert.doesNotMatch(error.message, /secret-placeholder/);
		return true;
	});
});

test('publication refuses bad destinations, review flags, API errors and unverifiable output', async () => {
	await assert.rejects(publish(['--review']), /Unknown option/);
	await assert.rejects(publish(['--include-drafts']), /Unknown option/);
	await assert.rejects(publish(['--yes', '--dry-run']), /Choose/);
	await assert.rejects(publish(['--site', id, '--zip', 'file.zip']), /without --site/);
	await assert.rejects(publish(['--new', '--zip', 'file.zip']), /without --site/);
	await assert.rejects(publish(['--site', id, '--update']), /Choose/);
	await assert.rejects(publish(['--site', id, '--site', id]), /Choose/);
	await assert.rejects(publish(['--new', '--update']), /Choose/);
	await assert.rejects(deploySite(entries, { site: '../x', token }), /site ID/);
	await assert.rejects(deploySite(entries, { site: id }), /NETLIFY_AUTH_TOKEN/);
	await assert.rejects(
		deploySite(entries, { site: id, ...netlify(), expectedUrl: 'https://renamed.netlify.app/' }),
		/address has changed/
	);
	await assert.rejects(
		deploySite(entries, { site: id, token, request: async () => ({ ok: false, status: 401 }) }),
		/HTTP 401/
	);
	for (const [changes, message] of [
		[{ state: 'error' }, /Deployment failed/],
		[{ skipped: true }, /Deployment failed/],
		[{ draft: false }, /confirm a draft/],
		[{ site_id: 'other' }, /confirm a draft/],
		[{ state: 'prepared', required: ['unknown'] }, /unknown file/],
		[{ deploy_ssl_url: 'https://abc123--wrong.netlify.app/' }, /does not match/],
		[{ deploy_ssl_url: 'https://private.example.org/' }, /valid draft URL/],
		[{ deploy_ssl_url: url }, /valid draft URL/]
	]) {
		const provider = netlify({
			intercept(target) {
				if (target.endsWith('/deploys')) return response({ ...ready, ...changes });
			}
		});
		await assert.rejects(deploySite(entries, { ...provider, site: id }), message);
		assert.deepEqual(provider.state.restores, []);
		assert.ok(provider.state.calls.every(({ target }) => target.startsWith(api + '/')));
	}
});

test('a locked site, missing production metadata or unsafe address stops the update before upload', async () => {
	for (const [changes, message] of [
		[{ published_deploy: { id: 'old', locked: true } }, /locked/],
		[{ published_deploy: undefined }, /identify/],
		[{ ssl_url: 'https://username:secret@manual.netlify.app/' }, /verifiable/],
		[{ ssl_url: 'https://manual.netlify.app/?token=secret' }, /verifiable/]
	]) {
		const provider = netlify({
			intercept() {
				return response({ id, ssl_url: url, published_deploy: { id: 'old' }, ...changes });
			}
		});
		await assert.rejects(deploySite(entries, { ...provider, site: id }), message);
		assert.equal(provider.state.calls.length, 1);
		assert.equal(provider.state.calls[0].method, 'GET');
	}
});

test('CLI remembers only verified sites privately, scopes updates and requires an explicit choice', async (t) => {
	const home = await fixture(t);
	for (const [name, value] of Object.entries({
		HOME: home,
		USERPROFILE: home,
		NETLIFY_AUTH_TOKEN: token
	})) {
		const previous = process.env[name];
		process.env[name] = value;
		t.after(() => {
			if (previous === undefined) delete process.env[name];
			else process.env[name] = previous;
		});
	}
	assert.equal(homedir(), home);
	const log = [];
	t.mock.method(console, 'log', (line) => log.push(line));
	let root = await fixture(t);
	const content = path.join(root, 'docs');
	let homepage = html;
	// Exercise the destination logic repeatedly with a fresh, small build.
	const runSite = async (command, args, options) => {
		assert.equal(command, 'build');
		assert.equal(options.publishing, true);
		assert.equal(process.env.NETLIFY_AUTH_TOKEN, undefined);
		const output = args[args.indexOf('--out-dir') + 1];
		await fs.mkdir(output);
		await fs.writeFile(path.join(output, 'index.html'), homepage);
		await fs.writeFile(
			path.join(output, 'mark-static-search-12345678.json'),
			'[["/",[{"title":"Books"}]]]'
		);
		return { root, content: args.at(-1) === 'other' ? content + '-other' : content };
	};
	const provider = netlify();
	const run = (args, mock = provider) => publish(args, { runSite, request: mock.request, wait });
	const dir = path.join(home, '.mark-static');
	await assert.rejects(run(['--yes', '--update']), /No saved Netlify site/);
	await run(['--new', '--dry-run']);
	assert.equal(provider.state.calls.length, 0);
	assert.deepEqual(await fs.readdir(home), []);
	await run(['--yes']);
	assert.equal(process.env.NETLIFY_AUTH_TOKEN, token);
	assert.ok(log.includes('Source · ' + content));
	assert.ok(log.includes('Selected 1 page'));
	assert.match(log.join('\n'), /new public Netlify site.*\n[\s\S]*Live at .*\n.*--update/);
	const names = await fs.readdir(dir);
	assert.equal(names.length, 1);
	assert.match(names[0], /^netlify-[a-f\d]{64}\.json$/);
	const file = path.join(dir, names[0]);
	const saved = await fs.readFile(file, 'utf8');
	assert.deepEqual(JSON.parse(saved), { site: id, url });
	assert.deepEqual(await fs.readdir(root), []);
	if (process.getuid) {
		assert.equal((await fs.stat(dir)).mode & 0o777, 0o700);
		assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
	}
	const count = provider.state.calls.length;
	await assert.rejects(run(['--yes']), /Choose --update.*--new/);
	await assert.rejects(run(['other', '--update', '--yes']), /No saved Netlify site/);
	const firstProject = root;
	root = await fixture(t);
	await assert.rejects(run(['--update', '--yes']), /No saved Netlify site/);
	root = firstProject;
	await run(['--update', '--dry-run']);
	assert.equal(provider.state.calls.length, count);
	assert.ok(log.some((line) => line.includes(id) && line.includes(url)));
	homepage = html.replace('Books', 'New edition');
	const edited = netlify({
		intercept(target) {
			if (target === preview || target === url) return new globalThis.Response(homepage);
		}
	});
	assert.deepEqual(await run(['docs', '--update', '--yes'], edited), { site: id, url });
	assert.equal(edited.state.calls[0].target, api + '/sites/' + id);
	const put = edited.state.calls.find((call) => call.target.endsWith('/files/index.html'));
	assert.equal(put.body.toString(), homepage);
	const another = '76543210-0001-4abc-9999-000000000002';
	const failed = netlify({ site: another });
	await assert.rejects(run(['--yes', '--new'], failed), /Could not verify/);
	assert.equal(failed.state.calls[0].target, api + '/sites');
	assert.equal(await fs.readFile(file, 'utf8'), saved);
	await fs.writeFile(file, JSON.stringify({ site: id, url: 'https://other.invalid/' }));
	await assert.rejects(run(['--yes', '--update']), /Cannot read/);
	await fs.rm(file);
	const unsafe = path.join(home, 'elsewhere');
	await fs.writeFile(unsafe, saved);
	await fs.symlink(unsafe, file);
	await assert.rejects(run(['--update', '--yes']), /Cannot read/);
	assert.equal(provider.state.calls.length, count);
	await run(['--site', id, '--yes'], edited);
	assert.equal((await fs.lstat(file)).isFile(), true);
	assert.equal(await fs.readFile(unsafe, 'utf8'), saved);
	homepage = html;
	await run(['--new', '--yes'], netlify({ site: another }));
	assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { site: another, url });
	const next = netlify({ site: another });
	await run(['--update', '--yes'], next);
	assert.equal(next.state.calls[0].target, api + '/sites/' + another);
	assert.doesNotMatch(log.join('\n'), /secret-placeholder/);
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
	assert.match(stdout, /Source · .*README\.md/);
	assert.match(stdout, /Selected 1 page\n +\/ · One public page/);
	assert.match(stdout, /Destination · local ZIP .*site\.zip/);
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
	await fs.writeFile(path.join(cwd, 'docs/install.md'), '# Install\n\n![A diagram](diagram.png)');
	await fs.writeFile(path.join(cwd, 'docs/diagram.png'), Buffer.from([137, 80, 78, 71]));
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
	assert.match(stdout, /Selected 2 pages/);
	assert.match(stdout, /\/content\/install · Install/);
	assert.match(stdout, /Would replace the public Netlify site/);
	assert.match(
		stdout,
		/Check draft and live URLs · \/, \/content\/install, \/content\/diagram\.png/
	);
	assert.match(stdout, /index.html/);
	assert.match(stdout, /No files uploaded or saved/);
	assert.doesNotMatch(stdout, /secret|placeholder|Wrote site to/);
	assert.deepEqual((await fs.readdir(cwd)).sort(), ['docs', 'markstatic.config.js']);
});

test('hosted reader preflight requires the exact callback at the public Pages path', async () => {
	const { checkCallback } = await import('../scripts/check-reader-publishing.mjs');
	const { readFile } = await import('node:fs/promises');
	const source = await readFile(
		new globalThis.URL('../static/netlify-callback.html', import.meta.url)
	);
	const base = 'https://owner.github.io/manual';
	const expected = base + '/netlify-callback.html';
	const check = (body, status = 200) =>
		checkCallback(base, {
			request: async (url, options) => {
				assert.equal(url, expected);
				assert.equal(options.credentials, 'omit');
				assert.equal(options.redirect, 'error');
				return new globalThis.Response(body, {
					status,
					headers: { 'Content-Type': 'text/html; charset=utf-8' }
				});
			}
		});
	assert.equal(await check(source), expected);
	await assert.rejects(check('Another site'), /differs/);
	await assert.rejects(check('Missing', 404), /HTTP 404/);
	await assert.rejects(checkCallback('https://user@example.com/'), /HTTPS/);
});

test('publication compares effective repairs and matched bookmarks separately from file edits', async () => {
	const { readerSession } = await import('../src/website/try-session.js');
	const read = readerSession('', '');
	const files = [
		['index.md', '[A](/old/a) [B](/old/b)'],
		['a.md', '# A'],
		['b.md', '# B']
	].map(([path, text]) => ({ path, file: new globalThis.Blob([text]) }));
	const original = await read({ files });
	const first = await read({ repairs: [{ from: '/old/', to: '/' }] });
	const pages = original.included;
	const dest = { site: id, deploy: ready.id, url, pages, manifest: original.manifest };
	const stored = readerDestination({ ...dest, token });
	assert.deepEqual(stored, dest);
	assert.deepEqual(changes(stored.manifest, first.manifest), {
		added: [],
		removed: [],
		edited: [],
		settings: ['Link repairs']
	});
	const legacy = (n) =>
		new globalThis.Blob([
			'<nav aria-label="Pages"><a href="#page-' + n + '">Home<small>index.md</small></a></nav>'
		]);
	const second = await read({ legacy: legacy(1) });
	const third = await read({ legacy: legacy(2) });
	assert.deepEqual(changes(first.manifest, second.manifest).settings, ['Old page bookmarks']);
	assert.deepEqual(changes(third.manifest, second.manifest).settings, ['Old page bookmarks']);
	assert.deepEqual(changes(original.manifest, third.manifest).settings, [
		'Link repairs',
		'Old page bookmarks'
	]);
	const copy = await read({ save: true });
	const reopened = await readerSession('', '')({ files: copy.snapshot, saved: copy });
	assert.deepEqual(changes(third.manifest, reopened.manifest), {
		edited: [],
		added: [],
		removed: []
	});
	const old = Object.fromEntries(pages.map((path) => [path, original.manifest[path]]));
	assert.ok(readerDestination({ ...dest, manifest: old }));
	assert.equal(changes(old, first.manifest).untracked, true);
	for (const bad of [{ ':repairs': token }, { ':unexpected': 'a'.repeat(64) }]) {
		assert.equal(readerDestination({ ...dest, manifest: { ...original.manifest, ...bad } }), null);
	}
});

test('preflight checks the actual homepage OAuth configuration, including disabled builds', async () => {
	const { checkCallback, checkClient } = await import('../scripts/check-reader-publishing.mjs');
	const { publicClientId } = await import('../src/website/netlify-oauth.js');
	const source = await fs.readFile(
		new globalThis.URL('../static/netlify-callback.html', import.meta.url)
	);
	const base = 'https://owner.github.io/manual/';
	const marker = (id) => '<meta name="mark-static-netlify-client" content="' + id + '" />';
	const request = async (target, options) => {
		assert.equal(options.redirect, 'error');
		assert.equal(options.credentials, 'omit');
		assert.ok([base, base + 'netlify-callback.html'].includes(target));
		return new globalThis.Response(target === base ? marker('app-id') : source, {
			headers: { 'content-type': 'text/html' }
		});
	};
	assert.equal(
		await checkCallback(base, { request, clientId: 'app-id' }),
		base + 'netlify-callback.html'
	);
	await assert.rejects(checkCallback(base, { request, clientId: '' }), /configuration differs/);
	assert.doesNotThrow(() => checkClient(marker(''), ''));
	for (const html of ['', marker(''), marker('app-id') + marker('app-id'), marker(token)]) {
		assert.throws(
			() => checkClient(html, 'app-id'),
			(error) => !error.message.includes(token)
		);
	}
	assert.equal(publicClientId('  app-id '), 'app-id');
	for (const invalid of ['nfp_Secret', '<script>', 'x?y', 'id-with\nnewline']) {
		assert.throws(() => publicClientId(invalid), /public OAuth/);
	}
});

test('sign in, publish, reopen and update the same reader while protecting a concurrent release', async () => {
	const { readerSession } = await import('../src/website/try-session.js');
	const read = readerSession('', '');
	const first = await read({
		files: [{ path: 'index.md', file: new globalThis.Blob(['# First']) }]
	});
	let live;
	let generation = 0;
	const uploads = new Map();
	const restores = [];
	let badResponse = false;
	const request = async (target, options) => {
		const deploy = 'rev' + generation;
		const draft = 'https://' + deploy + '--example-manual.netlify.app/';
		if (!target.startsWith(api + '/')) {
			assert.equal(options.headers, undefined);
			assert.equal(options.credentials, 'omit');
			if (target === draft) return new globalThis.Response(uploads.get(deploy));
			if (target === url)
				return new globalThis.Response(badResponse ? 'old CDN version' : uploads.get(live));
			assert.fail('Unexpected verification address');
		}
		assert.equal(options.headers.Authorization, 'Bearer ' + token);
		if (target === api + '/sites') {
			assert.equal(generation, 0);
			return response({ id });
		}
		if (target === api + '/sites/' + id)
			return response({
				id,
				ssl_url: url,
				published_deploy: live ? { id: live, site_id: id } : null
			});
		if (target === api + '/sites/' + id + '/deploys') {
			const body = JSON.parse(options.body);
			assert.equal(body.draft, true);
			assert.deepEqual(Object.keys(body.files).sort(), ['/_headers', '/index.html']);
			generation++;
			return response({
				id: 'rev' + generation,
				site_id: id,
				draft: true,
				state: 'prepared',
				required: Object.values(body.files)
			});
		}
		if (target === api + '/deploys/' + deploy + '/files/index.html') {
			uploads.set(deploy, options.body);
			return response({});
		}
		if (target === api + '/deploys/' + deploy + '/files/_headers') return response({});
		if (target === api + '/deploys/' + deploy)
			return response({
				id: deploy,
				site_id: id,
				draft: true,
				state: 'ready',
				deploy_ssl_url: draft
			});
		if (target.endsWith('/restore')) {
			live = target.split('/').at(-2);
			restores.push(live);
			return response({});
		}
		assert.fail('Unexpected API request');
	};
	async function publishPage(page, destination) {
		const login = signIn();
		login.send('state=' + login.state + '&access_token=' + token);
		const result = await publishReader(page.preview, await login.connected, destination, {
			includeDeploy: true,
			request,
			wait
		});
		assert.equal(result.url, url);
		assert.equal(result.deploy, live);
		assert.deepEqual(uploads.get(live), new Uint8Array(await page.preview.arrayBuffer()));
		return readerDestination({ ...result, pages: page.included, manifest: page.manifest });
	}
	const destination = await publishPage(first, null);
	const saved = globalThis.structuredClone({ ...(await read({ save: true })), destination });
	const open = readerSession('', '');
	const reopened = await open({ files: saved.snapshot, saved });
	assert.deepEqual(reopened.manifest, destination.manifest);
	const edit = await open({ edit: { path: 'index.md', text: '# Updated' } });
	const updated = await publishPage(edit, readerDestination(saved.destination));
	assert.deepEqual(restores, ['rev1', 'rev2']);
	await assert.rejects(publishPage(first, saved.destination), /No files were uploaded/);
	assert.equal(generation, 2);
	badResponse = true;
	await assert.rejects(publishPage(first, updated), /Restored the previous deployment/);
	assert.equal(live, 'rev2');
	assert.deepEqual(restores, ['rev1', 'rev2', 'rev3', 'rev2']);
});
