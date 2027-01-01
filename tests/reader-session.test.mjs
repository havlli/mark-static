import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, unzipSync, strFromU8, strToU8 } from 'fflate';
import { readerSession } from '../src/website/try-session.js';
import { manualCommand } from '../src/website/try-client.js';
import { changes } from '../src/website/try-publish.js';

const file = (path, text) => ({ path, file: new globalThis.Blob([text]) });
const manual = (text = 'Hello', color = 'red') => [
	file('app/README.md', '# App'),
	file('app/docs/index.md', '# Docs\n\n' + text + '\n\n![Logo](img.svg)'),
	file(
		'app/docs/img.svg',
		'<svg xmlns="http://www.w3.org/2000/svg"><path fill="' + color + '" d="M1 1L2 2Z"/></svg>'
	),
	file('app/docs/second.md', '# Page two'),
	file('app/internal/note.md', '# Outside')
];
const session = () => readerSession('', '');
async function openSaved(saved) {
	const read = session();
	const result = await read({ files: saved.snapshot, saved });
	assert.ok(!result.error, result.error);
	return { read, result };
}

test('adding a changelog or nested README never opts sibling notes into the site', async () => {
	for (const extra of ['internal/README.md', 'CHANGELOG.md', 'intro.md']) {
		const read = session();
		const result = await read({
			files: [file('app/README.md', '# Welcome'), file('app/' + extra, '# SECRET')]
		});
		assert.deepEqual(result.included, ['README.md']);
		assert.deepEqual(result.excluded, [extra]);
		assert.doesNotMatch(await result.preview.text(), /SECRET/);
		const selection = await read({ folder: '', excluded: [] });
		assert.equal(selection.pages, 2);
	}
	const docs = await session()({
		files: [file('docs/README.md', '# Hello'), file('docs/first.md', '# Start')]
	});
	assert.equal(docs.pages, 2);
	const guide = await session()({
		files: [
			file('app/README.md', '# Welcome'),
			file('app/guide/index.md', '# Guide'),
			file('app/CHANGELOG.md', '# Changes'),
			file('app/internal/note.md', '# SECRET')
		]
	});
	assert.deepEqual(guide.included, ['guide/index.md']);
	const mixed = await session()({
		files: [
			file('app/README.md', '# Welcome'),
			file('app/CHANGELOG.md', '# Changes'),
			file('app/private.md', '---\nprivate: true\n---\n# Hidden')
		]
	});
	assert.deepEqual(mixed.excluded, ['CHANGELOG.md']);
	assert.equal(mixed.skipped, 1);
});

test('a private README requires a deliberate choice before opening any sibling page', async () => {
	const read = session();
	const result = await read({
		files: [
			file('app/README.md', '---\nprivate: true\n---\n# Hidden'),
			file('app/guide.md', '# Public guide'),
			file('app/internal/note.md', '# SECRET')
		]
	});
	assert.deepEqual(result.choosePages, ['guide.md', 'internal/note.md']);
	assert.equal(result.preview, undefined);
	const selected = await read({ folder: '', confirmed: true, excluded: ['internal/note.md'] });
	assert.deepEqual(selected.included, ['guide.md']);
	assert.doesNotMatch(await selected.preview.text(), /SECRET|Hidden/);
});

test('folder expansion requires selection and never mutates the last review on cancel', async () => {
	const read = session();
	const first = await read({ files: manual() });
	assert.equal(first.folder, 'docs/');
	const wider = await read({ folder: '' });
	assert.ok(wider.choosePages.includes('internal/note.md'));
	assert.deepEqual((await read({ save: true })).snapshot.map((r) => r.path).sort(), [
		'project/img.svg',
		'project/index.md',
		'project/second.md'
	]);
	const selected = await read({ folder: '', confirmed: true, excluded: ['internal/note.md'] });
	assert.equal(selected.pages, 3);
	assert.doesNotMatch(await selected.preview.text(), /Outside/);
});

