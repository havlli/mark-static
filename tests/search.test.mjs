import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { compileDocs, createDocsCompiler } from '../scripts/compile-docs.mjs';
import { createReader } from '../src/lib/editions.js';
import { createSearch } from '../src/lib/search.js';

async function fixture(t, files) {
	const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mark-static-search-'));
	t.after(() => fs.rm(rootDir, { recursive: true, force: true }));
	for (const [file, body] of Object.entries(files)) {
		const dest = path.join(rootDir, 'docs', file);
		await fs.mkdir(path.dirname(dest), { recursive: true });
		await fs.writeFile(dest, body);
	}
	return { rootDir, contentDir: 'docs', config: {}, includeDrafts: false };
}

test('exact API definitions beat titles with different casing, examples and prose', async (t) => {
	const options = await fixture(t, {
		'index.md': '# HTTP2\n\n`requestTimeout` and `fastify.listen`',
		'example.md': '# Examples\n\n```js\nfastify.listen({requestTimeout: 10})\n```',
		'server.md': [
			'# Server',
			'## `http2`',
			'## `requestTimeout`',
			'Set the time in milliseconds.',
			'## listen',
			'```js\nfastify.listen({port: 8000})\n```'
		].join('\n\n')
	});
	const { manifest, html } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	for (const q of [
		'requestTimeout',
		'REQUESTTIMEOUT',
		'request timeout',
		'request-timeout',
		' `requestTimeout` '
	]) {
		const matches = search(q);
		assert.equal(matches[0].route, '/content/server#requesttimeout');
		assert.equal(matches[0].heading, 'requestTimeout');
		assert.equal(matches[0].snippet.after, 'Set the time in milliseconds.');
	}
	assert.equal(search('http2')[0].route, '/content/server#http2');
	assert.equal(search('HTTP2')[0].route, '/');
	assert.equal(search('htpt2')[0].route, '/content/server#http2');
	assert.equal(search('HTPT2')[0].route, '/');
	assert.equal(search('fastify.listen')[0].route, '/content/server#listen');
	assert.match(html.get('/content/server'), /id="listen"/);
	assert.deepEqual(
		search('requestTimeout').map((hit) => hit.route),
		['/content/server#requesttimeout', '/#http2', '/content/example#examples']
	);
	assert.equal(search('port: 8000')[0].snippet.match, 'port: 8000');
});

test('ranks whole keywords together in titles and headings before scattered mentions', async (t) => {
	const options = await fixture(t, {
		'index.md': '# FAQ\n\n## Network outage\n\nOur strategy is to reconnect later.',
		'advanced.md': '# Advanced\n\n## A detailed strategy to reconnect safely',
		'client.md': [
			'# Client',
			'## Overview',
			'Examples of strategy reconnect in prose.',
			'## Reconnect strategy {#retry}',
			'## Transactions and pipelines',
			'## AsyncLocalStorage support'
		].join('\n\n'),
		'other.md': '# Other\n\n## Reconnecting strategies\n\n## Transactions\n\n## Pipelines',
		'manual.md': '# Deployment and maintenance'
	});
	const { manifest } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	for (const q of ['strategy reconnect', 'reconnect strategy', 'STRATEGY recon']) {
		const hits = search(q);
		assert.equal(hits[0].route, '/content/client#retry', q);
		assert.equal(hits[0].fuzzy, undefined);
		assert.equal(hits.filter((hit) => hit.entry.title === 'Client').length, 1);
	}
	for (const q of ['pipelines transactions', 'transactions pipelines']) {
		assert.deepEqual(
			search(q).map((hit) => hit.route),
			['/content/client#transactions-and-pipelines']
		);
	}
	assert.equal(search('support asynclocalstorage')[0].heading, 'AsyncLocalStorage support');
	assert.equal(search('storage async support')[0].heading, 'AsyncLocalStorage support');
	assert.equal(search('maintenance deployment')[0].route, '/content/manual');
});

