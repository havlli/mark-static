// Shared by the CLI and the browser. Only the API host receives authorization.
const api = 'https://api.netlify.com/api/v1';
const pause = (ms) => new Promise((resolve) => globalThis.setTimeout(resolve, ms));

export function isSiteId(value) {
	return typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
}

export function isDeployId(value) {
	return typeof value === 'string' && /^[a-z0-9-]+$/i.test(value);
}

export function netlifyUrl(value) {
	if (typeof value === 'string' && /^https:\/\/[a-z0-9-]+\.netlify\.app\/?$/.test(value))
		return value.replace(/\/?$/, '/');
}

function filePath(file) {
	return '/' + file.split('/').map(encodeURIComponent).join('/');
}

export function deploymentChecks(entries) {
	const names = Object.keys(entries).sort();
	const checks = [{ path: '/', file: 'index.html' }];
	// The generated articles have a companion data file. This keeps redirects,
	// the directory index and the custom 404 page out of our sample.
	const page = names.find(
		(file) =>
			/^content\/.+\.html$/.test(file) &&
			(!entries['__data.json'] || entries[file.slice(0, -5) + '/__data.json'])
	);
	if (page) checks.push({ path: filePath(page.slice(0, -5)), file: page });
	const images = names.filter(
		(file) => !/^(?:_app\/|favicon\.)/.test(file) && /\.(avif|gif|jpe?g|png|svg|webp)$/i.test(file)
	);
	const image = images.find((file) => file.startsWith('content/')) ?? images[0];
	if (image) checks.push({ path: filePath(image), file: image });
	return checks;
}

async function verify(url, entries, checks, request, wait) {
	for (const { path, file } of checks) {
		const expected = entries[file];
		for (let attempt = 0; ; attempt++) {
			try {
				const response = await request(url.slice(0, -1) + path, {
					redirect: 'error',
					credentials: 'omit',
					cache: 'no-store',
					signal: globalThis.AbortSignal.timeout(15000)
				});
				if (response.ok) {
					const bytes = new Uint8Array(await response.arrayBuffer());
					if (bytes.length === expected.length && bytes.every((byte, i) => byte === expected[i]))
						break;
				}
			} catch {
				// DNS and CDN changes can take time to reach the public URL.
			}
			if (attempt === 2) throw new Error('Could not verify ' + url.slice(0, -1) + path + '.');
			await wait(2000);
		}
	}
}

function netlifyApi(token, request) {
	return async (endpoint, method = 'GET', body) => {
		let response;
		try {
			response = await request(api + endpoint, {
				method,
				headers: {
					Authorization: 'Bearer ' + token,
					...(body && {
						'Content-Type':
							typeof body === 'string' ? 'application/json' : 'application/octet-stream'
					})
				},
				body,
				credentials: 'omit',
				redirect: 'error',
				cache: 'no-store',
				signal: globalThis.AbortSignal.timeout(method === 'PUT' ? 120000 : 30000)
			});
		} catch {
			throw new Error('Could not reach the Netlify API. Check your connection.');
		}
		if (!response.ok)
			throw new Error(
				`Netlify returned HTTP ${response.status}. Check your site ID, access and account limits.`
			);
		// Never surface raw API responses or exceptions containing secrets.
		try {
			if (method === 'PUT' || endpoint.endsWith('/restore')) {
				await response.body?.cancel();
				return;
			}
			return await response.json();
		} catch {
			throw new Error('Invalid response from the Netlify API.');
		}
	};
}

