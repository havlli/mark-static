import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { zipSync } from 'fflate';
import { deploySite, deploymentChecks, isSiteId, netlifyUrl } from '../src/lib/netlify.js';

export { deploySite };

const maxBytes = 100 * 1024 * 1024;

// Only collect the freshly generated site. Never use an existing build/,
// include review output, or follow links to files elsewhere on disk.
export async function collectSite(directory) {
	const entries = Object.create(null);
	let bytes = 0;
	async function visit(dir, prefix) {
		for (const item of await fs.readdir(dir, { withFileTypes: true })) {
			const key = prefix + item.name;
			if (key === '.mark-static-build') continue;
			if (/[\\:\p{Cc}]/u.test(item.name) || (item.name.startsWith('.') && key !== '.nojekyll'))
				throw new Error('Unexpected hidden or unsafe file in the site output.');
			const file = path.join(dir, item.name);
			if (item.isDirectory()) {
				await visit(file, key + '/');
				continue;
			}
			if (!item.isFile()) throw new Error('Only regular files can be published.');
			bytes += (await fs.stat(file)).size;
			if (bytes > maxBytes)
				throw new Error('Site exceeds 100 MiB. Use build and deploy the directory directly.');
			entries[key] = await fs.readFile(file);
		}
	}
	await visit(directory, '');
	if (!entries['index.html'] || entries['mark-static-review.html'])
		throw new Error('Publish requires a production site with a homepage.');
	return entries;
}

// Use real project and source paths as the key. Neither paths nor credentials
// belong in local state, the project, or any of the published files.
async function destinationFile(home, { root, content }) {
	const key = createHash('sha256')
		.update(JSON.stringify([await fs.realpath(root), content]))
		.digest('hex');
	return path.join(home, '.mark-static', 'netlify-' + key + '.json');
}

async function privateEntry(file, directory) {
	const stat = await fs.lstat(file);
	if (
		!(directory ? stat.isDirectory() : stat.isFile() && stat.size <= 512) ||
		(process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))
	)
		throw new Error('Expected private, owner-only Netlify settings.');
}

async function rememberedSite(file) {
	try {
		await privateEntry(path.dirname(file), true);
		await privateEntry(file, false);
		const { site, url } = JSON.parse(
			await fs.readFile(file, {
				encoding: 'utf8',
				flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
			})
		);
		if (isSiteId(site) && netlifyUrl(url)) return { site, url: netlifyUrl(url) };
	} catch (error) {
		if (error.code === 'ENOENT') return;
	}
	throw new Error('Cannot read the saved Netlify destination safely. Choose --new or --site ID.');
}

async function remember(file, { site, url }) {
	const dir = path.dirname(file);
	await fs.mkdir(dir, { mode: 0o700 }).catch((error) => {
		if (error.code !== 'EEXIST') throw error;
	});
	await privateEntry(dir, true);
	const temp = path.join(dir, randomUUID());
	await fs.writeFile(temp, JSON.stringify({ site, url }) + '\n', { mode: 0o600, flag: 'wx' });
	try {
		await fs.rename(temp, file);
	} finally {
		await fs.rm(temp, { force: true });
	}
}

function display(value) {
	return value.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ');
}