test('prefers local keyword matches and uses the matching prose or code for the excerpt', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Database\n\n## Intro\n\nChange the pool.\n\n## Setup\n\nPool limits per database.',
		'other.md': '# Examples\n\n## Limits\n\nAn example.\n\n```js\nresize(pool, database)\n```',
		'split.md': '# Reference\n\n## Pool\n\n## Database'
	});
	const { manifest } = await compileDocs(options);
	const hits = createSearch(manifest.searchIndex)('database pool');
	assert.deepEqual(
		hits.map((hit) => hit.route),
		['/#setup', '/content/other#limits']
	);
	assert.equal(hits[0].snippet.match, 'database');
	assert.equal(hits[1].snippet.before, 'resize(pool, ');
	assert.equal(hits[1].snippet.match, 'database');
});

test('searches questions with punctuation, quoted names and misspellings', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Reference\n\n## requestTimeout {#timeout}\n\n## onRequest\n\n## Request',
		'guide.md': '# Guide\n\n## Reset all stores\n\nReset every store to its initial state.',
		'faq.md': '# FAQ\n\n## How do I reset all stores?\n\nSee the guide.'
	});
	const { manifest } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	for (const q of [
		'How can I reset all stores?',
		'Where do I reset all stores',
		'reset all stores!'
	]) {
		assert.equal(search(q)[0]?.route, '/content/guide#reset-all-stores', q);
	}
	assert.equal(search('How do I reset all stores?')[0].entry.title, 'FAQ');
	assert.equal(search('What is `requestTimeout`?')[0].route, '/#timeout');
	assert.equal(search('on request')[0].heading, 'onRequest');
	assert.equal(search('on request?')[0].heading, 'onRequest');
	const [corrected] = search('How do I use the reqeustTimeout?');
	assert.equal(corrected?.route, '/#timeout');
	assert.equal(corrected?.fuzzy, true);
	assert.deepEqual(search('Where am I?'), []);
	assert.deepEqual(search('???'), []);
});

test('ranks close prose and specific headings above incidental and repeated mentions', async (t) => {
	const options = await fixture(t, {
		'index.md': '# List\n\nRotate ' + 'the service '.repeat(60) + 'signing keys.',
		'guide.md': '# Guide\n\n## Maintenance\n\nRotate your signing keys safely.',
		'api.md': '# Reference\n\n## Signing keys {#keys}\n\nRotate them once a month.'
	});
	const { manifest } = await compileDocs(options);
	const hits = createSearch(manifest.searchIndex)('how do I rotate my signing keys?');
	assert.deepEqual(
		hits.map((hit) => hit.route),
		['/content/api#keys', '/content/guide#maintenance', '/#list']
	);
	assert.equal(hits[0].snippet.match, 'Rotate');
});

test('chooses a later passage when the words first occur far apart', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Reference\n\nPool settings. ' +
			'Some unrelated prose. '.repeat(24) +
			'Set the pool connection timeout here.'
	});
	const { manifest } = await compileDocs(options);
	const [hit] = createSearch(manifest.searchIndex)('pool timeout');
	assert.equal(hit.snippet.match, 'pool');
	assert.match(hit.snippet.after, /^ connection timeout/);
});

test('weights distinctive words per edition and highlights them in the matching passage', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Help\n\n## Cache settings\n\nRead about eviction.',
		'evict.md': '# Guide\n\n## Eviction settings\n\nRead about cache.',
		'other.md': '# Cache examples\n\nCache settings, cache settings.',
		'usage.md': '# Usage\n\nCache settings',
		'notes.md': '# Notes\n\nCheck cache settings for eviction.'
	});
	const { manifest } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	const hits = search('cache settings eviction');
	assert.equal(hits[0].route, '/content/evict#eviction-settings');
	assert.equal(hits.find((hit) => hit.entry.title === 'Notes').snippet.match, 'eviction');
	search.prepare();
	assert.deepEqual(search('cache settings eviction'), hits);
});

test('matches common word endings and keeps relaxed results within one section', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Tutorial\n\n## Part one\n\nUploading\n\n## Part two\n\nFiles',
		'guide.md': '# Guide\n\n## Sending data\n\nUpload a file with this form.'
	});
	const { manifest } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	const hits = search('How do I upload multiple files?');
	assert.deepEqual(
		hits.map((hit) => hit.route),
		['/content/guide#sending-data']
	);
	assert.ok(hits[0].partial);
	assert.equal(search('upload files')[0].route, '/content/guide#sending-data');
	assert.deepEqual(search('upload missingWord'), []);
	assert.deepEqual(search('upload file 404'), []);
	assert.deepEqual(search('upload file --unsafe'), []);
});

