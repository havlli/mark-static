import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { unzipSync } from 'fflate';
import { readerSession } from '../src/website/try-session.js';
import { readReaderProject } from '../src/lib/server/reader-project.js';

const cli = path.resolve(import.meta.dirname, '../scripts/create-site.mjs');
const execute = promisify(execFile);
const filename = 'mark-static-project.json';
const rule = { from: '/old/', to: '/' };
const links = '[A](/old/a#topic) [B](/old/b?token=SECRET)';
const files = [
	['docs/index.md', '# Hello\n\n' + links],
	['docs/ref.md', '# Ref\n\n[Second](/old/a#topic)'],
	['docs/a.md', '# Topic'],
	['docs/b.md', '# B']
];

async function fixture(t) {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mark-static-project-'));
	t.after(() => fs.rm(root, { force: true, recursive: true }));
	const cwd = path.join(root, 'export');
	const file = (name) => path.join(cwd, name);
	const read = readerSession('', '');
	const first = await read({
		files: files.map(([path, text]) => ({ path, file: new globalThis.Blob([text]) }))
	});
	assert.equal(first.review.suggested[0].count, 3);
	await read({ repairs: [rule] });
	const { archive } = await read({ archive: true });
	const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()));
	for (const [name, bytes] of Object.entries(entries)) {
		await fs.mkdir(path.dirname(file(name)), { recursive: true });
		await fs.writeFile(file(name), bytes);
	}
	const run = (cwd, ...args) => execute(process.execPath, [cli, 'import', ...args], { cwd });
	const inspect = async (...args) => JSON.parse((await run(cwd, '--json', ...args)).stdout);
	const settings = JSON.parse(await fs.readFile(file(filename), 'utf8'));
	const save = (metadata) => fs.writeFile(file(filename), JSON.stringify(metadata));
	return { root, cwd, run, file, inspect, settings, save };
}

test('an extracted browser project uses only project/ and reapplies current approvals without prompting', async (t) => {
	const { root, cwd, file, inspect, run, settings } = await fixture(t);
	assert.equal(settings.version, 2);
	assert.match(settings.repairs[0].evidence, /^[a-f0-9]{64}$/);
	assert.doesNotMatch(JSON.stringify(settings), /SECRET|token|Hello/);
	await fs.writeFile(file('internal.md'), '# Not for publication');
	await fs.mkdir(file('docs'));
	await fs.writeFile(file('docs/private.md'), '# Unrelated original folder');
	await fs.writeFile(file('package.json'), JSON.stringify({ name: 'outside' }));
	const plan = await inspect('--dry-run');
	assert.equal(plan.pages, 4);
	assert.equal(plan.config.content.dir, 'project');
	assert.equal(plan.config.site.name, undefined);
	assert.equal(plan.readerProject.prefix, 'docs/');
	assert.deepEqual(plan.readerProject.stale, []);
	assert.equal(plan.readerProject.applied[0].id, plan.appliedRepairs[0].id);
	assert.equal(plan.appliedRepairs[0].occurrences, 3);
	assert.equal(plan.errors.length, 0);
	assert.deepEqual(plan.repairSuggestions, []);
	assert.deepEqual(plan.config.urlPrefixes, { '/old/': '/' });
	await assert.rejects(fs.access(file('markstatic.config.js')), { code: 'ENOENT' });
	const { stdout } = await run(root, 'export', '--guide', '--write');
	assert.match(stdout, /Revalidated 1 reader repair/);
	assert.doesNotMatch(stdout, /--accept-repair|Choose repair numbers/);
	const config = await fs.readFile(path.join(root, 'markstatic.config.js'), 'utf8');
	assert.match(config, /export\/project/);
	assert.match(config, /urlPrefixes/);
	assert.doesNotMatch(config, /SECRET|evidence|readerProject/);
	const direct = await inspect('project');
	assert.equal(direct.readerProject, undefined);
	assert.equal(direct.repairSuggestions[0].setting, 'urlPrefixes');
	assert.equal(direct.config.urlPrefixes, undefined);
	assert.equal(await fs.readFile(path.join(cwd, 'project/index.md'), 'utf8'), files[0][1]);
});