// The documented draft flag belongs in the JSON file digest. A raw ZIP
// upload alone would immediately replace production. Netlify requests each
// missing SHA-1 once, even if several paths have identical content.
async function manifest(entries) {
	const files = Object.create(null);
	const paths = new Map();
	if (!globalThis.crypto?.subtle)
		throw new Error('Direct publishing requires Web Crypto. Open this tool over HTTPS.');
	if (!entries['index.html']?.length) throw new Error('A homepage is required to publish.');
	for (const [file, bytes] of Object.entries(entries)) {
		if (
			/[?#\\\p{Cc}]/u.test(file) ||
			file.split('/').some((part) => !part || /^\.{1,2}$/.test(part))
		)
			throw new Error('Unexpected or unsafe Netlify file path.');
		const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-1', bytes));
		const digest = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
		files['/' + file] = digest;
		paths.set(digest, file);
	}
	return { files, paths };
}

async function uploadDraft(site, entries, { files, paths }, call, wait) {
	let deploy = await call(
		'/sites/' + site + '/deploys',
		'POST',
		JSON.stringify({ draft: true, files })
	);
	const id = deploy.id;
	if (!isDeployId(id)) throw new Error('Missing Netlify deployment ID.');
	const endpoint = '/deploys/' + id;
	let uploaded = false;
	for (let i = 0; ; i++) {
		if (deploy.state === 'error' || deploy.skipped)
			throw new Error('Deployment failed or was skipped. Check your Netlify deploy log.');
		if (deploy.id !== id || deploy.site_id !== site || deploy.draft !== true)
			throw new Error('Netlify did not confirm a draft for the requested site.');
		if (deploy.state === 'ready') return deploy;
		if (i >= 45)
			throw new Error(
				'Deployment is still pending. Check the Netlify dashboard for site ' + site + '.'
			);
		if (!uploaded && deploy.required?.length) {
			const pending = Array.from(new Set(deploy.required), (digest) => paths.get(digest));
			if (pending.includes(undefined)) throw new Error('Netlify requested an unknown file.');
			for (let start = 0; start < pending.length; start += 6) {
				await Promise.all(
					pending
						.slice(start, start + 6)
						.map((file) => call(endpoint + '/files' + filePath(file), 'PUT', entries[file]))
				);
			}
			uploaded = true;
		}
		await wait(2000);
		deploy = await call(endpoint);
	}
}

function publishedId(info, site, created = false) {
	const deploy = info.published_deploy;
	if (
		info.id !== site ||
		(!created && deploy === undefined) ||
		(deploy != null &&
			(!isDeployId(deploy.id) || (deploy.site_id !== undefined && deploy.site_id !== site)))
	)
		throw new Error('Could not identify the current Netlify deployment.');
	if (deploy?.locked) throw new Error('The published Netlify deployment is locked.');
	return deploy?.id;
}

function publicUrl(info, expectedUrl) {
	const url = netlifyUrl(info.ssl_url);
	if (!url) throw new Error('Direct publishing requires a verifiable HTTPS netlify.app site URL.');
	if (expectedUrl && url !== expectedUrl)
		throw new Error(
			'The saved Netlify address has changed. Check the destination before publishing.'
		);
	return url;
}

export async function deploySite(
	entries,
	{
		site,
		token,
		expectedUrl,
		expectedDeploy,
		includeDeploy = false,
		request = globalThis.fetch,
		wait = pause,
		onCreated
	}
) {
	if (site !== undefined && !isSiteId(site)) throw new Error('Expected a Netlify site ID.');
	if (expectedDeploy !== undefined && (!site || !isDeployId(expectedDeploy)))
		throw new Error('Invalid saved Netlify deployment ID.');
	if (!token) throw new Error('Set NETLIFY_AUTH_TOKEN to publish directly to Netlify.');
	const digest = await manifest(entries);
	const checks = deploymentChecks(entries);
	const call = netlifyApi(token, request);
	const creating = !site;
	let previous;
	if (site) {
		site = site.toLowerCase();
		const info = await call('/sites/' + site);
		previous = publishedId(info, site);
		expectedUrl = publicUrl(info, expectedUrl);
		if (expectedDeploy !== undefined && previous !== expectedDeploy)
			throw new Error(
				'The live deployment has changed since your last verified publication. No files were uploaded. Review the deploys in Netlify or publish to a new site.'
			);
	} else {
		const created = await call('/sites', 'POST', '{}');
		if (!isSiteId(created.id)) throw new Error('Netlify did not return a valid site ID.');
		site = created.id;
		onCreated?.(site);
	}

	const endpoint = '/sites/' + site;
	const restore = (id) => call(endpoint + '/deploys/' + id + '/restore', 'POST');
	const draft = await uploadDraft(site, entries, digest, call, wait);
	const preview = netlifyUrl(draft.deploy_ssl_url);
	if (!preview || !preview.startsWith('https://' + draft.id + '--'))
		throw new Error('Netlify did not return a valid draft URL.');
	const draftSite = preview.replace(draft.id + '--', '');
	if (expectedUrl && draftSite !== expectedUrl)
		throw new Error('The draft URL does not match the Netlify site.');
	await verify(preview, entries, checks, request, wait);

	// Recheck after the potentially long upload. Never publish over a change
	// from a different job or treat a working preview as proof of a live URL.
	const info = await call(endpoint);
	if (publishedId(info, site, creating) !== previous)
		throw new Error(
			'The live deployment changed during upload. Review it before publishing again.'
		);
	const url = publicUrl(info, draftSite);
	const current = async () => {
		const status = await call(endpoint);
		publicUrl(status, url);
		return publishedId(status, site);
	};
	try {
		await restore(draft.id);
		await verify(url, entries, checks, request, wait);
		if ((await current()) !== draft.id)
			throw new Error('Netlify did not confirm the requested live deployment.');
		return includeDeploy ? { site, url, deploy: draft.id } : { site, url };
	} catch (error) {
		if (!previous) throw error;
		// A lost response to the publish request can still mean it succeeded.
		// Only roll back our own deploy, never somebody else's newer release.
		let live;
		let restored = false;
		try {
			live = await current();
			if (live === draft.id) {
				try {
					await restore(previous);
				} catch {
					// As with promotion, a lost response does not imply a failed restore.
				}
				restored = (await current()) === previous;
			}
		} catch {
			// A failed status request leaves the production version unknown.
		}
		if (restored)
			throw new Error(error.message + ' Restored the previous deployment.', { cause: error });
		if (!live || live === draft.id)
			throw new Error(
				`${error.message} Could not confirm rollback. Check site ${site} in Netlify. Previous deploy ${previous}.`,
				{ cause: error }
			);
		throw error;
	}
}
