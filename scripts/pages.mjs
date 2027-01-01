import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { URL } from 'node:url';
import { parseArgs } from 'node:util';
import { Parser } from 'htmlparser2';
import { websiteBase } from '../src/lib/review-website.js';
import { checkBookmarks, pagesProject, validBookmark } from './deploy.mjs';
import { redirectHtml } from './redirects.mjs';

class CheckFailure extends Error {}

const running = ['requested', 'queued', 'pending', 'waiting', 'in_progress'];
const conclusions = [
	'success',
	'failure',
	'cancelled',
	'timed_out',
	'action_required',
	'neutral',
	'skipped',
	'stale'
];

async function readBytes(response, limit) {
	let length = 0;
	const chunks = [];
	for await (const chunk of response.body) {
		length += chunk.length;
		if (length > limit) throw new CheckFailure('Response too large');
		chunks.push(chunk);
	}
	return Buffer.concat(chunks, length);
}

// Query only the generated workflow, with no token or cookies. Construct run
// links ourselves, never follow a URL returned in an API response.
async function latestRun(repo, request) {
	const project = 'https://github.com/' + repo;
	const workflow = 'actions/workflows/deploy.yml';
	const url = project + '/' + workflow;
	try {
		const response = await request(
			'https://api.github.com/repos/' + repo + '/' + workflow + '/runs?branch=main&per_page=1',
			{
				headers: { Accept: 'application/vnd.github+json' },
				redirect: 'error',
				credentials: 'omit',
				cache: 'no-store',
				signal: globalThis.AbortSignal.timeout(8000)
			}
		);
		if (response.status !== 200) {
			await response.body?.cancel();
			return { status: 'unavailable', url, http: response.status };
		}
		const { workflow_runs: runs } = JSON.parse(await readBytes(response, 1024 * 1024));
		if (Array.isArray(runs) && !runs.length) return { status: 'no_runs', url };
		const [run] = runs;
		const complete = run.status === 'completed';
		const status = complete ? run.conclusion : run.status;
		if (
			!Number.isSafeInteger(run.id) ||
			run.id <= 0 ||
			run.head_branch !== 'main' ||
			!['push', 'workflow_dispatch'].includes(run.event) ||
			!(complete ? conclusions : running).includes(status)
		)
			return { status: 'unavailable', url };
		return {
			status,
			url: project + '/actions/runs/' + run.id,
			...(typeof run.head_sha === 'string' &&
				/^[a-f0-9]{40}$/.test(run.head_sha) && { commit: run.head_sha })
		};
	} catch {
		return { status: 'unavailable', url };
	}
}

// Treat the embedded table as data only when it reproduces our complete
// redirect document. Never evaluate remote scripts or infer a destination
// from an arbitrary script, canonical link or noscript fallback.
function redirectLinks(html) {
	if (!html.includes('<title>Page moved</title>')) return;
	const serialized = /^const links = new Map\((\[[^\r\n]*\])\);$/m.exec(html)?.[1];
	if (!serialized) return;
	try {
		const links = new Map(JSON.parse(serialized));
		const targets = new Map(Array.from(links, ([hash, route]) => [hash, { page: { route } }]));
		if (redirectHtml({ targets }) === html) return links;
	} catch {
		// Incomplete or edited redirects cannot establish a working bookmark.
	}
	throw new CheckFailure('Unrecognized redirect page');
}

function checkHtml(html, fragment) {
	const ignored = new Set(['script', 'style', 'template', 'noscript', 'textarea', 'title']);
	let depth = 0;
	let found = !fragment;
	let visible = false;
	let title;
	let missing = false;
	const parser = new Parser({
		onopentag(name, attrs) {
			if (ignored.has(name)) depth++;
			if (name === 'title' && depth === 1) title = '';
			if (depth) return;
			if (name === 'meta' && attrs['http-equiv']?.toLowerCase() === 'refresh')
				throw new CheckFailure('Unrecognized redirect page');
			if (
				name === 'meta' &&
				attrs.name?.toLowerCase() === 'robots' &&
				/\bnoindex\b/i.test(attrs.content)
			)
				throw new CheckFailure('Page is marked noindex');
			if (attrs.id === fragment || (name === 'a' && attrs.name === fragment)) found = true;
		},
		ontext(text) {
			if (!depth && text.trim()) visible = true;
			if (title !== undefined) title += text;
		},
		onclosetag(name) {
			if (ignored.has(name)) depth--;
			if (name === 'title' && title !== undefined) {
				if (/\b(?:404|page not found|page missing)\b/i.test(title)) missing = true;
				title = undefined;
			}
		}
	});
	parser.end(html);
	if (!visible || missing) throw new CheckFailure('Empty or missing page');
	if (!found) throw new CheckFailure('Missing exact anchor');
}

function nextLocation(value, current, base) {
	// Validate the raw path first. URL parsing alone would silently collapse
	// encoded dot segments and backslashes before the mount check.
	const path = value?.replace(/^https:\/\/[a-z\d.-]+(?=\/|$)/i, '');
	const next = value && URL.parse(value, current);
	if (
		!next ||
		!validBookmark(path.startsWith('/') ? path : '/' + path) ||
		!next.href.startsWith(base)
	)
		throw new CheckFailure('Unsafe redirect or destination outside the site path');
	return next;
}