test('keeps English connectors in other locales and inside literal identifiers', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Options\n\n## --with-cache\n\n## Cache\n\n## C++\n\n## C#\n\n## GET /',
		'guide.md': '# Guide\n\n## Configuration\n\nEin Test.'
	});
	const { manifest } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	assert.equal(search('What is --with-cache?')[0].heading, '--with-cache');
	assert.equal(search('C++')[0].heading, 'C++');
	for (const name of ['C++', 'C#', 'GET /']) {
		assert.equal(search('What is ' + name + '?')[0]?.heading, name);
	}
	assert.equal(search('What is configuration?')[0].heading, 'Configuration');
	assert.deepEqual(createSearch(manifest.searchIndex, 'de')('what is configuration?'), []);
});

test('links a matching section title directly and preserves the page URL for an H1', async (t) => {
	const options = await fixture(t, {
		'index.md': '## Config defaults {#defaults}',
		'guide.md': '# Getting started\n\n## Getting started'
	});
	const { manifest } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	assert.equal(search('defaults config')[0].route, '/#defaults');
	assert.equal(search('config defual')[0].route, '/#defaults');
	assert.equal(search('started getting')[0].route, '/content/guide');
});

test('recovers missing, extra, replaced and transposed letters in API names', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Examples\n\n`requestTimeout` in prose.',
		'server.md': [
			'# Server',
			'## requestTimeout {#timeout}',
			'Set the time in milliseconds.',
			'## listen',
			'```js\nfastify.listen({port: 8000})\n```',
			'## --silent'
		].join('\n\n')
	});
	const { manifest } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	for (const q of [
		'reuestTimeout',
		'requestTiimeout',
		'requxstTimeout',
		'requestTiemout',
		'request itmeout',
		'ERQUESTTIMEOUT',
		'reqeust timeout',
		'`reqeust-timeout`',
		'reqeustTiemout'
	]) {
		const hits = search(q);
		assert.deepEqual(
			hits.map((hit) => hit.route),
			['/content/server#timeout', '/#examples'],
			q
		);
		assert.ok(hits.every((hit) => hit.fuzzy));
		assert.equal(hits[0].heading, 'requestTimeout');
		assert.equal(hits[1].snippet.match, 'requestTimeout');
	}
	const [method] = search('fastify.litsen()');
	assert.equal(method.route, '/content/server#listen');
	assert.equal(method.snippet.match, 'fastify.listen');
	assert.equal(search('--sielnt')[0].heading, '--silent');
	assert.equal(search('requestTimeout')[0].fuzzy, undefined);
});

test('corrects an unfinished word without requiring the rest of the suffix', async (t) => {
	const options = await fixture(t, {
		'index.md':
			'# Guide\n\n## Configuration examples\n\n## Configuration\n\n## Module augmentation',
		'other.md': '# Client\n\n## requestTimeout\n\n## Installation'
	});
	const { manifest } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	for (const q of [
		'confgur',
		'cofnig',
		'conxig',
		'connfig',
		'ocnfi',
		'conffiguratio',
		'cofnigurta'
	]) {
		const [hit] = search(q);
		assert.equal(hit?.route, '/#configuration', q);
		assert.equal(hit.fuzzy, true);
	}
	for (const q of ['module augmnet', 'augmnet module', 'moduel augme']) {
		assert.equal(search(q)[0]?.route, '/#module-augmentation', q);
	}
	for (const q of ['reqeustTi', 'reqeust tim', 'tiem req']) {
		assert.equal(search(q)[0]?.route, '/content/other#requesttimeout', q);
	}
	assert.equal(search('config')[0].route, '/#configuration');
	assert.equal(search('config')[0].fuzzy, undefined);
	assert.deepEqual(search('unrelated augmnet'), []);
	assert.deepEqual(search('ocn'), []);
});

