import { Buffer } from 'node:buffer';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import https from 'node:https';
import { BlockList } from 'node:net';
import path from 'node:path';
import { URL } from 'node:url';
import { parseArgs, TextDecoder } from 'node:util';
import { findAll, findOne, innerText } from 'domutils';
import { DomHandler, Parser } from 'htmlparser2';
import { githubOptions, publicUrl, safePath } from '../src/lib/import-source.js';
import { filenameKey } from './content-paths.mjs';
import { staticSvg } from './static-svg.mjs';
import { docsDirectories } from './detect-import.mjs';

const MiB = 1024 * 1024;
const pageLimit = 2 * MiB;
const imageLimit = 5 * MiB;
const reportFile = 'mark-static-import.json';
const imageExt = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;
const sha = /^[a-f0-9]{40}$/;
const utf8 = new TextDecoder('utf-8', { fatal: true });

// Check the actual addresses supplied to the socket, including every fallback.
// Keep the original host for TLS verification. No proxy, cookies or shared sockets.
const reserved = new BlockList();
for (const [network, bits] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['168.63.129.16', 32], // Azure platform virtual address
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 3]
])
	reserved.addSubnet(network, bits);
const unicast = new BlockList();
unicast.addSubnet('2000::', 3, 'ipv6');
for (const [network, bits] of [
	['2001::', 23],
	['2001:db8::', 32],
	['2002::', 16],
	['3fff::', 20]
])
	reserved.addSubnet(network, bits, 'ipv6');

function publicLookup(host, options, done) {
	dns.lookup(host, { all: true }).then((addresses) => {
		if (
			!addresses.length ||
			addresses.some(({ address, family }) =>
				family === 4
					? reserved.check(address)
					: !unicast.check(address, 'ipv6') || reserved.check(address, 'ipv6')
			)
		)
			return done(new Error('Refusing a private or reserved network address.'));
		if (options.all) done(null, addresses);
		else done(null, addresses[0].address, addresses[0].family);
	}, done);
}

// A website URL is the only user-controlled origin. GitHub endpoints are
// constructed below from validated identifiers, never taken from API responses.
function downloader() {
	const deadline = globalThis.AbortSignal.timeout(120_000);
	let remaining = 32 * MiB;
	return async function download(url, limit, { scope, accept = '*/*' } = {}) {
		const signal = globalThis.AbortSignal.any([deadline, globalThis.AbortSignal.timeout(12_000)]);
		for (let redirects = 0; redirects <= 3; redirects++) {
			signal.throwIfAborted();
			if (remaining <= 0) throw new Error('Reached the 32 MiB import limit.');
			const response = await new Promise((resolve, reject) => {
				https
					.get(
						url,
						{
							agent: false,
							lookup: publicLookup,
							signal,
							rejectUnauthorized: true,
							headers: {
								'User-Agent': 'mark-static',
								Accept: accept,
								'Accept-Encoding': 'identity'
							}
						},
						resolve
					)
					.on('error', reject);
			});
			const { statusCode, headers } = response;
			try {
				if (scope && [301, 302, 303, 307, 308].includes(statusCode)) {
					const next = headers.location && URL.parse(headers.location, url);
					if (!next || !scope(next)) throw new Error('Redirect outside the allowed HTTPS scope.');
					url = next;
					continue;
				}
				if (statusCode !== 200) throw new Error('HTTP ' + statusCode);
				if (headers['content-encoding'] && headers['content-encoding'] !== 'identity')
					throw new Error('Expected uncompressed content.');
				const length = Number(headers['content-length']);
				if (length > Math.min(limit, remaining)) throw new Error('Download exceeds size limit.');
				let size = 0;
				const parts = [];
				for await (const chunk of response) {
					size += chunk.length;
					remaining -= chunk.length;
					if (size > limit || remaining < 0) throw new Error('Download exceeds size limit.');
					parts.push(chunk);
				}
				if (!size || (Number.isFinite(length) && size !== length))
					throw new Error('Empty or incomplete download.');
				const type = headers['content-type']?.split(';')[0].trim().toLowerCase();
				return { url, type, bytes: Buffer.concat(parts, size) };
			} finally {
				response.destroy();
			}
		}
		throw new Error('Too many redirects.');
	};
}

