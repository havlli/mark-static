import { Buffer } from 'node:buffer';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { URL } from 'node:url';
import { zipSync } from 'fflate';

const api = 'https://api.netlify.com/api/v1';
const maxBytes = 100 * 1024 * 1024;
const siteId = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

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

function safeUrl(address) {
	if (!address) return;
	const url = URL.parse(address);
	if (
		url?.protocol === 'https:' &&
		/^[a-z0-9-]+\.netlify\.app$/.test(url.hostname) &&
		!url.port &&
		!url.username &&
		!url.password
	)
		return url.origin + '/';
}

export async function deploySite(
	entries,
	{ site, token, request = globalThis.fetch, wait = delay }
) {
	if (site !== undefined && !siteId.test(site)) throw new Error('Expected a Netlify site ID.');
	if (!token) throw new Error('Set NETLIFY_AUTH_TOKEN to publish directly to Netlify.');
	const zip = zipSync(entries, { level: 6 });
	async function call(endpoint, body) {
		const response = await request(api + endpoint, {
			method: body ? 'POST' : 'GET',
			headers: {
				Authorization: 'Bearer ' + token,
				...(body && {
					'Content-Type': typeof body === 'string' ? 'application/json' : 'application/zip'
				})
			},
			redirect: 'error',
			signal: globalThis.AbortSignal.timeout(body === zip ? 120000 : 20000),
			body
		});
		if (!response.ok)
			throw new Error(
				`Netlify returned HTTP ${response.status}. Check your site ID, access and account limits.`
			);
		return response.json();
	}
	if (!site) {
		const created = await call('/sites', '{}');
		if (!siteId.test(created.id)) throw new Error('Netlify did not return a valid site ID.');
		site = created.id;
		console.log('Created Netlify site ' + site + '. Keep this ID for updates.');
	}
	let deploy = await call('/sites/' + site + '/deploys', zip);
	if (!/^[\da-z-]+$/i.test(deploy.id ?? '')) throw new Error('Missing Netlify deployment ID.');
	const endpoint = '/deploys/' + deploy.id;
	for (let i = 0; deploy.state !== 'ready'; i++) {
		if (deploy.state === 'error' || deploy.skipped)
			throw new Error('Deployment failed or was skipped. Check your Netlify deploy log.');
		if (i >= 45)
			throw new Error(
				'Deployment is still pending. Check the Netlify dashboard for site ' + site + '.'
			);
		await wait(2000);
		deploy = await call(endpoint);
	}
	if (deploy.site_id !== site || deploy.draft)
		throw new Error('Netlify did not confirm the requested production deployment.');
	// Keep the token on the API host. Verify the new homepage, not just a
	// successful response from an earlier deployment or a sign-in page.
	const homepage = entries['index.html'].toString('utf8');
	for (const address of new Set([deploy.ssl_url, deploy.deploy_ssl_url])) {
		const url = safeUrl(address);
		if (!url) continue;
		try {
			const page = await request(url, {
				redirect: 'error',
				signal: globalThis.AbortSignal.timeout(15000)
			});
			if (page.ok && homepage && (await page.text()) === homepage) return { url, site };
		} catch {
			// A custom domain or DNS propagation can delay the stable address.
		}
	}
	throw new Error(
		'Netlify finished deploying site ' +
			site +
			', but its homepage could not be verified. Check the deployment in Netlify.'
	);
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

export async function publish(args) {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			site: { type: 'string' },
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
	const { site, zip, yes } = values;
	const dryRun = values['dry-run'];
	if (site !== undefined && !siteId.test(site)) throw new Error('Expected a Netlify site ID.');
	if (zip !== undefined && (!/\.zip$/i.test(zip) || site || yes))
		throw new Error('Use --zip site.zip for a local file without --site or --yes.');
	if (dryRun && yes) throw new Error('Choose --dry-run or --yes.');
	const token = process.env.NETLIFY_AUTH_TOKEN;
	if (!token && !dryRun && !zip && (site || yes))
		throw new Error('Set NETLIFY_AUTH_TOKEN for direct deployment or use --zip site.zip.');
	const folder = await fs.mkdtemp(path.join(tmpdir(), 'mark-static-publish-'));
	try {
		const { runSite } = await import('./run-site.mjs');
		const output = path.join(folder, 'site');
		const build = ['--out-dir', output, '--base', '/'];
		for (const flag of ['config', 'name'])
			if (values[flag] !== undefined) build.push('--' + flag + '=' + values[flag]);
		for (const flag of ['strict', 'no-config']) if (values[flag]) build.push('--' + flag);
		// The renderer and its configuration do not need deployment credentials.
		delete process.env.NETLIFY_AUTH_TOKEN;
		try {
			await runSite('build', [...build, '--', ...positionals], { publishing: true });
		} finally {
			if (token !== undefined) process.env.NETLIFY_AUTH_TOKEN = token;
		}
		const entries = await collectSite(output);
		const names = Object.keys(entries).sort();
		console.log('Production output · ' + names.length + ' files including search and styles');
		for (const name of names) {
			if (dryRun || !/^(?:_app|mark-static-icons|css)\//.test(name)) console.log('  ' + name);
		}
		if (dryRun) {
			if (site) console.log('Would replace the public Netlify site ' + site + '.');
			else if (token && !zip) console.log('Would create a new public Netlify site.');
			else console.log('Would save a local ZIP.');
			console.log('Dry run. No files uploaded or saved.');
			return;
		}
		if (zip || !token) {
			const target = zip ?? 'site.zip';
			await fs
				.writeFile(target, Buffer.from(zipSync(entries, { level: 6 })), { flag: 'wx' })
				.catch((error) => {
					if (error.code === 'EEXIST')
						throw new Error('File already exists. Choose a new --zip filename.');
					throw error;
				});
			console.log('Saved ' + target + ' locally. Nothing was uploaded.');
			console.log(
				'Unzip it, then drop the folder containing index.html at https://app.netlify.com/drop to get a public URL.'
			);
			if (!zip) console.log('For direct deployment, set NETLIFY_AUTH_TOKEN and run publish again.');
			return;
		}
		if (!yes && !(await consent(site))) {
			console.log('Cancelled. Nothing was uploaded.');
			return;
		}
		const result = await deploySite(entries, { site, token });
		console.log('Live at ' + result.url);
		console.log('To update this site, repeat the publish command with --site ' + result.site);
		return result;
	} finally {
		await fs.rm(folder, { recursive: true, force: true });
	}
}