test('corrects partial method names, flags and Unicode words with the indexed spelling', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Intro\n\nFor example, client.sendMessage().',
		'methods.md': [
			'# Methods',
			'## sendMessage',
			'```js\nclient.sendMessage()\nclient.sendMessageLater()\n```',
			'## --experimental',
			'## Options',
			'Příklady nastavení.'
		].join('\n\n')
	});
	const { manifest } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	const hits = search('client.snedMes');
	assert.deepEqual(
		hits.map((hit) => hit.route),
		['/content/methods#sendmessage', '/#intro']
	);
	assert.equal(hits[0].snippet.match, 'client.sendMes');
	assert.equal(search('--expreim')[0]?.heading, '--experimental');
	assert.equal(search('přílk')[0]?.snippet.match, 'Příkl');
});

test('corrects words within phrases, metadata, prose and code without dropping other terms', async (t) => {
	const options = await fixture(t, {
		'index.md': '---\ntags: [deployments]\n---\n# Getting started\n\n## Local installation guide',
		'tips.md': [
			'# Tips',
			'## Configuration',
			'Read the installation notes. Enable caching for production.',
			'## Examples',
			'```html\n<button>sendMessage</button>\n```'
		].join('\n\n')
	});
	const { manifest } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	assert.equal(search('geting started')[0].route, '/');
	assert.deepEqual(
		search('instalation guide').map((hit) => hit.route),
		['/#local-installation-guide']
	);
	assert.equal(search('deploymnets')[0].route, '/');
	assert.equal(search('cachign')[0].snippet.match, 'caching');
	assert.equal(search('production cachign')[0].route, '/content/tips#configuration');
	assert.deepEqual(search('unrelated cachign'), []);
	const [example] = search('sendMesage');
	assert.equal(example.route, '/content/tips#examples');
	assert.deepEqual(example.snippet, {
		before: '<button>',
		match: 'sendMessage',
		after: '</button>'
	});
});

test('prefers direct matches, then the closest spellings with one stable result per page', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Introduction\n\nThere is a literal instalation here.',
		'01.local.md': '# Installation\n\n## Installation steps',
		'02.remote.md': '# Remote\n\n## Installation',
		'03.terms.md': '# Insulation'
	});
	const { manifest } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	const direct = search('instalation');
	assert.deepEqual(
		direct.map((hit) => hit.route),
		['/#introduction']
	);
	assert.equal(direct[0].fuzzy, undefined);
	assert.deepEqual(
		search('installatoin').map((hit) => hit.route),
		['/content/local', '/content/remote#installation']
	);
});

test('preserves separators when ranking corrections, even during idle indexing', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Reference\n\n## validatorCompiler',
		'guide.md': '# Guide\n\n## Validator Compiler\n\n`client.sendMessage()`',
		'flags.md': '# Flags\n\n## validator-compiler'
	});
	const { manifest } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	const deadline = { timeRemaining: () => 0 };
	assert.equal(search.prepare(deadline), false);
	assert.equal(search('valdiator compiler')[0].route, '/content/guide#validator-compiler');
	assert.equal(search.prepare(deadline), true);
	assert.equal(search('valdiatorCompiler')[0].route, '/#validatorcompiler');
	assert.equal(search('valdiator-compiler')[0].route, '/content/flags#validator-compiler');
	assert.equal(search('sendMesage')[0].snippet.match, 'sendMessage');
	assert.equal(search('client.sendMesage')[0].snippet.match, 'client.sendMessage');
});

test('limits guesses for short terms, unrelated input, numbers and punctuation', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Git\n\n## HTML\n\n## Options\n\n## 12345\n\n## ' + 'x'.repeat(65)
	});
	const { manifest } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	assert.equal(search('htlm')[0].route, '/#html');
	for (const query of [
		'gti',
		'hmtx',
		'optoinsx',
		'12354',
		'!?/.*',
		'htlm*',
		'z'.repeat(20),
		'x'.repeat(64) + 'y'
	])
		assert.deepEqual(search(query), [], query);
});

