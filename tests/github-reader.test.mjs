import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { compile } from 'svelte/compiler';
import { githubOptions, publicUrl } from '../src/lib/import-source.js';
import { githubFiles, githubSource, readerLink, readerSource } from '../src/website/try-github.js';
import { importCommand } from '../src/website/import-command.js';
import { readerSession } from '../src/website/try-session.js';

const website = (name) =>
	readFileSync(new globalThis.URL('../src/website/' + name, import.meta.url), 'utf8');
const css = website('try-reader.css');
const script = website('try-reader.js');
const project = 'owner/project';
const repo = 'https://github.com/' + project;
const raw = 'https://raw.githubusercontent.com/' + project;
const api = 'https://api.github.com/repos/' + project;
const commit = 'a'.repeat(40);
const folder = 'b'.repeat(40);
const pinned = repo + '/blob/' + commit + '/docs/First%20Steps.markdown';
const origin = 'https://example.org/mark-static/';
const markdown = '# Guide\n\n## Résumé\n\nRead this section.';
const entry = {
	type: 'blob',
	mode: '100644',
	path: 'First Steps.markdown',
	size: new globalThis.Blob([markdown]).size
};
const tree = (...tree) => globalThis.Response.json({ tree });

function repository() {
	const calls = [];
	async function request(url, options) {
		calls.push(url);
		assert.equal(options.credentials, 'omit');
		assert.equal(options.referrerPolicy, 'no-referrer');
		assert.equal(options.redirect, 'error');
		assert.deepEqual(Object.keys(options.headers), ['Accept']);
		if (url === api + '/commits/main') return new globalThis.Response(commit);
		if (url === api + '/git/trees/' + commit)
			return tree({ type: 'tree', path: 'docs', mode: '040000', sha: folder });
		if (url === api + '/git/trees/' + folder) return tree(entry, { ...entry, path: 'Other.md' });
		assert.equal(url, raw + '/' + commit + '/docs/First%20Steps.markdown');
		return new globalThis.Response(markdown);
	}
	const open = (github) =>
		readerSession(css, script, (url) => githubFiles(url, request))({ github });
	return { calls, open };
}

test('sharing keeps the public file and heading pinned while refresh keeps the original ref', async () => {
	const { calls, open } = repository();
	const input = raw + '/refs/heads/main/docs/First%20Steps.markdown?raw=true#r%C3%A9sum%C3%A9';
	const preview = await open(input);
	assert.equal(preview.error, undefined);
	assert.equal(preview.pages, 1);
	assert.deepEqual(preview.origin, {
		url: repo + '/blob/main/docs/First%20Steps.markdown#r%C3%A9sum%C3%A9',
		pinned,
		file: 'docs/First Steps.markdown',
		commit,
		heading: 'résumé'
	});
	assert.deepEqual(githubSource(preview.origin.url), githubSource(input));
	assert.equal(
		importCommand(input).command.split(' ')[3],
		repo + '/blob/main/docs/First%20Steps.markdown'
	);
	const link = readerLink(
		{ ...preview.origin, localText: 'private' },
		'https://user:password@example.org/mark-static/?token=secret#try-files'
	);
	assert.equal(link, origin + '#read=' + pinned + '&heading=r%C3%A9sum%C3%A9');
	const shared = readerSource(new globalThis.URL(link).hash);
	assert.deepEqual(shared, {
		...preview.origin,
		project,
		url: pinned + '#r%C3%A9sum%C3%A9'
	});
	const reader = await open(shared.pinned);
	assert.equal(reader.error, undefined);
	assert.equal(reader.pages, 1);
	const html = await reader.preview.text();
	assert.match(html, /id="page-First~20Steps.markdown-résumé"/);
	assert.doesNotMatch(html, /Other\.md|token=secret/);
	const fetchFile = [
		api + '/git/trees/' + commit,
		api + '/git/trees/' + folder,
		raw + '/' + commit + '/docs/First%20Steps.markdown'
	];
	assert.deepEqual(calls, [api + '/commits/main', ...fetchFile, ...fetchFile]);
});