test('refresh preserves the original folder, detects same-name edits and excludes every new page', async () => {
	const read = session();
	const first = await read({ files: manual() });
	const filtered = await read({ folder: first.folder, excluded: ['docs/second.md'] });
	assert.equal(filtered.images, 1);
	const saved = await read({ save: true });
	assert.equal(saved.baseFolder, 'docs/');
	const restored = await openSaved(saved);
	assert.equal(restored.result.refresh.folder, 'docs/');
	assert.deepEqual(restored.result.manifest, filtered.manifest);
	const files = [...manual('Updated', 'blue'), file('app/docs/extra.md', '# Do not publish')];
	const after = await session()({ files, refresh: restored.result.refresh });
	assert.deepEqual(after.included, ['docs/index.md']);
	assert.deepEqual(after.excluded, ['docs/extra.md', 'docs/second.md']);
	assert.doesNotMatch(await after.preview.text(), /Do not publish|Page two/);
	assert.deepEqual(changes(filtered.manifest, after.manifest), {
		added: [],
		removed: [],
		edited: ['index.md', 'img.svg']
	});
	const missing = await session()({ files: files.slice(2), refresh: restored.result.refresh });
	assert.match(missing.error, /None of the selected pages/);
	assert.match(await restored.result.preview.text(), /Hello/);
});

test('refresh accepts the same manual folder directly and keeps its checkout path and allowlist', async () => {
	const read = session();
	await read({ files: manual() });
	const first = await read({ folder: 'docs/', excluded: ['docs/second.md'] });
	const selected = manual().filter(({ path }) => path.startsWith('app/docs/'));
	const folder = selected.map(({ path, file }) => ({ path: path.slice(4), file }));
	const direct = await session()({ files: folder, refresh: first.refresh });
	assert.deepEqual(direct.included, ['index.md']);
	assert.deepEqual(direct.excluded, ['second.md']);
	assert.deepEqual(direct.manifest, first.manifest);
	assert.equal(direct.refresh.folder, 'docs/');
	const again = await session()({ files: manual(), refresh: direct.refresh });
	assert.deepEqual(again.included, first.included);
	const other = folder.map(({ path, file }) => ({ path: path.replace('docs/', 'other/'), file }));
	const rejected = await session()({ files: other, refresh: first.refresh });
	assert.match(rejected.error, /No readable public Markdown/);
});

test('an edit is transactional, retains frontmatter and survives local save and portable export', async () => {
	const read = session();
	const first = await read({ files: manual() });
	const path = 'docs/index.md';
	const original = await read({ read: path });
	assert.match(original.text, /Hello/);
	const text = '---\ntitle: New name\n---\n# New content';
	const updated = await read({ folder: first.folder, edit: { path, text } });
	assert.equal(updated.edited, true);
	assert.deepEqual((await read({ read: path })).text, text);
	assert.match(await updated.preview.text(), /New content/);
	assert.deepEqual(changes(first.manifest, updated.manifest), {
		added: [],
		edited: ['index.md'],
		removed: ['img.svg']
	});
	const denied = await read({
		folder: first.folder,
		edit: { path, text: '---\nprivate: true\n---\n# Hidden' }
	});
	assert.match(denied.error, /hide a selected page/);
	const huge = await read({ folder: first.folder, edit: { path, text: 'a'.repeat(524289) } });
	assert.match(huge.error, /512 KB/);
	assert.equal((await read({ read: path })).text, text);
	assert.match((await read({ read: 'internal/note.md' })).error, /selected page/);
	const { result } = await openSaved(await read({ save: true }));
	assert.equal(result.edited, true);
	assert.deepEqual(result.manifest, updated.manifest);
	const { archive } = await read({ archive: true });
	const bytes = new Uint8Array(await archive.arrayBuffer());
	const entries = unzipSync(bytes);
	assert.deepEqual(Object.keys(entries).sort(), [
		'mark-static-project.json',
		'project/index.md',
		'project/second.md'
	]);
	assert.equal(strFromU8(entries['project/index.md']), text);
	const portable = await session()({ files: [file('renamed.zip', bytes)] });
	assert.deepEqual(portable.manifest, updated.manifest);
	assert.equal(portable.origin, undefined);
	assert.equal(portable.edited, true);
	assert.deepEqual([...portable.refresh.drafts.keys()], ['index.md']);
	assert.equal(portable.refresh.drafts.get('index.md').base, undefined);
	assert.doesNotMatch(strFromU8(entries['mark-static-project.json']), /Hello|New content/);
});

