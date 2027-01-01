import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const cli = path.resolve(import.meta.dirname, '../scripts/create-site.mjs');
const execute = promisify(execFile);

async function fixture(t, files) {
	const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'mark-static-guides-')));
	t.after(() => fs.rm(root, { recursive: true, force: true }));
	const file = (name) => path.join(root, name);
	for (const [name, body] of Object.entries(files)) {
		await fs.mkdir(path.dirname(file(name)), { recursive: true });
		await fs.writeFile(file(name), body);
	}
	const run = async (...args) =>
		(await execute(process.execPath, [cli, ...args], { cwd: root })).stdout;
	const inspect = async (id, ...args) =>
		JSON.parse(await run('import', '--preset', id, ...args, '--json'));
	const setup = (...args) => run('setup', 'github-pages', ...args);
	return { root, file, run, inspect, setup };
}

test('Pages dry run uses the checkout origin and explains settings, URL and first deployment', async (t) => {
	const { file, setup } = await fixture(t, {
		'package.json': '{"repository":"other/package"}',
		'.git/config': '[remote "origin"]\n  url = git@github.com:Acme/Team-Guide.git\n',
		'docs/index.md': '# Guide',
		'markstatic.config.js': 'throw new Error("never load project code")'
	});
	const dry = await setup('docs', '--dry-run');
	assert.match(dry, /https:\/\/acme\.github\.io\/Team-Guide\//);
	assert.match(dry, /https:\/\/github\.com\/Acme\/Team-Guide\/settings\/pages/);
	assert.match(dry, /select GitHub Actions/);
	assert.match(dry, /custom domains/);
	assert.match(dry, /push .* to main/);
	assert.match(dry, /Team-Guide\/actions\/workflows\/deploy\.yml/);
	assert.doesNotMatch(dry, /other\/package/);
	await assert.rejects(fs.stat(file('.github')), { code: 'ENOENT' });
	const created = await setup('docs', '--repo', 'Other/other.github.io');
	assert.match(created, /Created .*deploy\.yml/);
	assert.match(created, /Expected default URL +https:\/\/other\.github\.io\/\n/);
	const workflow = await fs.readFile(file('.github/workflows/deploy.yml'), 'utf8');
	assert.equal(dry.slice(dry.indexOf('name: Deploy to GitHub Pages')).trim(), workflow.trim());
	assert.doesNotMatch(workflow, /Acme|Other|Expected default URL/);
	const again = await setup('docs');
	assert.match(again, /Already configured/);
	assert.match(again, /acme\.github\.io\/Team-Guide\//);
});

test('Pages keeps --repo informational, flags base mismatches and ignores unsafe metadata', async (t) => {
	const { root, file, run, setup } = await fixture(t, {
		'package.json': '{"repository":{"url":"git+https://github.com/acme/docs.git"}}',
		'temp/config': '[remote "origin"]\nurl = https://github.com/other/symlink.git'
	});
	await fs.symlink(file('temp'), file('.git'), 'junction');
	const dry = await setup('--base', '/manual', '--dry-run');
	assert.match(dry, /acme\.github\.io\/docs\//);
	assert.match(dry, /workflow builds for \/manual/);
	assert.match(dry, /differs from the default Pages path/);
	assert.doesNotMatch(dry, /other\/symlink/);
	await fs.rm(file('package.json'));
	await fs.unlink(file('.git'));
	await fs.rename(file('temp'), file('.git'));
	await fs.writeFile(
		file('.git/config'),
		'[remote "origin"]\nurl = https://secret@github.com/acme/private'
	);
	const unknown = await setup('--dry-run');
	assert.doesNotMatch(unknown, /secret|private/);
	assert.match(unknown, /--repo owner\/name/);
	await assert.rejects(setup('--repo', 'acme/..'), /Expected --repo/);
	await assert.rejects(setup('--repo', 'acme/docs?token=bad'), /Expected --repo/);
	await assert.rejects(
		run('setup', 'netlify', '--repo', 'acme/docs'),
		/only with setup github-pages/
	);
	assert.deepEqual(await fs.readdir(root), ['.git']);
});

test('Docusaurus selects the marked site, reads static navigation and keeps MDX opt-in', async (t) => {
	const { file, inspect, run } = await fixture(t, {
		'docs/unrelated.md': '# Other',
		'website/docusaurus.config.js': 'throw new Error("never run")',
		'website/sidebars.json': '{"manual":["guide","start"]}',
		'website/docs/start.md': '# Start',
		'website/docs/guide.md': '# Guide',
		'website/docs/extra.mdx': '# Extra'
	});
	const plan = await inspect('docusaurus');
	assert.equal(plan.config.content.dir, 'website/docs');
	assert.equal(plan.pages, 2);
	assert.equal(plan.mdxFiles, 1);
	assert.equal(plan.config.staticMdx, undefined);
	assert.equal(plan.config.navigation.source, 'sidebars.json');
	assert.equal(plan.config.navigation.items[0].file, 'guide.md');
	assert.equal(plan.preset.id, 'docusaurus');
	assert.match(plan.preset.advice, /JavaScript sidebars and JSX/);
	assert.equal(
		plan.preset.commands.mdx,
		'npx mark-static import website/docs --preset docusaurus --static-mdx --guide'
	);
	await assert.rejects(fs.stat(file('markstatic.config.js')), { code: 'ENOENT' });
	const saved = await inspect('docusaurus', '--static-mdx', '--write');
	assert.equal(saved.pages, 3);
	assert.equal(saved.config.staticMdx, true);
	assert.equal(saved.preset.commands.mdx, undefined);
	assert.equal(saved.preset.commands.write, undefined);
	assert.doesNotMatch(await fs.readFile(file('markstatic.config.js'), 'utf8'), /preset|npx/);
	assert.match(await run('check'), /Checked 3/);
});

test('MkDocs compares docs_dir against discovered manuals without following config paths', async (t) => {
	const { file, inspect, run } = await fixture(t, {
		'mkdocs.yml': 'docs_dir: ./handbook/\nnav: [setup.md]\nextra: !!python/name:never_execute',
		'docs/index.md': '# Other',
		'handbook/setup.md': '# Setup',
		'private/notes.md': '# Secret'
	});
	const plan = await inspect('mkdocs');
	assert.equal(plan.config.content.dir, 'handbook');
	assert.equal(plan.config.navigation.source, 'mkdocs.yml');
	assert.match(plan.preset.advice, /Python plugins/);
	assert.equal(
		plan.preset.commands.write,
		'npx mark-static import handbook --preset mkdocs --guide --write'
	);
	for (const dir of ['private', '../other', '!ENV [SECRET_VALUE]']) {
		await fs.writeFile(file('mkdocs.yml'), 'docs_dir: ' + dir);
		await assert.rejects(
			run('import', '--preset', 'mkdocs', '--write'),
			/Cannot identify the MkDocs manual/
		);
	}
	await assert.rejects(fs.stat(file('markstatic.config.js')), { code: 'ENOENT' });
	const explicit = await inspect('mkdocs', 'handbook');
	assert.equal(explicit.config.content.dir, 'handbook');
});

test('Starlight lists language choices and provides a concrete command for MDX-only manuals', async (t) => {
	const { file, inspect, run } = await fixture(t, {
		'docs/other.md': '# Other',
		'apps/site/astro.config.mjs': 'throw new Error("never run")',
		'apps/site/src/content/docs/en/index.md': '# Guide',
		'apps/site/src/content/docs/fr/index.mdx': '# Manuel'
	});
	const args = ['import', '--preset', 'starlight'];
	await assert.rejects(run(...args, '--write'), ({ stderr }) => {
		assert.match(stderr, /Choose a Starlight manual/);
		assert.match(stderr, /apps\/site\/src\/content\/docs\/en \(1 Markdown file\)/);
		assert.match(
			stderr,
			/import apps\/site\/src\/content\/docs\/fr --preset starlight --static-mdx --guide/
		);
		return true;
	});
	const fr = 'apps/site/src/content/docs/fr';
	await assert.rejects(
		run(...args, fr, '--write'),
		/import .*\/fr --preset starlight --static-mdx --guide/
	);
	await assert.rejects(fs.stat(file('markstatic.config.js')), { code: 'ENOENT' });
	const output = await run(...args, fr, '--static-mdx');
	assert.match(output, /Astro components/);
	assert.match(output, /npx mark-static build --review/);
	assert.match(output, /npx mark-static preview --review/);
	const manual = await inspect('starlight', fr, '--static-mdx');
	assert.equal(manual.config.content.dir, fr);
	assert.equal(manual.pages, 1);
});

test('preset discovery respects a supplied checkout and skips symlinks and nested checkouts', async (t) => {
	const { file, inspect } = await fixture(t, {
		'docs/index.md': '# Other project',
		'repo/docs/index.md': '# Other manual',
		'repo/src/content/docs/index.md': '# Guide',
		'repo/apps/nested/.git': 'gitdir: ../ignored',
		'repo/apps/nested/src/content/docs/page.md': '# Nested checkout',
		'elsewhere/src/content/docs/index.md': '# Outside'
	});
	await fs.symlink(file('elsewhere'), file('repo/apps/link'), 'junction');
	const manual = await inspect('starlight', '--repository', 'repo');
	assert.equal(manual.config.content.dir, 'repo/src/content/docs');
	assert.equal(manual.repositoryRecovery.path, 'src/content/docs');
	assert.equal(manual.preset.commands.write, undefined);
});

test('GitBook never widens scope to the checkout or treats the summary as an allowlist', async (t) => {
	const { file, inspect, run } = await fixture(t, {
		'SUMMARY.md': '# Summary\n\n- [Intro](README.md)',
		'README.md': '# Welcome',
		'unlisted.md': '# Unlisted',
		'book/SUMMARY.md': '# Book\n\n- [Chapter](chapter.md)',
		'book/chapter.md': '# Chapter'
	});
	await assert.rejects(
		run('import', '--preset', 'gitbook', '--write'),
		/unlisted files[\s\S]*import \. --preset gitbook/
	);
	await assert.rejects(fs.stat(file('markstatic.config.js')), { code: 'ENOENT' });
	const full = await inspect('gitbook', '.');
	assert.equal(full.config.content.dir, '.');
	assert.equal(full.pages, 5);
	await fs.writeFile(file('.gitbook.yaml'), 'root: ./book/');
	const book = await inspect('gitbook');
	assert.equal(book.config.content.dir, 'book');
	assert.deepEqual(book.frameworks, ['GitBook']);
	assert.equal(book.pages, 2);
	assert.match(book.preset.advice, /SUMMARY\.md.*\.gitbook\/assets/);
});

test('preset commands quote unusual manual paths and protect existing configurations', async (t) => {
	const folder = "Team's $(guide)";
	const { file, inspect, run } = await fixture(t, {
		[folder + '/start.md']: '# Start',
		[folder + '/extra.mdx']: '# Extra',
		'markstatic.config.js': 'throw new Error("never load this")'
	});
	const plan = await inspect('docusaurus', folder);
	assert.equal(plan.preset.commands.write, undefined);
	assert.ok(plan.preset.commands.mdx.includes("'Team'\\''s $(guide)'"));
	await assert.rejects(inspect('docusaurus', folder, '--write'), /Refusing to overwrite/);
	await assert.rejects(
		inspect('docusaurus', folder + '/start.md'),
		/Markdown directory with --preset/
	);
	await assert.rejects(
		run('import', '--preset', 'constructor', '--write'),
		/Choose a migration preset/
	);
	assert.equal(
		await fs.readFile(file('markstatic.config.js'), 'utf8'),
		'throw new Error("never load this")'
	);
});