function describeSelection(entries, { content, download }, dryRun) {
	// Each production search index contains one record per published page.
	// Count the actual selection across editions, without rescanning Markdown.
	const names = Object.keys(entries).sort();
	const pages = [];
	for (const name of names) {
		if (!/^mark-static-search-[a-f\d]+\.json$/.test(name)) continue;
		for (const [route, sections] of JSON.parse(entries[name].toString('utf8')))
			pages.push(display(route + (sections[0]?.title ? ' · ' + sections[0].title : '')));
	}
	console.log('Production output · ' + names.length + ' files including search and styles');
	for (const name of names) {
		if (dryRun || !/^(?:_app|mark-static-icons|css)\//.test(name))
			console.log('  ' + display(name));
	}
	console.log('Source · ' + display(content));
	console.log('Selected ' + pages.length + (pages.length === 1 ? ' page' : ' pages'));
	for (const page of pages.slice(0, dryRun ? pages.length : 3)) console.log('  ' + page);
	if (download?.partial) console.log('Partial import · review the build warnings before sharing.');
}

async function consent(site) {
	if (!process.stdin.isTTY || !process.stdout.isTTY)
		throw new Error(
			'Publishing requires confirmation. Review --dry-run before using --yes in automation.'
		);
	const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
	try {
		const target = site ? 'Replace the live site ' + site : 'Create a public Netlify site';
		return /^y(es)?$/i.test((await rl.question(target + ' with these files? [y/N] ')).trim());
	} finally {
		rl.close();
	}
}

export async function publish(args, { runSite, request = globalThis.fetch, wait } = {}) {
	const { values, positionals, tokens } = parseArgs({
		tokens: true,
		args,
		allowPositionals: true,
		options: {
			site: { type: 'string' },
			update: { type: 'boolean' },
			new: { type: 'boolean' },
			zip: { type: 'string' },
			'dry-run': { type: 'boolean' },
			yes: { type: 'boolean' },
			config: { type: 'string' },
			'no-config': { type: 'boolean' },
			strict: { type: 'boolean' },
			name: { type: 'string' }
		}
	});
	if (positionals.length > 1) throw new Error('Choose a single Markdown source.');
	const { site, zip, yes, update, new: create } = values;
	const dryRun = values['dry-run'];
	if (site !== undefined && !isSiteId(site)) throw new Error('Expected a Netlify site ID.');
	if (
		tokens.filter((t) => t.kind === 'option' && ['site', 'new', 'update'].includes(t.name)).length >
		1
	)
		throw new Error('Choose one Netlify destination with --site ID, --new or --update.');
	if (zip !== undefined && (!/\.zip$/i.test(zip) || site || update || create || yes))
		throw new Error(
			'Use --zip site.zip for a local file without --site, --update, --new or --yes.'
		);
	if (dryRun && yes) throw new Error('Choose --dry-run or --yes.');
	const token = process.env.NETLIFY_AUTH_TOKEN;
	if (!token && !dryRun && (site || update || create || yes))
		throw new Error('Set NETLIFY_AUTH_TOKEN for direct deployment or use --zip site.zip.');
	const home = homedir();
	const folder = await fs.mkdtemp(path.join(tmpdir(), 'mark-static-publish-'));
	try {
		const output = path.join(folder, 'site');
		const build = ['--out-dir', output, '--base', '/'];
		for (const flag of ['config', 'name'])
			if (values[flag] !== undefined) build.push('--' + flag + '=' + values[flag]);
		for (const flag of ['strict', 'no-config']) if (values[flag]) build.push('--' + flag);
		// The renderer and its configuration do not need deployment credentials.
		let project;
		delete process.env.NETLIFY_AUTH_TOKEN;
		try {
			runSite ??= (await import('./run-site.mjs')).runSite;
			project = await runSite('build', [...build, '--', ...positionals], { publishing: true });
		} finally {
			if (token !== undefined) process.env.NETLIFY_AUTH_TOKEN = token;
		}
		const entries = await collectSite(output);
		describeSelection(entries, project, dryRun);
		const local = zip || (!token && !site && !update && !create);
		const target = zip ?? 'site.zip';
		const file = !local && (await destinationFile(home, project));
		const saved = file && !site && !create && (await rememberedSite(file));
		if (update && !saved)
			throw new Error(
				'No saved Netlify site for this project and source. Choose --new or --site ID.'
			);
		const destination = site ?? saved?.site;
		const choose = saved && !update;
		if (local) console.log('Destination · local ZIP ' + display(path.resolve(target)));
		else {
			if (destination) {
				console.log(
					'Destination · ' +
						(choose ? 'Saved public Netlify site ' : 'Would replace the public Netlify site ') +
						destination +
						(saved ? ' · ' + saved.url : '')
				);
			} else console.log('Destination · new public Netlify site');
			if (choose) {
				const hint = 'Choose --update for this site, --new for another site or --site ID.';
				if (!dryRun) throw new Error(hint);
				console.log(hint);
			}
			console.log(
				'Check draft and live URLs · ' +
					deploymentChecks(entries)
						.map(({ path }) => path)
						.join(', ')
			);
		}
		if (dryRun) {
			console.log('Dry run. No files uploaded or saved.');
			return;
		}
		if (local) {
			await fs
				.writeFile(target, Buffer.from(zipSync(entries, { level: 6 })), { flag: 'wx' })
				.catch((error) => {
					if (error.code === 'EEXIST')
						throw new Error('File already exists. Choose a new --zip filename.');
					throw error;
				});
			console.log('Saved ' + display(target) + ' locally. Nothing was uploaded.');
			console.log(
				'Unzip it, then drop the folder containing index.html at https://app.netlify.com/drop to get a public URL.'
			);
			if (!zip) console.log('For direct deployment, set NETLIFY_AUTH_TOKEN and run publish again.');
			return;
		}
		if (!yes && !(await consent(destination))) {
			console.log('Cancelled. Nothing was uploaded.');
			return;
		}
		const result = await deploySite(entries, {
			site: destination,
			expectedUrl: saved?.url,
			token,
			request,
			wait,
			onCreated: (id) => console.log('Created public Netlify site ' + id + '.')
		});
		console.log('Live at ' + result.url);
		try {
			await remember(file, result);
			console.log(
				'Saved site ' +
					result.site +
					' locally. Use --update with this source or --new for another site.'
			);
		} catch {
			console.warn(
				'Could not remember this destination. To update it, use --site ' + result.site + '.'
			);
		}
		return result;
	} finally {
		await fs.rm(folder, { recursive: true, force: true });
	}
}