test('GitHub snapshots refresh explicitly and portable projects contain no provider metadata', async () => {
	const origin = { url: 'https://github.com/user/repo', commit: 'a'.repeat(40) };
	let calls = 0;
	const remote = async (url) => {
		assert.equal(url, origin.url);
		calls++;
		return {
			source: { ...origin, commit: calls === 1 ? origin.commit : 'b'.repeat(40) },
			files: manual(),
			prefix: '',
			label: 'repo'
		};
	};
	const read = readerSession('', '', remote);
	const first = await read({ github: origin.url });
	assert.deepEqual(first.origin, origin);
	const saved = await read({ save: true });
	const { result } = await openSaved(saved);
	assert.deepEqual(result.origin, origin);
	assert.equal(calls, 1);
	const refreshed = await readerSession(
		'',
		'',
		remote
	)({ github: result.origin.url, refresh: result.refresh });
	assert.equal(refreshed.origin.commit, 'b'.repeat(40));
	assert.equal(calls, 2);
	const { archive } = await read({ archive: true });
	const settings = unzipSync(new Uint8Array(await archive.arrayBuffer()))[
		'mark-static-project.json'
	];
	assert.doesNotMatch(strFromU8(settings), /github|commit|origin|deploy|destination/);
});

test('project archives preserve approved repairs and legacy bookmarks and reject unsafe metadata', async () => {
	const read = session();
	const files = [file('manual/README.md', '# Welcome'), file('manual/v2/help.md', '# Help')];
	const repairs = [{ from: '/old/', to: '/v2/' }];
	const legacy = file(
		'previous.html',
		'<nav aria-label="Pages"><a href="#page-5">Welcome<small>README.md</small></a></nav>'
	).file;
	await read({ files });
	const first = await read({ legacy, repairs });
	assert.equal(first.legacy.matched, 1);
	const { archive } = await read({ archive: true });
	const portable = await session()({ files: [{ path: 'project.zip', file: archive }] });
	assert.equal(portable.legacy.matched, 1);
	assert.deepEqual(portable.repairs, repairs);
	const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()));
	for (const bad of [
		{ prefix: '../' },
		{ legacy: [['README.md', 'page-1" bad']] },
		{ repairs: [{ from: '/old/', to: 'https://outside.test/' }] }
	]) {
		entries['mark-static-project.json'] = strToU8(
			JSON.stringify({ version: 1, prefix: '', legacy: [], repairs: [], ...bad })
		);
		const result = await session()({ files: [file('unsafe.zip', zipSync(entries))] });
		assert.match(result.error, /Invalid mark-static project/);
	}
});

test('unsupported sources and oversized manuals have usable, bounded CLI guidance', async () => {
	const result = await session()({
		files: [file('docs/a.mdx', '# One'), file('docs/b.mdx', '# Two')]
	});
	assert.match(result.error, /2 MDX files/);
	const remote = await readerSession('', '', async () => ({
		source: { url: 'https://github.com/x/y/tree/main/src/docs' },
		prefix: 'src/docs/',
		explicit: true,
		files: [file('project/a.mdx', '# One')]
	}))({ github: 'https://github.com/x/y/tree/main/src/docs' });
	assert.equal(remote.cliFolder, 'src/docs/');
	assert.match(remote.error, /1 MDX file/);
	assert.equal(
		manualCommand('docs/guide/', true),
		'npx mark-static import ./docs/guide --static-mdx --guide'
	);
	for (const folder of ['../../', 'docs/$(echo nope)/', 'a;uname/', 'a b/', '/etc/'])
		assert.equal(manualCommand(folder), 'npx mark-static import . --guide');
});