test('preview variations generate only literal, CLI-compatible import commands', () => {
	for (const source of [
		raw + '/main/README.md',
		raw + '/refs/heads/main/README.md?raw=1#install',
		repo + '/raw/main/README.md',
		repo + '/blob/main/README.md?plain=1&short_path=abc1234#install',
		repo + '/blob/main/README.md?raw=true',
		repo + '/blob/main/README.md#install'
	]) {
		const { command, github } = importCommand(source);
		assert.equal(github, true, source);
		const url = command.split(' ')[3];
		assert.equal(url, repo + '/blob/main/README.md');
		assert.ok(publicUrl(url));
		assert.deepEqual(githubOptions(new globalThis.URL(url)), {
			project,
			ref: 'main',
			file: 'README.md'
		});
		assert.equal(command, importCommand(url).command);
	}
	assert.equal(githubSource(raw + '/refs/tags/v1/README.md').ref, 'v1');
});

test('unsafe source spellings are rejected before a lookup or command is offered', async () => {
	let requests = 0;
	for (const address of [
		'http://github.com/owner/project/blob/main/file.md',
		'https://name:secret@github.com/owner/project/blob/main/file.md',
		'https://github.com:443/owner/project/blob/main/file.md',
		raw + '/main/docs/../file.md',
		raw + '/main/%2E%2e/file.md',
		raw + '/main/file.md?token=private',
		...[
			'../file.md',
			'docs//file.md',
			'docs%2Ffile.md',
			'%5cfile.md',
			'%2520file.md',
			'file.md/',
			'node_modules/file.md',
			'drafts/file.md',
			'.hidden/file.md',
			'CLAUDE.md',
			'draft.md',
			'file.mdx',
			'file.md?raw=1&token=secret',
			'file.md?plain=$(pwd)',
			'file.md#hidden%0A',
			'file.md#%zz',
			'file.md#x&token=y',
			'file.md#<img>',
			'file;touch.md',
			'$(pwd).md',
			'x%0aevil.md'
		].map((path) => repo + '/blob/main/' + path)
	]) {
		await assert.rejects(
			githubFiles(address, () => requests++),
			undefined,
			address
		);
		assert.ok(importCommand(address).error, address);
	}
	assert.equal(requests, 0);
});

test('only canonical pinned single-file links can start a reader', () => {
	assert.equal(readerSource('#try-files'), undefined);
	const source = readerSource('#read=' + pinned);
	assert.equal(readerLink(source, origin), origin + '#read=' + pinned);
	assert.equal(githubSource(pinned + '#@scope/pkg').heading, '@scope/pkg');
	assert.equal(readerSource('#read=' + pinned + '&heading=%40scope%2Fpkg').heading, '@scope/pkg');
	for (const value of [
		'',
		repo,
		repo + '/tree/' + commit + '/docs',
		pinned.replace(commit, 'main'),
		pinned.replace(commit, commit.slice(0, 7)),
		pinned.replace('github.com', 'github.com.example.org'),
		pinned.replace('github.com', 'user:secret@github.com'),
		raw + '/' + commit + '/docs/First%20Steps.markdown',
		pinned + '?raw=true',
		pinned + '?token=secret',
		pinned + '#heading',
		pinned + '&heading=one&heading=two',
		pinned + '&source=local',
		pinned + '&heading=%FF',
		pinned + '&heading=https%3A%2F%2Fexample.org',
		pinned + '&heading=%3Cscript%3E',
		pinned.replace('/docs/', '/drafts/'),
		pinned.replace('/docs/', '/a/../'),
		'file:///tmp/README.md'
	]) {
		const invalid = readerSource('#read=' + value);
		assert.ok(invalid.error, value);
		assert.equal(invalid.pinned, undefined);
		assert.throws(() => readerLink({ ...source, pinned: value }, origin));
	}
	assert.throws(() => readerLink({ ...source, commit: folder }, origin));
	assert.throws(() => readerLink({ ...source, file: 'different.md' }, origin));
	assert.throws(() => readerLink({ ...source, heading: 'x&token=private' }, origin));
});

