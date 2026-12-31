import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';

const run = promisify(execFile);
const packageRoot = path.resolve(import.meta.dirname, '..');
const history = JSON.parse(
	await fs.readFile(path.join(import.meta.dirname, 'scaffold-history.json'), 'utf8')
);
const renderer = JSON.parse(await fs.readFile(path.join(packageRoot, 'package.json'), 'utf8'));
const backupName = '.mark-static-migration';
const metadata = ['package.json', 'pnpm-lock.yaml'];
const scripts = {
	dev: ['vite dev', 'mark-static dev'],
	build: ['vite build', 'mark-static build'],
	preview: ['vite preview', 'mark-static preview'],
	'docs:check': ['node scripts/check-docs.mjs', 'mark-static check'],
	generate: ['node scripts/generate-content.mjs', 'mark-static generate'],
	'check:generated': ['node scripts/check-generated.mjs', 'mark-static check']
};
const digest = (value) => createHash('sha256').update(value).digest('hex');

async function stat(file) {
	return fs.lstat(file).catch((error) => {
		if (error.code !== 'ENOENT') throw error;
	});
}

async function readFile(file) {
	const entry = await stat(file);
	if (!entry) return null;
	if (!entry.isFile()) throw new Error(`Expected a regular file at ${file}`);
	return fs.readFile(file, 'utf8');
}

async function appChanges(root) {
	// These fingerprints cover the npm 0.1.x through 0.4.20 standalone templates.
	// Current scaffolds can also be compared directly to the installed package.
	const files = new Set(['vite.config.js', 'vite-plugin-generate-data.js', 'svelte.config.js']);
	// All supported standalone templates include these application files.
	for (const file of Object.keys(history.files)) {
		if (file.startsWith('src/') || file.startsWith('scripts/')) files.add(file);
	}
	for (const dir of ['src', 'scripts']) {
		for (const item of await fs.readdir(path.join(root, dir), {
			recursive: true,
			withFileTypes: true
		})) {
			if (item.isDirectory()) continue;
			files.add(
				path.relative(root, path.join(item.parentPath, item.name)).split(path.sep).join('/')
			);
		}
	}
	const changes = [];
	for (const file of files) {
		if (file === 'src/custom-theme.css' || file === 'src/lib/generated/content.js') continue;
		const source = await readFile(path.join(root, file));
		if (source === null) {
			if (await stat(path.join(packageRoot, file))) changes.push(file + ' (deleted)');
			continue;
		}
		const normalized = source.replaceAll('\r\n', '\n');
		// Some renderer files were introduced after the earliest supported templates.
		const hashes = history.files[file] ?? history.optionalFiles[file];
		if (hashes?.includes(digest(normalized).slice(0, 20))) continue;
		const current = await readFile(path.join(packageRoot, file));
		if (current?.replaceAll('\r\n', '\n') !== normalized) changes.push(file);
	}
	return changes.sort();
}

export async function inspectScaffold(root) {
	const pkg = JSON.parse((await readFile(path.join(root, 'package.json'))) ?? 'null');
	if (pkg?.markStatic?.mode === 'managed') throw new Error('Already managed by mark-static.');
	const kit = pkg?.devDependencies?.['@sveltejs/kit'] ?? pkg?.dependencies?.['@sveltejs/kit'];
	if (
		!pkg?.private ||
		!kit ||
		!pkg.scripts ||
		!pkg.packageManager?.startsWith('pnpm@') ||
		!(await readFile(path.join(root, 'markstatic.config.js'))) ||
		!(await readFile(path.join(root, 'scripts/generate-content.mjs'))) ||
		!(await readFile(path.join(root, 'src/routes/content/[...slug]/+page.server.js')))
	) {
		throw new Error(
			'No standalone mark-static scaffold detected. Run this command in a generated pnpm project.'
		);
	}
	const changes = await appChanges(root);
	for (const [name, [before]] of Object.entries(scripts)) {
		if (pkg.scripts[name] && pkg.scripts[name] !== before)
			changes.push(`package.json scripts.${name}`);
	}
	return { pkg, kit, changes };
}

export function printScaffold({ kit, changes }) {
	console.log(`Detected a standalone mark-static project (SvelteKit ${kit}).`);
	console.log(
		'Reusing the configured content, site settings, theme, custom CSS and static assets.'
	);
	if (changes.length) {
		console.log(
			'Review these customizations. Standalone app edits stay on disk but the managed renderer does not load them:'
		);
		for (const file of changes) console.log(`  ${file}`);
	}
}