test('ambiguous README selection reveals the whole inventory and flags working notes even in docs/', async () => {
	const files = [file('src/README.md', '# Book')];
	for (let i = 1; i <= 36; i++) files.push(file('src/' + i + '.md', '# Chapter ' + i));
	const only = await session()({ files });
	assert.deepEqual(only.included, ['README.md']);
	assert.equal(only.paths.length, 37);
	const read = session();
	const docs = await read({
		files: [
			file('docs/README.md', '# Public'),
			file('docs/intro.md', '# Begin'),
			file('docs/internal/note.md', '# Team'),
			file('docs/private-list.md', '# Roster'),
			file('docs/data.md', '---\nprivate: true\n---\n# Hidden')
		]
	});
	assert.equal(docs.pages, 2);
	assert.deepEqual(docs.excluded, ['internal/note.md', 'private-list.md']);
	assert.doesNotMatch(await docs.preview.text(), /Team|Roster|Hidden/);
	const all = await read({ confirmed: true });
	assert.deepEqual(all.flagged.sort(), docs.excluded);
	assert.doesNotMatch(await all.preview.text(), /Hidden/);
	const restored = await openSaved(await read({ save: true }));
	assert.deepEqual(restored.result.flagged.sort(), docs.excluded);
});

test('three-way review survives save, keeps unchanged drafts and requires a choice for each divergent page', async () => {
	const read = session();
	await read({ files: manual() });
	await read({ folder: 'docs/', edit: { path: 'docs/index.md', text: '# My local intro' } });
	await read({ folder: 'docs/', edit: { path: 'docs/second.md', text: '# My local second' } });
	const backup = await read({ save: true });
	const { result: first } = await openSaved(backup);
	const incoming = session();
	const files = [...manual('Their intro'), file('app/docs/unexpected.md', '# Unselected')];
	const pending = await incoming({ files, refresh: first.refresh });
	const conflict = pending.comparisons.find((c) => !c.keep);
	assert.equal(conflict.path, 'index.md');
	assert.match(conflict.base, /Hello/);
	assert.match(conflict.incoming, /Their intro/);
	assert.equal(conflict.local, '# My local intro');
	assert.equal(pending.comparisons.find((c) => c.keep).path, 'second.md');
	assert.match((await incoming({ resolve: new Map() })).error, /Choose a version/);
	const result = await incoming({ resolve: new Map([['index.md', 'incoming']]) });
	assert.equal(result.edited, true);
	const html = await result.preview.text();
	assert.match(html, /Their intro/);
	assert.match(html, /My local second/);
	assert.doesNotMatch(html, /Unselected|My local intro/);
	const again = await session()({ files, refresh: result.refresh });
	assert.deepEqual(
		again.comparisons.map((c) => [c.path, c.keep]),
		[['second.md', true]]
	);
	const undo = await openSaved(backup);
	assert.deepEqual(undo.result.manifest, first.manifest);
	const keep = await session();
	await keep({ files, refresh: first.refresh });
	const kept = await keep({ resolve: new Map([['index.md', 'local']]) });
	assert.match(await kept.preview.text(), /My local intro/);
	assert.match(kept.refresh.drafts.get('index.md').base, /Their intro/);
	const next = await session()({ files, refresh: kept.refresh });
	assert.equal(
		next.comparisons.every((c) => c.keep),
		true
	);
});

test('removed drafts require a decision, renamed pages stay excluded, and new visibility rules win', async () => {
	const read = session();
	await read({ files: manual() });
	const before = await read({ folder: 'docs/', edit: { path: 'docs/second.md', text: '# Local' } });
	const files = manual().filter(
		({ path }) => !path.endsWith('second.md') && !path.endsWith('img.svg')
	);
	files.push(file('app/docs/renamed.md', '# Renamed'));
	const pending = session();
	const review = await pending({ files, refresh: before.refresh });
	assert.equal(review.comparisons[0].incoming, null);
	assert.deepEqual(changes(before.manifest, review.manifest).removed.sort(), [
		'img.svg',
		'second.md'
	]);
	assert.deepEqual(review.excluded, ['docs/renamed.md']);
	const kept = await pending({ resolve: new Map([['second.md', 'local']]) });
	assert.equal(kept.pages, 2);
	assert.match(await kept.preview.text(), /Local/);
	assert.doesNotMatch(await kept.preview.text(), /Renamed/);
	const hidden = session();
	const source = await hidden({
		files: [...files, file('app/docs/second.md', '---\nprivate: true\n---\n# Secret')],
		refresh: before.refresh
	});
	assert.equal(source.comparisons[0].blocked, true);
	assert.match(
		(await hidden({ resolve: new Map([['second.md', 'local']]) })).error,
		/Choose a version/
	);
	const accepted = await hidden({ resolve: new Map([['second.md', 'incoming']]) });
	assert.equal(accepted.edited, false);
	assert.doesNotMatch(await accepted.preview.text(), /Local|Secret|Renamed/);
});