test('a repository or folder cannot become shareable even if it has only one page', async () => {
	for (const input of [repo, repo + '/tree/main/docs']) {
		const remote = await githubFiles(input, async (url) => {
			if (url.includes('/commits/')) return new globalThis.Response(commit);
			if (url.endsWith('?recursive=1')) return tree(entry);
			return tree({ type: 'tree', path: 'docs', mode: '040000', sha: folder });
		});
		assert.equal(remote.files.length, 1);
		assert.equal(remote.source.url, input);
		assert.equal(remote.source.pinned, undefined);
		assert.throws(() => readerLink(remote.source, origin));
	}
});

test('pinned readers still enforce GitHub limits, regular files and document visibility', async () => {
	for (const status of [403, 429])
		await assert.rejects(
			githubFiles(pinned, async () => new globalThis.Response(null, { status })),
			/GitHub request limit/
		);
	const address = repo + '/blob/' + commit + '/First%20Steps.markdown';
	for (const mode of ['120000', '100755'])
		await assert.rejects(
			githubFiles(address, async () => tree({ ...entry, mode })),
			/No supported/
		);
	const hidden = '---\nprivate: true\n---\n# Hidden';
	const result = await readerSession(css, script, (input) =>
		githubFiles(input, async (url) =>
			url.startsWith(api)
				? tree({ ...entry, size: hidden.length })
				: new globalThis.Response(hidden)
		)
	)({ github: address });
	assert.match(result.error, /No readable public Markdown/);
	assert.equal(result.preview, undefined);
});

test('the sandbox scrolls to the generated heading ID, follows links and reports a missing heading', () => {
	const target = { offsetTop: 140, focus() {} };
	const page = {
		id: 'page-First~20Steps.markdown',
		querySelectorAll: () => [],
		getAttribute: () => 'Guide',
		contains: (node) => node === target,
		focus() {}
	};
	const element = { addEventListener() {} };
	const link = { removeAttribute() {}, setAttribute() {} };
	const content = { querySelectorAll: () => [page] };
	const notice = {};
	const elements = {
		'#content': content,
		'#missing-bookmark': notice,
		nav: { querySelectorAll: () => [link], scrollTo() {} },
		dialog: { querySelector: () => ({}) },
		input: element,
		'.skip': element
	};
	const document = {
		...element,
		body: { classList: { add: (value) => assert.equal(value, 'reader') } },
		querySelector: (key) => elements[key],
		getElementById: (id) => (id === page.id + '-résumé' ? target : null)
	};
	const window = {
		location: { hash: '#read=r%C3%A9sum%C3%A9' },
		addEventListener(type, handler) {
			this[type] = handler;
		}
	};
	runInNewContext(script, { document, window });
	assert.equal(content.scrollTop, 124);
	window.location.hash = '#read=missing';
	window.hashchange();
	assert.equal(content.scrollTop, 0);
	assert.equal(notice.hidden, false);
	window.location.hash = '#' + page.id + '-r%C3%A9sum%C3%A9';
	window.hashchange();
	assert.equal(content.scrollTop, 124);
	assert.equal(notice.hidden, true);
});

test('the homepage and reader compile for prerendering and client hydration', () => {
	for (const filename of ['Home.svelte', 'ReaderLink.svelte'])
		for (const generate of ['server', 'client'])
			assert.deepEqual(compile(website(filename), { filename, generate }).warnings, []);
});