test('results link to sanitized Unicode, repeated and named anchors, even on the homepage', async (t) => {
	const options = await fixture(t, {
		'index.md': [
			'# Home',
			'## 日本語\n\nこんにちは',
			'### Options\n\nFirst set',
			'## More\n\n### Options\n\nSecond set',
			'| Error | Description |\n| --- | --- |\n| <a id="err/404">FST_ERR_NOT_FOUND</a> | Unknown page |',
			'<script>hiddenToken()</script>\n\n<!-- invisibleNote -->'
		].join('\n\n')
	});
	const { manifest, html } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	assert.equal(search('こんにちは')[0].route, '/#' + encodeURIComponent('日本語'));
	assert.equal(search('こんちには')[0].route, '/#' + encodeURIComponent('日本語'));
	assert.equal(search('second set')[0].route, '/#options-1');
	assert.equal(search('options').length, 1);
	assert.equal(search('FST_ERR_NOT_FOUND')[0].route, '/#err%2F404');
	assert.equal(search('FST_ERR_NOT_FUOND')[0].route, '/#err%2F404');
	assert.match(html.get('/'), /id="err\/404"/);
	assert.doesNotMatch(JSON.stringify(manifest.searchIndex), /hiddenToken|invisibleNote/);
});

test('preserves metadata, stable order, empty queries and bounded plain text snippets', async (t) => {
	const options = await fixture(t, {
		'Guides/01.intro.md':
			'---\ntags: [deploy]\ndescription: Website hosting\n---\n# Intro\n\n' +
			'Start '.repeat(60) +
			'`<button>` &amp; welcome ' +
			'end '.repeat(60),
		'Guides/02.launch.md': '# Launch\n\nWebsite hosting\n\n## Create\n\nManage files on disk',
		'draft.md': '---\ndraft: true\n---\n# PrivateToken'
	});
	const { manifest } = await compileDocs(options);
	const search = createSearch(manifest.searchIndex);
	for (const q of ['   ', 'guides', 'Website hosting']) {
		assert.deepEqual(
			search(q).map((hit) => hit.entry.title),
			['Intro', 'Launch']
		);
	}
	assert.equal(search('deploy')[0].route, '/content/guides/intro');
	assert.equal(search('launch disk')[0].route, '/content/guides/launch#create');
	assert.deepEqual(search('PrivateToken'), []);
	assert.deepEqual(search('.*[?'), []);
	const { before, match, after } = search('<button>')[0].snippet;
	assert.equal(match, '<button>');
	assert.match(before, /^…/);
	assert.match(after, / & welcome .*…$/);
	assert.ok((before + match + after).length < 180);
});

test('a live edit updates destinations and example text without retaining the old section', async (t) => {
	const options = await fixture(t, { 'index.md': '# Guide\n\n## Before\n\n`oldKey`' });
	const compile = createDocsCompiler(options);
	const file = path.join(options.rootDir, 'docs/index.md');
	const first = createSearch((await compile()).manifest.searchIndex);
	assert.equal(first('oldKye')[0].route, '/#before');
	await fs.writeFile(file, '# Guide\n\n## After\n\n`newKey`');
	const next = createSearch((await compile([file])).manifest.searchIndex);
	assert.equal(first('oldKey')[0].route, '/#before');
	assert.deepEqual(next('oldKey'), []);
	assert.deepEqual(next('oldKye'), []);
	assert.equal(next('newKye')[0].route, '/#after');
	assert.equal(next('newKey')[0].route, '/#after');
});

test('loads one edition at a time, retries failures and preserves the theme index', async (t) => {
	const options = await fixture(t, {
		'index.md': '# Start',
		'de/index.md': '# Anfang\n\n`testWert`'
	});
	const { manifest } = await compileDocs({ ...options, config: { locales: ['en', 'de'] } });
	const data = globalThis.structuredClone(manifest);
	for (const page of data.pages) delete page.searchText;
	data.searchIndex = [];
	for (const edition of data.editions) edition.searchFile = edition.locale + '.json';
	const calls = [];
	const read = createReader(data, 'Docs', async (file) => {
		calls.push(file);
		if (calls.length === 1) throw new Error('Offline');
		const entry = manifest.searchIndex[1];
		return [[entry.route, entry.sections]];
	});
	const de = read(data.pages[1]);
	assert.deepEqual(calls, []);
	await assert.rejects(de.loadSearch(), /Offline/);
	const index = await de.loadSearch();
	assert.equal(await read(data.pages[1]).loadSearch(), index);
	assert.deepEqual(calls, ['de.json', 'de.json']);
	assert.deepEqual(index, [manifest.searchIndex[1]]);
	assert.equal(createSearch(index)('testWert')[0].route, '/content/de#anfang');
	assert.equal(createSearch(index)('testWret')[0].route, '/content/de#anfang');
	assert.deepEqual(createSearch(index)('strat'), []);
});