function managedPackage(pkg, dependency) {
	const result = globalThis.structuredClone(pkg);
	result.markStatic = { ...result.markStatic, mode: 'managed', schema: 1 };
	for (const [name, [before, after]] of Object.entries(scripts)) {
		const existing = result.scripts[name];
		if (existing && existing !== before) {
			if (result.scripts['standalone:' + name])
				throw new Error(
					`Cannot save custom script ${name} without overwriting standalone:${name}.`
				);
			result.scripts['standalone:' + name] = existing;
		}
		result.scripts[name] = after;
	}
	// Retain user-added packages, changed version ranges and lint tooling.
	for (const group of [result.dependencies, result.devDependencies]) {
		for (const [name, version] of Object.entries(group ?? {})) {
			if (renderer.dependencies[name] === version || history.dependencies[name] === version)
				delete group[name];
		}
	}
	if (result.dependencies?.['mark-static'] || result.devDependencies?.['mark-static'])
		throw new Error('An existing mark-static dependency needs manual review.');
	result.devDependencies ??= {};
	result.devDependencies['mark-static'] = dependency;
	// Keep formatters and linters out of the rollback snapshot, including
	// generated JS from the previous production build.
	if (result.scripts.lint === 'prettier --check . && eslint .')
		result.scripts.lint = `prettier --check . "!${backupName}/**" && eslint . --ignore-pattern "${backupName}/**"`;
	if (result.scripts.format === 'prettier --write .')
		result.scripts.format = `prettier --write . "!${backupName}/**"`;
	if (result.engines?.node === '>=22.12.0') result.engines.node = renderer.engines.node;
	if (result.pnpm?.overrides?.cookie === '0.7.2') delete result.pnpm.overrides.cookie;
	return result;
}

async function checkModules(root) {
	const modules = await stat(path.join(root, 'node_modules'));
	if (modules && !modules.isDirectory())
		throw new Error('Cannot safely install into a linked node_modules directory.');
}

async function install(root, lockfileFlag) {
	const args = ['install', '--ignore-scripts', '--ignore-workspace', lockfileFlag];
	const runner = process.env.npm_execpath;
	const nodeRunner = runner && /pnpm\.(c?js)$/.test(runner);
	await run(nodeRunner ? process.execPath : 'pnpm', nodeRunner ? [runner, ...args] : args, {
		cwd: root
	}).catch((error) => {
		throw new Error(error.stderr || error.stdout || error.message);
	});
}

async function restore(root, backup, originals, completed) {
	const oldBuild = path.join(backup, 'build');
	const output = path.join(root, 'build');
	const previous = await stat(oldBuild);
	if (previous && !previous.isDirectory()) throw new Error('Invalid build backup.');
	if ((previous || completed) && (await stat(output))) {
		if (
			!(await stat(output)).isDirectory() ||
			(await readFile(path.join(output, '.mark-static-build'))) !== 'mark-static\n'
		)
			throw new Error('Build directory changed. Move it before restoring the original build.');
		await fs.rename(output, path.join(backup, 'managed-build'));
	}
	if (previous) await fs.rename(oldBuild, output);
	for (const name of metadata) {
		const file = path.join(root, name);
		if (originals[name] === null) await fs.rm(file, { force: true });
		else await fs.writeFile(file, originals[name]);
	}
	await fs.rm(path.join(backup, 'managed-build'), { recursive: true, force: true });
	await fs.rm(path.join(backup, 'verified'), { recursive: true, force: true });
	await fs.unlink(path.join(backup, 'state.json'));
	await fs.rm(path.join(backup, '.gitignore'), { force: true });
	if (!(await fs.readdir(backup)).length) await fs.rmdir(backup);
	try {
		await install(
			root,
			originals['pnpm-lock.yaml'] === null ? '--lockfile=false' : '--frozen-lockfile'
		);
	} catch (error) {
		process.exitCode = 1;
		console.warn(
			`Original files restored. Run pnpm install to finish restoring dependencies.\n${error.message}`
		);
	}
}