function checkedImage(file, { type, bytes }) {
	if (/\.svg$/i.test(file)) {
		// GitHub serves SVG source as plain text. Never save the original
		// document under an active image MIME type on the new host.
		const sanitized =
			bytes.length <= MiB && ['image/svg+xml', 'text/plain'].includes(type) && staticSvg(bytes);
		if (!sanitized) throw new Error('Expected a simple SVG up to 1 MiB.');
		return sanitized;
	}
	const format = path.posix.extname(file).toLowerCase().slice(1).replace(/^jpg$/, 'jpeg');
	const signatures = {
		// eslint-disable-next-line no-control-regex -- PNG signature
		png: /^\x89PNG\r\n\x1a\n/,
		jpeg: /^\xff\xd8\xff/,
		gif: /^GIF8[79]a/,
		webp: /^RIFF.{4}WEBP/s,
		avif: /^.{4}ftyp(?:avif|avis)/s
	};
	if (type !== 'image/' + format || !signatures[format].test(bytes.toString('latin1', 0, 16)))
		throw new Error('Unexpected image type or signature.');
	return bytes;
}

async function githubImport({ project, ref, folder }, { report, download, save, skip }) {
	const api = 'https://api.github.com/repos/' + project;
	const resolved = await download(new URL(api + '/commits/' + encodeURIComponent(ref)), 1024, {
		accept: 'application/vnd.github.sha'
	});
	const commit = utf8.decode(resolved.bytes).trim();
	if (!sha.test(commit)) throw new Error('GitHub did not return a commit for this ref.');
	report.commit = commit;
	report.ref = ref;
	report.limitations.push(
		'Only regular .md files, raster images and simple sanitized SVGs are copied. Check links to files outside the selected folder, MDX and generated content.'
	);
	async function tree(id, recursive) {
		const url = new URL(api + '/git/trees/' + id + (recursive ? '?recursive=1' : ''));
		const response = await download(url, 8 * MiB, { accept: 'application/vnd.github+json' });
		const data = JSON.parse(utf8.decode(response.bytes));
		if (data.truncated || !Array.isArray(data.tree))
			throw new Error('Incomplete GitHub tree. Select a smaller folder with --path.');
		return data.tree;
	}
	// Walk explicit directories one level at a time so monorepos need not fit
	// in one recursive tree. Do not follow symlinks or submodules.
	let id = commit;
	if (folder && folder !== '.') {
		for (const segment of folder.split('/')) {
			const entry = (await tree(id, false)).find((item) => item.path === segment);
			if (entry?.type !== 'tree' || !sha.test(entry.sha))
				throw new Error('GitHub folder not found. Check --ref and --path.');
			id = entry.sha;
		}
	}
	const entries = await tree(id, true);
	let prefix = '';
	const automatic = folder === undefined;
	if (automatic) {
		const candidates = docsDirectories.filter((dir) =>
			entries.some(
				(entry) =>
					entry.type === 'blob' &&
					entry.mode === '100644' &&
					entry.path.startsWith(dir + '/') &&
					/\.md$/i.test(entry.path) &&
					safePath(entry.path)
			)
		);
		if (candidates.length > 1 && candidates[0] !== 'docs')
			throw new Error(
				'Multiple documentation folders. Choose --path from ' + candidates.join(', ') + '.'
			);
		const [detected] = candidates;
		folder = detected ?? '.';
		if (detected) prefix = detected + '/';
		else
			report.limitations.push(
				'No conventional docs folder found. Imported root documents and common image folders. Use --path . for a whole documentation repository.'
			);
	}
	report.scope = folder;
	const selected = [];
	for (const entry of entries) {
		if (entry.type === 'tree' || !entry.path.startsWith(prefix)) continue;
		const file = entry.path.slice(prefix.length);
		const image = imageExt.test(file);
		if (
			automatic &&
			!prefix &&
			file.includes('/') &&
			!(image && /^(?:images|img|assets)\//i.test(file))
		)
			continue;
		if (!image && !/\.md$/i.test(file)) {
			if (/\.(?:mdx|markdown)$/i.test(file)) skip(file, 'Unsupported format');
			continue;
		}
		if (
			entry.type !== 'blob' ||
			entry.mode !== '100644' ||
			!safePath(file) ||
			/^(?:AGENTS(?:\.override)?|CLAUDE|GEMINI|copilot-instructions|SKILL)\.md$/i.test(
				path.posix.basename(file)
			)
		) {
			skip(undefined, 'Unsafe path, instruction file or non-regular file');
			continue;
		}
		const limit = image ? imageLimit : pageLimit;
		if (!Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > limit) {
			skip(file, 'Empty or oversized file');
			continue;
		}
		selected.push({ file, image, limit, size: entry.size });
		if (selected.length > 250)
			throw new Error('Over 250 files. Select a smaller folder with --path.');
	}
	if (!selected.some((item) => !item.image))
		throw new Error('No Markdown found. Select a folder with --path.');
	for (const { file, image, limit, size } of selected) {
		const source = (folder === '.' ? '' : folder + '/') + file;
		const url = new URL(
			'https://raw.githubusercontent.com/' +
				project +
				'/' +
				commit +
				'/' +
				source.split('/').map(encodeURIComponent).join('/')
		);
		let response;
		try {
			response = await download(url, limit);
			if (response.bytes.length !== size) throw new Error('GitHub file size mismatch.');
			if (image) response.bytes = checkedImage(file, response);
			else if (utf8.decode(response.bytes).includes('\0'))
				throw new Error('Expected UTF-8 Markdown.');
		} catch (error) {
			if (!image) throw error;
			skip(file, error.message);
			continue;
		}
		save(file, response.bytes, url.href, image);
	}
}

// Bound DOM work separately from network bytes. Only one page's DOM is live at
// a time. Reparse after discovery so failed downloads never get local links.
class BoundedDocument extends DomHandler {
	tags = 0;
	depth = 0;
	onopentag(name, attrs) {
		if (++this.tags > 30_000 || ++this.depth > 96) throw new Error('HTML too complex.');
		super.onopentag(name, attrs);
	}
	onclosetag() {
		this.depth--;
		super.onclosetag();
	}
}

function documentBody(html) {
	const document = new BoundedDocument();
	new Parser(document).end(html);
	const first = (name) => findOne((node) => node.name === name, document.root.children);
	const title = innerText(first('title') ?? []).trim();
	// Navigation can lead to otherwise unlinked articles. Hidden elements,
	// embedded documents and form controls must never initiate downloads.
	function visible(node) {
		if (!node.children) return true;
		if (
			ignored.test(node.name) ||
			node.attribs?.hidden !== undefined ||
			node.attribs?.['aria-hidden'] === 'true'
		)
			return false;
		node.children = node.children.filter(visible);
		return true;
	}
	visible(document.root);
	const body = first('body') ?? document.root;
	const main = first('main') ?? first('article') ?? body;
	return { body, main, title };
}

function destination(value, base) {
	if (!value || value.length > 2048 || /[\\?\p{Cc}]/u.test(value)) return;
	const url = URL.parse(value, base);
	if (!url) return;
	const hash = url.hash;
	url.hash = '';
	if (!publicUrl(url.href)) return;
	if (hash && !/^#(?:[\w.:-]|%[\da-f]{2})+$/i.test(hash)) return;
	return { url, hash };
}

const ignored =
	/^(?:head|title|script|style|template|noscript|iframe|object|svg|canvas|form|input|button|select|textarea|footer)$/;
const heading = /^h([1-6])$/;
const identifier = /^[\p{L}\p{M}\p{N}_.:-]+$/u;
const block = /^(?:p|article|section|details|summary|div|dl|dt|dd|ul|ol|table|figure|figcaption)$/;

function escapeText(value) {
	return value
		.replace(/\s+/g, ' ')
		.replace(/([\\`*_{}[\]<>#!|~&])/g, '\\$1')
		.replace(
			/^(\s*)([-+]|[0-9]+[.)])(?= )/,
			(_, space, marker) => space + marker.slice(0, -1) + '\\' + marker.at(-1)
		);
}

function codeText(node) {
	const code = innerText(node).replace(/\r\n?/g, '\n');
	const block = node.name === 'pre';
	let length = block ? 3 : 1;
	for (const match of code.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
	const fence = '`'.repeat(length);
	if (!block) return fence + ' ' + code.replace(/\s+/g, ' ') + ' ' + fence;
	const language = /\blanguage-([\w.+-]+)/.exec(node.children[0]?.attribs?.class ?? '')?.[1] ?? '';
	return '\n\n' + fence + language + '\n' + code.replace(/\n$/, '') + '\n' + fence + '\n\n';
}

function markdown({ main, title }, page, links, images, skip) {
	let h1 = false;
	const ids = new Set();
	// A short relative link can expand to a long absolute path. Limit the
	// aggregate intermediate strings too, including nested quotes and lists.
	let budget = 32 * MiB;
	function render(node) {
		const result = convert(node);
		budget -= result.length;
		if (budget < 0 || result.length > 4 * MiB) throw new Error('Converted HTML too large.');
		return result;
	}
	function convert(node) {
		if (node.type === 'text') return escapeText(node.data);
		const { name, attribs, children } = node;
		if (!children || name === 'nav' || name === 'aside') return '';
		if (name === 'br') return '  \n';
		if (name === 'hr') return '\n\n---\n\n';
		if (name === 'pre' || name === 'code') return codeText(node);
		if (name === 'img') {
			const image = destination(attribs.src, page.url);
			const file = images.get(image?.url.href);
			const alt = escapeText(attribs.alt || 'Image').trim();
			return file
				? '![' + alt + '](' + path.posix.relative(path.posix.dirname(page.file), file) + ')'
				: alt;
		}
		const body = children
			.map((child) => {
				// Indentation between HTML blocks should not create blank paragraphs.
				if (
					child.type === 'text' &&
					!child.data.trim() &&
					/[\r\n]/.test(child.data) &&
					(block.test(child.prev?.name) ||
						block.test(child.next?.name) ||
						heading.test(child.prev?.name) ||
						heading.test(child.next?.name))
				)
					return '';
				return render(child);
			})
			.join('');
		const text = body.trim();
		if (!text) return body ? ' ' : '';
		const level = heading.exec(name)?.[1];
		if (level) {
			if (level === '1') h1 = true;
			let suffix = '';
			const id =
				attribs.id ??
				children.find((child) => child.name === 'a' && child.attribs.id)?.attribs.id ??
				(node.parent?.name === 'section' ? node.parent.attribs.id : undefined);
			if (id && identifier.test(id) && !ids.has(id)) {
				ids.add(id);
				suffix = ' {#' + id + '}';
			}
			return '\n\n' + '#'.repeat(Number(level)) + ' ' + text.replace(/\s+/g, ' ') + suffix + '\n\n';
		}
		if (name === 'a' && attribs.href) {
			const target = destination(attribs.href, page.url);
			if (!target) {
				skip(page.url.href, 'Omitted unsafe or query-bearing link');
				return body;
			}
			const { url, hash } = target;
			if (hash && /^([#¶§]|\\#|🔗)$/.test(text)) return '';
			const linked = links.get(url.href);
			if (hash && linked) {
				let id;
				try {
					id = decodeURIComponent(hash.slice(1));
				} catch {
					// Keep an unknown fragment on the original site for review.
				}
				if (!linked.ids.has(id)) {
					skip(
						url.href + hash,
						'Heading unavailable in the imported page. Link kept on the original site.'
					);
					return '[' + text + '](' + url.href + hash + ')';
				}
			}
			const file = linked?.file ?? images.get(url.href);
			const href =
				file === page.file && hash
					? ''
					: file
						? path.posix.relative(path.posix.dirname(page.file), file)
						: url.href;
			return '[' + text + '](' + href + hash + ')';
		}
		if (name === 'strong' || name === 'b') return '**' + text + '**';
		if (name === 'em' || name === 'i') return '*' + text + '*';
		if (name === 'li')
			return '\n' + (node.parent.name === 'ol' ? '1. ' : '- ') + text.replaceAll('\n', '\n   ');
		if (name === 'blockquote') return '\n\n> ' + text.replaceAll('\n', '\n> ') + '\n\n';
		if (name === 'th' || name === 'td') return ' ' + text + ' |';
		if (name === 'tr') {
			const header = children.filter((child) => child.name === 'th').length;
			return '| ' + text + '\n' + (header ? '|' + ' --- |'.repeat(header) + '\n' : '');
		}
		return block.test(name) ? '\n\n' + text + '\n\n' : body;
	}
	const content = render(main).trim();
	page.ids = ids;
	if (!content) throw new Error('No static article found. JavaScript is not run.');
	const fallback = escapeText(title || path.posix.basename(page.file, '.md')).trim();
	return (h1 ? '' : '# ' + fallback + '\n\n') + content + '\n';
}

function pageName(url, base, names) {
	const relative = url.pathname.slice(base.length).replace(/\/$|\.html?$/i, '');
	const parts = relative.split('/').map((part) => {
		const slug =
			part
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, '-')
				.replace(/^-|-$/g, '')
				.slice(0, 100) || 'page';
		return !safePath(slug) ||
			/^(?:\d+-|(?:readme|content|index|agents|claude|gemini|skill|copilot-instructions)$)/.test(
				slug
			)
			? 'page-' + slug
			: slug;
	});
	const stem = parts.join('/');
	let file = stem + '.md';
	for (let n = 2; names.has(file); n++) file = stem + '-' + n + '.md';
	if (!safePath(file)) throw new Error('Unsupported page path.');
	names.add(file);
	return file;
}

async function websiteImport(start, maxPages, { report, download, save, skip }) {
	const base = /\.html?$/i.test(start.pathname)
		? path.posix.dirname(start.pathname).replace(/\/$/, '') + '/'
		: start.pathname.replace(/\/$/, '') + '/';
	const scope = (url) =>
		url.origin === start.origin &&
		publicUrl(url.href) &&
		(url.pathname.startsWith(base) || url.pathname === base.slice(0, -1));
	report.scope = start.origin + base;
	report.maxPages = maxPages;
	report.limitations.push(
		'Only static HTML, raster images and simple sanitized SVGs under the selected HTTPS path are downloaded. Scripts, authentication, queries and encoded paths are unsupported. Review formatting, navigation, heading IDs and links left on the original site.'
	);
	const queue = new Set([start.href]);
	const imageQueue = new Set();
	const pages = [];
	const links = new Map();
	const images = new Map();
	const names = new Set(['index.md']);
	for (const address of queue) {
		if (links.has(address)) continue;
		try {
			const { url, bytes, type } = await download(new URL(address), pageLimit, {
				scope,
				accept: 'text/html'
			});
			if (links.has(url.href)) {
				links.set(address, links.get(url.href));
				continue;
			}
			if (type !== 'text/html') throw new Error('Expected HTML.');
			const html = utf8.decode(bytes);
			const document = documentBody(html);
			const file = pages.length ? pageName(url, base, names) : 'index.md';
			const page = { url, html, file };
			// Reject empty applications before accepting their links as pages.
			markdown(document, page, links, images, () => {});
			pages.push(page);
			links.set(address, page);
			links.set(url.href, page);
			for (const anchor of findAll((node) => node.name === 'a', document.body.children)) {
				const next = destination(anchor.attribs.href, url)?.url;
				if (!next || !scope(next) || queue.has(next.href) || links.has(next.href)) continue;
				if (/\.[^/]+$/.test(next.pathname) && !/\.html?$/i.test(next.pathname)) {
					skip(next.href, 'Non-HTML link');
					continue;
				}
				if (queue.size >= maxPages) skip(next.href, 'Page limit');
				else queue.add(next.href);
			}
			for (const image of findAll((node) => node.name === 'img', document.main.children)) {
				const next = destination(image.attribs.src, url)?.url;
				if (!next || !scope(next) || !imageExt.test(next.pathname))
					skip(url.href, 'Omitted unsupported or out-of-scope image');
				else if (!imageQueue.has(next.href)) {
					if (imageQueue.size >= 100) skip(next.href, 'Image limit');
					else imageQueue.add(next.href);
				}
			}
		} catch (error) {
			if (!pages.length) throw error;
			skip(address, error.message);
		}
	}
	for (const address of imageQueue) {
		try {
			const url = new URL(address);
			const image = await download(url, imageLimit, { scope });
			const bytes = checkedImage(url.pathname, image);
			const name = path.posix
				.basename(url.pathname)
				.toLowerCase()
				.replace(/[^\w.-]/g, '-')
				.slice(-100);
			const file = 'images/' + (images.size + 1) + '-' + name;
			save(file, bytes, address, true);
			images.set(address, file);
		} catch (error) {
			skip(address, error.message);
		}
	}
	for (const page of pages) {
		const article = markdown(documentBody(page.html), page, links, images, skip);
		// Preserve historical paths relative to the selected site mount.
		// Local import can then propose redirects even for renamed files.
		const from = page.url.pathname.slice(base.length);
		const text = from
			? '---\npermalink: ' + JSON.stringify('/' + from) + '\n---\n\n' + article
			: article;
		save(page.file, Buffer.from(text), page.url.href, false);
	}
}

export async function remoteImport(args) {
	const [source, ...flags] = args;
	if (!publicUrl(source))
		throw new Error(
			'Use a public HTTPS URL with a literal path, without credentials, a port, query or fragment.'
		);
	const { values } = parseArgs({
		args: flags,
		options: {
			'out-dir': { type: 'string' },
			ref: { type: 'string' },
			path: { type: 'string' },
			'max-pages': { type: 'string' },
			json: { type: 'boolean' }
		}
	});
	const out = values['out-dir'];
	if (!out?.trim() || /[\p{Cc}\p{Bidi_Control}]/u.test(out))
		throw new Error('Specify --out-dir <new-directory>.');
	const root = path.resolve(out);
	if (
		await fs.lstat(root).catch((error) => {
			if (error.code !== 'ENOENT') throw error;
		})
	)
		throw new Error('--out-dir already exists. Choose a new directory.');
	const url = new URL(source);
	const github = url.hostname === 'github.com';
	if (!github && (values.ref !== undefined || values.path !== undefined))
		throw new Error('--ref and --path require a GitHub repository URL.');
	const maxPages = values['max-pages'] ?? '25';
	if (!/^(?:[1-9]\d?|100)$/.test(maxPages)) throw new Error('Choose --max-pages from 1 to 100.');
	const report = {
		source,
		kind: github ? 'github' : 'website',
		output: out,
		pages: [],
		images: [],
		skipped: [],
		skippedCount: 0,
		limitations: ['Review the imported content and its license before publishing.'],
		next: [
			"cd -- '" + out.replaceAll("'", "'\\''") + "'",
			'npx mark-static dev ./docs',
			'npx mark-static check ./docs',
			'npx mark-static import ./docs --guide'
		]
	};
	const files = new Map();
	const paths = new Set();
	let size = 0;
	function save(file, bytes, url, image) {
		const key = filenameKey(file);
		if (!safePath(file) || paths.has(key)) throw new Error('Unsafe or duplicate output path.');
		size += bytes.length;
		if (size > 32 * MiB) throw new Error('Output exceeds 32 MiB.');
		paths.add(key);
		files.set(file, bytes);
		(image ? report.images : report.pages).push({ url, file: 'docs/' + file });
	}
	function skip(source, reason) {
		report.skippedCount++;
		if (report.skipped.length < 500) report.skipped.push({ source, reason });
	}
	const context = { report, download: downloader(), save, skip };
	if (github) await githubImport(githubOptions(url, values), context);
	else await websiteImport(url, Number(maxPages), context);
	for (const file of paths)
		for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir))
			if (paths.has(dir)) throw new Error('Conflicting file and directory names.');

	// Reserve the final directory exclusively after validating the whole snapshot.
	// An existing directory, even an empty one or a symlink, must never be merged.
	await fs.mkdir(path.dirname(root), { recursive: true });
	await fs.mkdir(root, { mode: 0o700 });
	for (const [file, bytes] of files) {
		const target = path.join(root, 'docs', file);
		await fs.mkdir(path.dirname(target), { recursive: true });
		await fs.writeFile(target, bytes, { flag: 'wx' });
	}
	const json = JSON.stringify(report, null, 2);
	await fs.writeFile(path.join(root, reportFile), json + '\n', { flag: 'wx' });
	if (values.json) console.log(json);
	else {
		const count = (items, name) => items.length + ' ' + name + (items.length === 1 ? '' : 's');
		console.log(
			'Imported ' +
				count(report.pages, 'page') +
				' and ' +
				count(report.images, 'image') +
				' into ' +
				path.join(out, 'docs') +
				'.'
		);
		console.log('Imported from ' + report.scope + (report.commit ? ' at ' + report.commit : ''));
		if (report.skippedCount) console.log('Skipped ' + report.skippedCount + ' during import.');
		console.log('Review the import in ' + path.join(out, reportFile));
		for (const note of report.limitations) console.log(note);
		console.log('\nNext steps:\n  ' + report.next.join('\n  '));
	}
}