const blob = (path, body = '') => ({
	path,
	type: 'blob',
	mode: '100644',
	size: new globalThis.Blob([body]).size
});
const directory = (path, sha) => ({ path, sha, type: 'tree', mode: '040000' });
const assets = 'c'.repeat(40);
const docs = 'd'.repeat(40);

function fixture(trees, contents) {
	const calls = [];
	async function request(url, options) {
		calls.push({ url, options });
		if (url.startsWith(api + '/git/trees/')) {
			const entries = trees[url.slice((api + '/git/trees/').length)];
			if (entries) return tree(...entries);
		}
		if (url.startsWith(raw + '/' + commit + '/')) {
			const path = decodeURIComponent(url.slice((raw + '/' + commit + '/').length));
			if (Object.hasOwn(contents, path)) return new globalThis.Response(contents[path]);
		}
		return new globalThis.Response(null, { status: 403 });
	}
	const read = readerSession('', '', (url) => githubFiles(url, request));
	function urls() {
		for (const { options } of calls) {
			assert.equal(options.credentials, 'omit');
			assert.equal(options.redirect, 'error');
			assert.equal(options.referrerPolicy, 'no-referrer');
			assert.deepEqual(Object.keys(options.headers), ['Accept']);
		}
		return calls.map(({ url }) => url);
	}
	return { read, urls };
}