async function rollback(root, backup) {
	if (!(await stat(backup))?.isDirectory())
		throw new Error('No mark-static migration backup found.');
	const state = JSON.parse(await readFile(path.join(backup, 'state.json')));
	if (!state?.after || !state.originals?.['package.json'])
		throw new Error(
			`Incomplete migration. Review the saved originals in ${backupName}/state.json.`
		);
	if (state.hadBuild && !(await stat(path.join(backup, 'build'))))
		throw new Error('Missing previous build backup. Check the migration directory.');
	if (
		(await fs.readdir(backup)).some((name) => !['.gitignore', 'build', 'state.json'].includes(name))
	)
		throw new Error('Unexpected files in the migration backup. Review them before rolling back.');
	for (const name of metadata) {
		const value = await readFile(path.join(root, name));
		if (digest(value ?? '') !== state.after[name])
			throw new Error(
				`${name} changed after migration. Save your changes and restore the migrated version before rolling back.`
			);
	}
	await checkModules(root);
	await restore(root, backup, state.originals, true);
	console.log('Restored the original standalone project files.');
}

export async function migrate(args) {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			apply: { type: 'boolean' },
			'dry-run': { type: 'boolean' },
			rollback: { type: 'boolean' },
			'accept-customizations': { type: 'boolean' },
			package: { type: 'string' }
		}
	});
	if (
		positionals.length > 1 ||
		[values.apply, values.rollback, values['dry-run']].filter(Boolean).length > 1
	)
		throw new Error('Choose one project and one migration action.');
	const root = await fs.realpath(positionals[0] ?? '.');
	const backup = path.join(root, backupName);
	if (values.rollback) return rollback(root, backup);
	const scaffold = await inspectScaffold(root);
	printScaffold(scaffold);
	if (await stat(backup))
		throw new Error(`Existing backup at ${backup}. Review it before migrating again.`);
	const dependency = values.package
		? 'file:' +
			path
				.relative(root, await fs.realpath(values.package))
				.split(path.sep)
				.join('/')
		: renderer.version;
	const pkg = managedPackage(scaffold.pkg, dependency);
	console.log(
		`Switch the site scripts to mark-static@${dependency}, update pnpm-lock.yaml and verify a production build.`
	);
	console.log(
		`Back up package.json, the lockfile and any previous standalone build in ${backupName}/.`
	);
	const output = path.join(root, 'build');
	const prior = await stat(output);
	if (prior && (!prior.isDirectory() || !(await stat(path.join(output, '_app/version.json')))))
		throw new Error('Unrecognized build directory. Move it before migration.');
	if (!values.apply) {
		console.log(
			'Dry run. No files written. Use --apply to migrate or preview --legacy to try it first.'
		);
		return;
	}
	if (scaffold.changes.length && !values['accept-customizations'])
		throw new Error('Review customized files before using --apply --accept-customizations.');
	await checkModules(root);
	const originals = {};
	for (const name of metadata) originals[name] = await readFile(path.join(root, name));
	await fs.mkdir(backup, { mode: 0o700 });
	await fs.writeFile(path.join(backup, '.gitignore'), '*\n');
	const stateFile = path.join(backup, 'state.json');
	await fs.writeFile(stateFile, JSON.stringify({ originals }), { mode: 0o600 });
	try {
		await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(pkg, null, '\t') + '\n');
		await install(root, '--no-frozen-lockfile');
		const cliRoot = path.join(root, 'node_modules/mark-static/scripts');
		if (!(await stat(path.join(cliRoot, 'migrate.mjs'))))
			throw new Error(
				'Installed package lacks managed rendering. For an unpublished checkout pass --package /path/to/mark-static.tgz.'
			);
		const verified = path.join(backup, 'verified');
		await run(
			process.execPath,
			[path.join(cliRoot, 'create-site.mjs'), 'build', '--out-dir', verified],
			{ cwd: root }
		);
		if (
			(await readFile(path.join(verified, '.mark-static-build'))) !== 'mark-static\n' ||
			!(await stat(path.join(verified, 'index.html')))?.isFile()
		)
			throw new Error('The renderer did not produce a verified documentation site.');
		const after = {};
		for (const name of metadata)
			after[name] = digest((await readFile(path.join(root, name))) ?? '');
		// Preserve the original snapshot if the process stops while writing the new state.
		await fs.writeFile(
			stateFile + '.tmp',
			JSON.stringify({ originals, after, hadBuild: !!prior }),
			{ mode: 0o600 }
		);
		await fs.rename(stateFile + '.tmp', stateFile);
		if (prior) await fs.rename(output, path.join(backup, 'build'));
		await fs.rename(verified, output);
	} catch (error) {
		await restore(root, backup, originals, false);
		throw new Error(`Migration failed. Original project files restored.\n${error.message}`, {
			cause: error
		});
	}
	console.log('Migration verified. Run pnpm dev or mark-static migrate --rollback.');
}