test('live editing is noncommittal and discarded edits never leak into a new saved selection', async () => {
	const read = session();
	const start = await read({ files: manual() });
	const edit = { path: 'docs/second.md', text: '# Unsaved\n\n<script>alert(1)</script>' };
	const live = await read({ folder: start.folder, edit, live: true });
	assert.match(live.anchor, /second/);
	assert.match(await live.preview.text(), /Unsaved/);
	assert.doesNotMatch(await live.preview.text(), /alert\(1\)/);
	assert.equal(live.zip, undefined);
	assert.equal((await read({ read: edit.path })).text, '# Page two');
	await read({ folder: start.folder, edit });
	await read({ folder: start.folder, excluded: [edit.path] });
	const narrow = await read({ save: true });
	assert.equal(narrow.originals.size, 0);
	assert.equal(narrow.edited, false);
	assert.equal(
		narrow.snapshot.some(({ path }) => path.endsWith('second.md')),
		false
	);
});

test('reader links resolve static reference IDs and distinct heading spellings but never guess between headings', async () => {
	const result = await session()({
		files: [
			file(
				'docs/index.md',
				'# Hello\n\n[Setting](guide.md#casesensitive) [History](guide.md#history-file-format) [Other](guide.md#ambiguous-name) [Unsafe](guide.md#dynamic)'
			),
			file(
				'docs/guide.md',
				'# Guide\n\n<Reference id="casesensitive" onclick="bad()">Option</Reference>\n\n## `history.file_format`\n\n## ambiguous.name\n\n## ambiguous_name\n\n<Reference id="dynamic" {...props}>Dynamic</Reference>'
			)
		]
	});
	const html = await result.preview.text();
	assert.match(html, /href="#page-guide.md-casesensitive"/);
	assert.match(html, /id="page-guide.md-casesensitive"/);
	assert.match(html, /href="#page-guide.md-historyfile_format"/);
	assert.doesNotMatch(html, /onclick|bad\(\)|href="#page-guide.md-dynamic"/);
	assert.equal(result.unavailable, 2);
});

test('large manuals report bounded counts and pin a safe local checkout when available', async () => {
	const { checkoutCommand } = await import('../src/website/try-client.js');
	const origin = { url: 'https://github.com/org/project/tree/main/docs', commit: 'f'.repeat(40) };
	assert.equal(
		checkoutCommand(origin, 'docs/'),
		'git clone --no-checkout https://github.com/org/project.git mark-static-source && cd mark-static-source && git checkout --detach ' +
			origin.commit +
			' && npx mark-static import ./docs --guide'
	);
	for (const change of [{ commit: '$(whoami)' }, { url: 'https://github.com/org/proj;run' }]) {
		assert.equal(
			checkoutCommand({ ...origin, ...change }, 'docs/'),
			'npx mark-static import ./docs --guide'
		);
	}
	const events = [];
	const files = Array.from({ length: 14 }, (_, i) => file('docs/' + i + '.md', '# Heading ' + i));
	const result = await readerSession('', '', undefined, (event) => events.push(event))({ files });
	assert.equal(result.pages, 14);
	assert.deepEqual(events, [
		{ done: 6, total: 14 },
		{ done: 12, total: 14 },
		{ done: 14, total: 14 }
	]);
});