test('a pinned document embeds verified images once and offers confirmed GitHub links without fetching other pages', async () => {
	const logo = '<svg onload="unsafe()"><script>unsafe()</script><path d="M1 1L2 2Z"/></svg>';
	const body = [
		'# Guide',
		'[License](../LICENSE?token=DO_NOT_SEND) [Contribute](Next%20Steps.md#caf%C3%A9)',
		'[Here](/docs/First%20Steps.markdown#guide) [Assets](../assets/)',
		'![Logo](../assets/a%20b.svg?raw=true) ![Again](/assets/a%20b.svg)',
		'![Pinned](' + raw + '/' + commit + '/assets/a%20b.svg)',
		'![Beside](./logo.svg) [Elsewhere](https://example.org/help)'
	].join('\n\n');
	const { read, urls } = fixture(
		{
			[commit]: [directory('docs', folder), directory('assets', assets), blob('LICENSE')],
			[folder]: [blob(entry.path, body), blob('Next Steps.md'), blob('logo.svg', logo)],
			[assets]: [blob('a b.svg', logo), blob('unused.svg', logo)]
		},
		{ ['docs/' + entry.path]: body, 'docs/logo.svg': logo, 'assets/a b.svg': logo }
	);
	const result = await read({ github: pinned });
	assert.equal(result.error, undefined);
	assert.equal(result.pages, 1);
	assert.equal(result.images, 2);
	assert.equal(result.unavailable, 0);
	assert.equal(result.review.pages[0].externalLinks, 4);
	assert.deepEqual(
		result.githubPaths,
		new Map([
			['LICENSE', 'LICENSE'],
			['assets', 'assets/'],
			['docs/Next Steps.md', 'docs/Next Steps.md']
		])
	);
	const html = await result.preview.text();
	assert.ok(
		html.includes('data-url="' + repo + '/blob/' + commit + '/LICENSE">License ↗</button>')
	);
	assert.ok(
		html.includes('data-url="' + repo + '/blob/' + commit + '/docs/Next%20Steps.md#caf%C3%A9"')
	);
	assert.ok(html.includes('data-url="' + repo + '/tree/' + commit + '/assets"'));
	assert.match(html, /href="#page-First~20Steps.markdown-guide">Here/);
	assert.match(html, /data-url="https:\/\/example.org\/help"/);
	assert.doesNotMatch(
		html,
		/DO_NOT_SEND|raw\.githubusercontent|href="https|<img src=|data-fragment/
	);
	assert.equal(html.match(/data-image="image-0"/g).length, 3);
	const svg = globalThis.atob(html.match(/data:image\/svg\+xml;base64,([^<]+)/)[1]);
	assert.match(svg, /<path /);
	assert.doesNotMatch(svg, /unsafe|script/);
	const requests = urls();
	assert.deepEqual(requests, [
		api + '/git/trees/' + commit,
		api + '/git/trees/' + folder,
		raw + '/' + commit + '/docs/First%20Steps.markdown',
		api + '/git/trees/' + assets,
		raw + '/' + commit + '/assets/a%20b.svg',
		raw + '/' + commit + '/docs/logo.svg'
	]);
	const saved = await read({ save: true });
	assert.deepEqual(saved.githubPaths, result.githubPaths);
	assert.deepEqual(saved.snapshot.map(({ path }) => path).sort(), [
		'project/First Steps.markdown',
		'project/logo.svg',
		'project/repo-root/assets/a b.svg'
	]);
	for (const { path, file } of saved.snapshot)
		if (path.endsWith('.svg')) assert.doesNotMatch(await file.text(), /unsafe|script/);
	const restored = await readerSession('', '', assert.fail)({ saved, files: saved.snapshot });
	assert.deepEqual(restored.manifest, result.manifest);
	assert.deepEqual(restored.githubPaths, result.githubPaths);
	assert.equal(restored.unavailable, 0);
	const { archive } = await read({ archive: true });
	const contents = unzipSync(new Uint8Array(await archive.arrayBuffer()));
	const settings = JSON.parse(strFromU8(contents['mark-static-project.json']));
	assert.doesNotMatch(JSON.stringify(settings), /github|owner|raw=true|DO_NOT_SEND|https:|commit/i);
	assert.equal(settings.imagePaths.length, 3);
	assert.equal(strFromU8(contents['project/' + entry.path]), body);
	const portable = readerSession('', '', assert.fail);
	const reopened = await portable({ files: [{ path: 'reader.zip', file: archive }] });
	assert.equal(reopened.origin, undefined);
	assert.equal(reopened.images, 2);
	assert.deepEqual(reopened.manifest, result.manifest);
	assert.equal((await reopened.preview.text()).match(/data-image="image-0"/g).length, 3);
	assert.equal(reopened.githubPaths, undefined);
	const refreshed = await readerSession(
		'',
		'',
		assert.fail
	)({ files: [{ path: 'reader.zip', file: archive }], refresh: reopened.refresh });
	assert.deepEqual(refreshed.manifest, reopened.manifest);
	const savedPortable = await portable({ save: true });
	assert.equal(
		(
			await readerSession(
				'',
				'',
				assert.fail
			)({ files: savedPortable.snapshot, saved: savedPortable })
		).images,
		2
	);
	const revised = await portable({
		edit: { path: entry.path, text: body + '\n\n![Other](https://other.invalid/assets/a%20b.svg)' }
	});
	assert.equal(revised.images, 2);
	assert.equal(revised.unavailable, reopened.unavailable + 1);
	const again = await portable({ archive: true });
	assert.equal(
		(
			await readerSession(
				'',
				'',
				assert.fail
			)({ files: [{ path: 'reader.zip', file: again.archive }] })
		).images,
		2
	);
	const [[key, path]] = settings.imagePaths;
	for (const imagePaths of [
		[[key, '../out.svg']],
		[[key, entry.path]],
		[[key, 'missing.png']],
		[[key, 'https://other.invalid/a.png']],
		[
			[key, path],
			[key, path]
		],
		[['bad', path]],
		null
	]) {
		contents['mark-static-project.json'] = strToU8(JSON.stringify({ ...settings, imagePaths }));
		const invalid = await readerSession(
			'',
			'',
			assert.fail
		)({ files: [{ path: 'bad.zip', file: new globalThis.Blob([zipSync(contents)]) }] });
		assert.match(invalid.error, /Invalid mark-static project/);
	}
	const live = await read({
		live: true,
		edit: { path: entry.path, text: body + '\n\n![Missing](new.png)' }
	});
	assert.match(await live.preview.text(), /data:image\/svg\+xml/);
	assert.deepEqual(urls(), requests);
});

