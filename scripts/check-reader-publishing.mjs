// Maintainer check for the hosted reader. No OAuth grant, account or upload.
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { URL, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { publicClientId } from '../src/website/netlify-oauth.js';

const filename = 'netlify-callback.html';
const original = new URL('../static/' + filename, import.meta.url);

// The marker is prerendered by the same module that configures the popup.
// Avoid logging either value when diagnosing a mismatched environment.
export function checkClient(html, id) {
	const markers = [
		...html.matchAll(/<meta\s+name="mark-static-netlify-client"\s+content="([^"]*)"\s*\/?>/g)
	];
	if (markers.length !== 1 || markers[0][1] !== id)
		throw new Error(
			'Reader OAuth configuration differs from this environment. Check VITE_NETLIFY_CLIENT_ID and rebuild the homepage.'
		);
}

async function fetchHtml(url, limit, request) {
	const response = await request(url, {
		cache: 'no-store',
		credentials: 'omit',
		redirect: 'error',
		signal: globalThis.AbortSignal.timeout(10000)
	});
	if (
		response.status !== 200 ||
		!/^text\/html(?:;|$)/i.test(response.headers.get('content-type'))
	) {
		await response.body?.cancel();
		throw new Error('Expected HTML, received HTTP ' + response.status);
	}
	let body = '';
	const decoder = new globalThis.TextDecoder();
	for await (const bytes of response.body) {
		body += decoder.decode(bytes, { stream: true });
		if (body.length > limit) throw new Error('Unexpected HTML size');
	}
	return body + decoder.decode();
}

export async function checkCallback(
	url,
	{ request = globalThis.fetch, attempts = 1, clientId } = {}
) {
	const base = new URL(url);
	if (base.protocol !== 'https:' || base.username || base.password || base.hash || base.search)
		throw new Error('Provide the public HTTPS address of the reader.');
	if (!base.pathname.endsWith('/')) base.pathname += '/';
	const callback = new URL(filename, base).href;
	const source = await readFile(original, 'utf8');
	let reason;
	for (let attempt = 0; attempt < attempts; attempt++) {
		if (attempt) await pause(5000);
		let target = callback;
		try {
			if ((await fetchHtml(callback, source.length, request)) !== source)
				throw new Error('Callback differs from this checkout');
			if (clientId !== undefined) {
				target = base.href;
				checkClient(await fetchHtml(target, 2 * 1024 * 1024, request), clientId);
			}
			return callback;
		} catch (error) {
			const message = /^(?:Expected HTML|Unexpected HTML|Callback differs|Reader OAuth)/.test(
				error.message
			)
				? error.message
				: 'Could not fetch HTML without redirects';
			reason = message + ' at ' + target;
		}
	}
	throw new Error(reason + '. Deploy the reader and check again.');
}

async function main() {
	const { values } = parseArgs({
		options: {
			build: { type: 'boolean' },
			url: { type: 'string' },
			optional: { type: 'boolean' },
			retry: { type: 'boolean' }
		}
	});
	const id = publicClientId(process.env.VITE_NETLIFY_CLIENT_ID);
	const { homepage } = JSON.parse(await readFile(new URL('../package.json', import.meta.url)));
	if (!id) {
		console.warn(
			'Direct sign-in is disabled. Register the exact callback at https://app.netlify.com/user/applications and rebuild with the public VITE_NETLIFY_CLIENT_ID repository variable. Never use a token or secret.'
		);
	}
	if (values.build) {
		const built = await readFile(new URL('../build/' + filename, import.meta.url));
		if (!built.equals(await readFile(original))) throw new Error('Incorrect callback in build/.');
		checkClient(await readFile(new URL('../build/index.html', import.meta.url), 'utf8'), id);
		console.log('Reader callback and OAuth configuration match the local build.');
	} else {
		const address = await checkCallback(values.url ?? homepage, {
			attempts: values.retry ? 6 : 1,
			clientId: id
		});
		console.log('Verified reader configuration and callback at ' + address);
	}
	if (!id && !values.optional) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
	main().catch((error) => {
		console.error(error.message);
		process.exitCode = 1;
	});