test('same prefix and count with different source occurrences needs fresh review', async (t) => {
	const { cwd, run, file, inspect, settings, save } = await fixture(t);
	await fs.writeFile(file('project/ref.md'), '# Ref');
	await fs.appendFile(file('project/index.md'), '\n\n[Second](/old/a#topic)');
	const plan = await inspect('.', '--guide');
	assert.equal(plan.config.urlPrefixes, undefined);
	assert.equal(plan.repairSuggestions[0].occurrences, 3);
	assert.deepEqual(plan.appliedRepairs, []);
	assert.match(plan.readerProject.stale[0].reason, /differ/);
	const { stdout } = await run(cwd, '--guide');
	assert.match(stdout, /Skipped stale reader repair/);
	assert.match(stdout, /--accept-repair/);
	await save({
		...settings,
		repairs: [{ ...rule, to: '/other/', evidence: settings.repairs[0].evidence }]
	});
	const changed = await inspect();
	assert.equal(changed.config.urlPrefixes, undefined);
	assert.match(changed.readerProject.stale[0].reason, /No matching CLI proposal/);
	const accepted = await inspect('--accept-repair', plan.repairSuggestions[0].id);
	assert.deepEqual(accepted.config.urlPrefixes, { '/old/': '/' });
});

test('legacy exports replay only exact current local proposals and identify the remaining stale rules', async (t) => {
	const { inspect, save, settings } = await fixture(t);
	await save({
		...settings,
		version: 1,
		legacy: [['index.md', 'page-1']],
		repairs: [rule, { from: '/gone/', to: '/' }]
	});
	const plan = await inspect();
	assert.equal(plan.readerProject.version, 1);
	assert.equal(plan.readerProject.legacyBookmarks, 1);
	assert.equal(plan.readerProject.stale[0].from, '/gone/');
	assert.deepEqual(plan.config.urlPrefixes, { '/old/': '/' });
});

test('links already resolved to the reviewed destinations need no new prefix setting', async (t) => {
	const { inspect, save, settings, file } = await fixture(t);
	const native = { from: '/docs/', to: '/' };
	await save({ ...settings, version: 1, repairs: [native] });
	for (const [name, text] of files.slice(0, 2))
		await fs.writeFile(file(name.replace('docs/', 'project/')), text.replaceAll('/old/', '/docs/'));
	const plan = await inspect();
	assert.deepEqual(plan.readerProject.resolved, [{ ...native, occurrences: 3 }]);
	assert.deepEqual(plan.readerProject.stale, []);
	assert.equal(plan.config.urlPrefixes, undefined);
	assert.deepEqual(plan.repairSuggestions, []);
});

test('invalid metadata and symlinks never select another directory, URL, or CLI setting', async (t) => {
	const { cwd, file, save, settings } = await fixture(t);
	for (const bad of [
		{ prefix: '../' },
		{ version: 99 },
		{ extra: true },
		{ legacy: [['../out.md', 'page-2']] },
		{ legacy: [['unknown.md', 'page-1']] },
		{
			legacy: [
				['a.md', 'page-1'],
				['b.md', 'page-1']
			]
		},
		{ repairs: [rule] },
		{ repairs: [{ ...rule, evidence: 'unverified' }] },
		{ repairs: [...settings.repairs, ...settings.repairs] },
		{ repairs: [{ ...settings.repairs[0], from: '/%2e/' }] },
		{ repairs: [{ ...settings.repairs[0], to: 'https://example.org/' }] },
		{ repairs: [{ ...settings.repairs[0], setting: 'externalLinks' }] },
		{ version: 1 },
		{ prefix: 'z'.repeat(512 * 1024) }
	]) {
		await save({ ...settings, ...bad });
		assert.throws(() => readReaderProject(cwd), /Invalid mark-static project/);
	}
	await save(settings);
	await fs.rename(file(filename), file('settings'));
	await fs.symlink(file('settings'), file(filename));
	assert.throws(() => readReaderProject(cwd), /Invalid mark-static project/);
	await fs.unlink(file(filename));
	await save(settings);
	await fs.rename(file('project'), file('other'));
	await fs.symlink(file('other'), file('project'));
	assert.throws(() => readReaderProject(cwd), /without symlinks/);
});