test('GitHub manual links reuse sibling tree listings, respect local routes and withhold excluded pages', async () => {
	const body = [
		'# Book',
		'[Local](start.md) [Other](../commands/docs/start.md) [Other again](/commands/docs/start.md)',
		'[Reference](/commands/docs/help.html#setup) [Missing](/commands/docs/missing.md)',
		'[Ambiguous](/commands/docs/start.html)',
		'[Hidden](hidden.md) [Still hidden](../book/hidden.md) [Excluded](/book/omit.md)',
		'[Draft](../drafts/example.md) [Instructions](../AGENTS.md) [Symlink](../link.md)',
		'[Outside](../../escape.md) ![Outside](../commands/docs/unused.png)'
	].join('\n\n');
	const contents = {
		'book/index.md': body,
		'book/start.md': '# Getting started',
		'book/hidden.md': '---\nprivate: true\n---\nSECRET',
		'book/omit.md': '# User excluded'
	};
	const { read, urls } = fixture(
		{
			[commit]: [
				directory('book', folder),
				directory('commands', assets),
				directory('drafts', docs),
				blob('AGENTS.md'),
				{ ...blob('link.md'), mode: '120000' }
			],
			[folder + '?recursive=1']: Object.entries(contents).map(([name, text]) =>
				blob(name.slice(5), text)
			),
			[assets]: [directory('docs', docs)],
			[docs]: [blob('start.md'), blob('start.markdown'), blob('help.md'), blob('unused.png')]
		},
		contents
	);
	const result = await read({ github: repo + '/tree/' + commit + '/book', excluded: ['omit.md'] });
	assert.equal(result.error, undefined);
	assert.deepEqual(result.included, ['index.md', 'start.md']);
	assert.deepEqual(
		result.githubPaths,
		new Map([
			['commands/docs/help.html', 'commands/docs/help.md'],
			['commands/docs/start.md', 'commands/docs/start.md']
		])
	);
	assert.equal(result.review.pages[0].externalLinks, 3);
	assert.equal(result.unavailable, 10);
	assert.equal(result.images, 0);
	const html = await result.preview.text();
	assert.match(html, /href="#page-start.md">Local/);
	assert.equal(html.match(/commands\/docs\/start.md"/g).length, 2);
	assert.ok(
		html.includes('data-url="' + repo + '/blob/' + commit + '/commands/docs/help.md#setup"')
	);
	assert.doesNotMatch(
		html,
		/SECRET|User excluded|hidden\.md|omit\.md|AGENTS|link\.md|missing\.md|drafts/
	);
	assert.equal(urls().filter((url) => url.startsWith(api)).length, 4);
	assert.deepEqual(
		urls().filter((url) => url.startsWith(raw)),
		Object.keys(contents).map((path) => raw + '/' + commit + '/' + path)
	);
	const saved = await read({ save: true });
	const restored = await readerSession('', '', assert.fail)({ saved, files: saved.snapshot });
	assert.deepEqual(restored.githubPaths, result.githubPaths);
	assert.equal(restored.unavailable, result.unavailable);
	assert.doesNotMatch(await restored.preview.text(), /hidden\.md|omit\.md/);
});

test('unsafe, unverified and oversized image references never widen a GitHub reader request', async () => {
	const body = [
		'# Guide',
		'[Auth](https://user:DO_NOT_SEND@example.org/) [Token](https://example.org/?access_token=DO_NOT_SEND)',
		'![External](https://example.org/x.png) ![Bad](//example.org/x.png)',
		'![Mutable](' + raw + '/main/x.png) ![Other](' + raw + '2/' + commit + '/x.png)',
		'![Symlink](link.png) ![Executable](run.png) ![Oversized](huge.png) ![Bad size](size.png)',
		'![Bad path](%2e%2e/x.png) ![Unsupported](Other.md) ![Draft](drafts/hidden.png)',
		'![Invalid](bad.png) ![Truncated](cut.png) ![Forbidden](denied.png)',
		'[Rate limited](folder/manual.md) ![Same folder](folder/logo.svg)'
	].join('\n\n');
	const { read, urls } = fixture(
		{
			[commit]: [
				blob('README.md', body),
				blob('Other.md'),
				blob('x.png', 'hidden'),
				{ ...blob('link.png'), mode: '120000' },
				{ ...blob('run.png'), mode: '100755' },
				{ ...blob('huge.png'), size: 8 * 1024 * 1024 + 1 },
				{ ...blob('size.png'), size: -1 },
				blob('bad.png', 'invalid'),
				blob('cut.png', 'truncated'),
				blob('denied.png', 'x'),
				directory('folder', folder),
				directory('drafts', assets)
			]
		},
		{ 'README.md': body, 'bad.png': 'invalid', 'cut.png': 'cut' }
	);
	const result = await read({ github: repo + '/blob/' + commit + '/README.md' });
	assert.equal(result.error, undefined);
	assert.equal(result.images, 0);
	assert.deepEqual(result.references, []);
	assert.equal(result.githubPaths.size, 0);
	assert.equal(result.unavailable, 18);
	const html = await result.preview.text();
	assert.doesNotMatch(html, /DO_NOT_SEND|data-url|data:image|<img /);
	assert.match(html, /Image unavailable · Truncated/);
	assert.deepEqual(urls(), [
		api + '/git/trees/' + commit,
		raw + '/' + commit + '/README.md',
		api + '/git/trees/' + folder,
		raw + '/' + commit + '/bad.png',
		raw + '/' + commit + '/cut.png',
		raw + '/' + commit + '/denied.png'
	]);
});

test('a repository-wide tree supplies pinned links outside the selected manual without extra lookups', async () => {
	const body = [
		'# Manual',
		'[License](../LICENSE-MIT) [Command](/commands/run-internal.md)',
		'[Alias](/docs/index.md#manual) [Setup](../commands/setup.html#intro)',
		'[Skip](/commands/skip.md) ![Other](../commands/demo.png)'
	].join('\n\n');
	const { read, urls } = fixture(
		{
			[commit + '?recursive=1']: [
				blob('docs/index.md', body),
				blob('LICENSE-MIT'),
				blob('commands/run-internal.md'),
				blob('commands/setup.md'),
				blob('commands/demo.png'),
				{ ...blob('commands/skip.md'), mode: '120000' }
			]
		},
		{ 'docs/index.md': body }
	);
	const result = await read({ github: repo + '/tree/' + commit });
	assert.equal(result.error, undefined);
	assert.equal(result.folder, 'docs/');
	assert.deepEqual(result.included, ['docs/index.md']);
	assert.equal(result.images, 0);
	assert.equal(result.unavailable, 2);
	const html = await result.preview.text();
	assert.match(html, /href="#page-index.md-manual">Alias/);
	assert.ok(html.includes('data-url="' + repo + '/blob/' + commit + '/commands/run-internal.md"'));
	assert.ok(html.includes('data-url="' + repo + '/blob/' + commit + '/commands/setup.md#intro"'));
	assert.ok(html.includes('data-url="' + repo + '/blob/' + commit + '/LICENSE-MIT"'));
	assert.doesNotMatch(html, /skip\.md|demo\.png/);
	assert.deepEqual(urls(), [
		api + '/git/trees/' + commit + '?recursive=1',
		raw + '/' + commit + '/docs/index.md'
	]);
	const saved = globalThis.structuredClone(await read({ save: true }));
	const restored = await readerSession('', '', assert.fail)({ saved, files: saved.snapshot });
	assert.deepEqual(restored.githubPaths, result.githubPaths);
	assert.equal(restored.unavailable, 2);
});