async function verifyPage(url, base, expected, request, deadline) {
	let current = url;
	for (let i = 0; i <= 4; i++) {
		deadline.throwIfAborted();
		const address = current.href.split('#')[0];
		const response = await request(address, {
			redirect: 'manual',
			cache: 'no-store',
			credentials: 'omit',
			signal: globalThis.AbortSignal.any([deadline, globalThis.AbortSignal.timeout(8000)])
		});
		if (response.status !== 200) {
			await response.body?.cancel();
			if (![301, 302, 303, 307, 308].includes(response.status))
				throw new CheckFailure('HTTP ' + response.status);
			const location = response.headers.get('location');
			const next = nextLocation(location, current, base);
			if (current.search !== next.search) throw new CheckFailure('Redirect changed the query');
			if (!location.includes('#')) next.hash = current.hash;
			current = next;
			continue;
		}
		if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/html') {
			await response.body?.cancel();
			throw new CheckFailure('Expected HTML');
		}
		const bytes = await readBytes(response, 8 * 1024 * 1024);
		if (expected && createHash('sha256').update(bytes).digest('hex') !== expected)
			throw new CheckFailure('Homepage does not match the production build');
		const html = bytes.toString('utf8');
		const fragment = decodeURIComponent(current.hash.slice(1));
		const links = redirectLinks(html);
		if (!links) {
			checkHtml(html, fragment);
			return current.href;
		}
		const target = nextLocation(links.get(fragment) || links.get(''), current, base);
		target.search = current.search;
		if (!target.hash && !links.has(fragment)) target.hash = current.hash;
		if (current.hash && !target.hash) throw new CheckFailure('Redirect dropped the anchor');
		current = target;
	}
	throw new CheckFailure('Too many redirects');
}

export async function checkPages(
	{ repo, url, bookmarks = [], homepage },
	{ request = globalThis.fetch, wait = pause } = {}
) {
	checkBookmarks(bookmarks);
	const project = (repo !== undefined || url === undefined) && pagesProject(process.cwd(), repo);
	if (!project && url === undefined)
		throw new Error('Specify --repo owner/name or --url https://docs.example.org/.');
	const base = websiteBase(url ?? project.url);
	if (!base)
		throw new Error(
			'Expected a public HTTPS site URL such as --url https://docs.example.org/manual/.'
		);
	if (homepage !== undefined && !/^[a-f0-9]{64}$/.test(homepage))
		throw new Error('Expected the SHA-256 digest of the production homepage.');
	const workflow = project ? await latestRun(project.repo, request) : undefined;
	const deadline = globalThis.AbortSignal.timeout(45000);
	const checks = [];
	for (const bookmark of ['/', ...bookmarks]) {
		const start = new URL(base + bookmark.slice(1));
		for (let attempt = 0; ; attempt++) {
			try {
				const target = await verifyPage(
					start,
					base,
					bookmark === '/' && homepage,
					request,
					deadline
				);
				checks.push({ bookmark, status: 'verified', url: target });
				break;
			} catch (error) {
				// Give newly published files a chance to reach the Pages CDN.
				if (homepage && attempt < 2 && !deadline.aborted) {
					await wait(3000);
					continue;
				}
				const reason =
					error instanceof CheckFailure
						? error.message
						: deadline.aborted || error?.name === 'TimeoutError'
							? 'Timed out'
							: 'Request failed';
				checks.push({ bookmark, status: 'failed', reason });
				break;
			}
		}
	}
	const verified =
		(!workflow || workflow.status === 'success') &&
		checks.every((check) => check.status === 'verified');
	return { verified, url: base, ...(project && { repo: project.repo, workflow }), checks };
}

export async function pages(args) {
	const { values } = parseArgs({
		args,
		options: {
			repo: { type: 'string' },
			url: { type: 'string' },
			bookmark: { type: 'string', multiple: true },
			'homepage-sha256': { type: 'string' },
			json: { type: 'boolean' }
		}
	});
	const result = await checkPages({
		repo: values.repo,
		url: values.url,
		bookmarks: values.bookmark,
		homepage: values['homepage-sha256']
	});
	if (values.json) console.log(JSON.stringify(result, null, 2));
	else {
		const { workflow } = result;
		if (workflow) {
			console.log(
				'Pages workflow on main · ' +
					workflow.status +
					(workflow.http ? ' (HTTP ' + workflow.http + ')' : '')
			);
			console.log(workflow.url + (workflow.commit ? ' · ' + workflow.commit.slice(0, 8) : ''));
			if (workflow.status === 'no_runs')
				console.log('Push your docs and .github/workflows/deploy.yml to main.');
			if (workflow.status === 'unavailable')
				console.log('Check Actions and Pages settings. Only public runs can be checked.');
		}
		console.log('Site · ' + result.url);
		for (const check of result.checks)
			console.log(
				check.bookmark + ' · ' + (check.url ? 'Verified ' + check.url : 'Failed · ' + check.reason)
			);
		if (!result.checks[0].url && !values.url)
			console.log('For a custom domain, specify its full address with --url.');
	}
	if (!result.verified) process.exitCode = 1;
}