test('neighboring group lists candidate pages, checks visibility on demand and never adds new files automatically', async () => {
	const read = session();
	const result = await read({
		files: [
			file(
				'app/docs/index.md',
				'# Docs\n\n[A](/commands/a.html) [B](../commands/b.md) [C](/commands/c.md)'
			),
			file('app/commands/a.md', '# Command A'),
			file('app/commands/b.md', '# Command B'),
			file('app/commands/c.md', '---\nprivate: true\n---\n# Hidden command'),
			file('app/notes.md', '# Other notes')
		]
	});
	assert.deepEqual(result.included, ['docs/index.md']);
	const group = result.neighbors.find((g) => g.kind === 'local');
	assert.deepEqual(group.paths, ['commands/a.md', 'commands/b.md', 'commands/c.md']);
	assert.equal(group.count, 3);
	const review = await read({ folder: '', inspectSiblings: group.paths });
	assert.ok(!review.choosePages.includes('commands/c.md'));
	assert.deepEqual(
		(await read({ save: true })).snapshot.map((r) => r.path),
		['project/index.md']
	);
	const accepted = await read({ folder: '', confirmed: true, excluded: ['notes.md'] });
	assert.equal(accepted.pages, 3);
	assert.doesNotMatch(await accepted.preview.text(), /Other notes|Hidden command/);
});

test('only explicit approval can replace stale match evidence after a move, save, refresh or re-export', async () => {
	const read = session();
	const pair = { from: '/old/', to: '/' };
	const original = [
		file('docs/index.md', '# Home\n\n[A](/old/a) [B](/old/b)'),
		file('docs/ref.md', '# Notes'),
		file('docs/a.md', '# A'),
		file('docs/b.md', '# B')
	];
	await read({ files: original });
	const approved = await read({ repairs: [pair] });
	const { archive } = await read({ archive: true });
	const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()));
	const metadata = 'mark-static-project.json';
	const settings = JSON.parse(strFromU8(entries[metadata]));
	const moved = ['# Home\n\n[A](/old/a)', '# Notes\n\n[B](/old/b)'];
	entries['project/index.md'] = strToU8(moved[0]);
	entries['project/ref.md'] = strToU8(moved[1]);
	const reopen = (handle) => handle({ files: [file('manual.zip', zipSync(entries))] });
	function stale(result) {
		assert.equal(result.error, undefined);
		assert.equal(result.review.suggested[0].stale, true);
		assert.deepEqual(result.repairs, []);
		assert.deepEqual(result.review.applied, []);
		assert.equal(result.unavailable, 2);
	}
	const changed = session();
	stale(await reopen(changed));
	stale((await openSaved(await changed({ save: true }))).result);
	const reexport = await changed({ archive: true });
	assert.deepEqual(
		unzipSync(new Uint8Array(await reexport.archive.arrayBuffer()))[metadata],
		entries[metadata]
	);
	const files = [
		file('docs/index.md', moved[0]),
		file('docs/ref.md', moved[1]),
		...original.slice(2)
	];
	stale(await session()({ files, refresh: approved.refresh }));
	assert.equal(
		(await read({ edit: { path: 'index.md', text: moved[0] } })).review.suggested[0].stale,
		true
	);
	stale(await read({ edit: { path: 'ref.md', text: moved[1] } }));
	assert.equal((await changed({ repairs: [pair] })).unavailable, 0);
	const saved = await changed({ save: true });
	assert.notEqual(saved.repairs[0].evidence, settings.repairs[0].evidence);
	assert.deepEqual((await openSaved(saved)).result.repairs, [pair]);
	assert.deepEqual((await changed({ repairs: [] })).review.applied, []);
	settings.repairs[0].evidence = null;
	entries[metadata] = strToU8(JSON.stringify(settings));
	stale(await reopen(session()));
	entries[metadata] = strToU8(JSON.stringify({ ...settings, version: 1, repairs: [pair] }));
	const legacy = session();
	stale(await reopen(legacy));
	assert.equal((await legacy({ save: true })).repairs[0].evidence, null);
	assert.equal((await legacy({ repairs: [pair] })).unavailable, 0);
});

test('selection changes pause an approval even when one valid destination remains', async () => {
	const read = session();
	await read({
		files: [file('index.md', '[A](/old/a) [B](/old/b)'), file('a.md', '# A'), file('b.md', '# B')]
	});
	const pair = { from: '/old/', to: '/' };
	await read({ repairs: [pair] });
	const restricted = await read({ excluded: ['b.md'] });
	assert.equal(restricted.review.applied.length, 0);
	assert.equal(restricted.review.suggested[0].count, 1);
	assert.equal(restricted.review.suggested[0].stale, true);
	await read({ excluded: ['b.md'], repairs: [], discard: pair.from });
	assert.deepEqual((await read({ save: true })).repairs, []);
});