test('pinned GitHub images stay local in a CLI import without rewriting the Markdown or storing the URL', async (t) => {
	const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'mark-reader-image-'));
	t.after(() => fs.rm(cwd, { force: true, recursive: true }));
	const commit = 'a'.repeat(40);
	const url = 'https://github.com/acme/manual/blob/' + commit + '/docs/install.md';
	const raw = 'https://raw.githubusercontent.com/acme/manual/' + commit;
	const markdown =
		'# Guide\n\n![A](../assets/logo.svg?raw=true) ![B](/assets/logo.svg) ![C](' +
		raw +
		'/assets/logo.svg)';
	const read = readerSession('', '', async () => ({
		files: [{ path: 'project/install.md', file: new globalThis.Blob([markdown]) }],
		source: { url, pinned: url, file: 'docs/install.md', commit },
		explicit: true,
		prefix: '',
		repository: {
			async image() {
				return new globalThis.TextEncoder().encode(
					'<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1L2 2Z"/></svg>'
				);
			}
		}
	}));
	assert.equal((await read({ github: url })).images, 1);
	const { archive } = await read({ archive: true });
	const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()));
	for (const [name, bytes] of Object.entries(entries)) {
		await fs.mkdir(path.dirname(path.join(cwd, name)), { recursive: true });
		await fs.writeFile(path.join(cwd, name), bytes);
	}
	const plan = JSON.parse(
		(await execute(process.execPath, [cli, 'import', '--json', '--write'], { cwd })).stdout
	);
	assert.deepEqual(plan.errors, []);
	assert.equal(plan.config.readerImages.length, 3);
	const config = await fs.readFile(path.join(cwd, 'markstatic.config.js'), 'utf8');
	assert.doesNotMatch(config, /raw=true|githubusercontent|acme\/manual/);
	await execute(process.execPath, [cli, 'check'], { cwd });
	assert.equal(await fs.readFile(path.join(cwd, 'project/install.md'), 'utf8'), markdown);
	const image = path.join(cwd, 'project/repo-root/assets/logo.svg');
	await fs.rename(image, path.join(cwd, 'hidden.svg'));
	await fs.symlink(path.join(cwd, 'hidden.svg'), image);
	assert.throws(() => readReaderProject(cwd), /Invalid mark-static project/);
	await assert.rejects(execute(process.execPath, [cli, 'check'], { cwd }), /Invalid readerImages/);
});

test('checkout trials compare the extracted manual with the same reader approvals on both sides', async (t) => {
	const { file, inspect } = await fixture(t);
	const text = '# Introduction\n\n![Example](../media/example.png)';
	await fs.writeFile(file('project/example.md'), text);
	await fs.mkdir(file('upstream/docs'), { recursive: true });
	await fs.mkdir(file('upstream/media'));
	await fs.writeFile(file('upstream/docs/example.md'), text);
	await fs.writeFile(
		file('upstream/media/example.png'),
		new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
	);
	const original = await inspect('--dry-run');
	const withCheckout = await inspect('.', '--repository', 'upstream', '--dry-run');
	assert.equal(original.errors.length, 1);
	assert.deepEqual(withCheckout.guidance.checkoutTrial, { before: 1, after: 0 });
	assert.deepEqual(withCheckout.readerProject.applied, original.readerProject.applied);
	assert.equal(withCheckout.readerProject.applied.length, 1);
	assert.deepEqual(withCheckout.config.siblingMedia.files, ['example.png']);
	assert.equal(withCheckout.config.content.dir, 'project');
	await assert.rejects(fs.access(file('markstatic.config.js')), { code: 'ENOENT' });
});
