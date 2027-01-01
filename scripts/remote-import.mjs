import { Buffer } from 'node:buffer';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import https from 'node:https';
import { BlockList } from 'node:net';
import path from 'node:path';
import { URL } from 'node:url';
import { parseArgs, TextDecoder } from 'node:util';
import { findAll, findOne, innerText } from 'domutils';
import { DomHandler, Parser } from 'htmlparser2';
import {
	githubAddress,
	instructionFile,
	markdownFile,
	publicUrl,
	safePath
} from '../src/lib/import-source.js';
import { manualFolders } from '../src/lib/manual-folders.js';
import { parseMarkdown } from '../src/lib/markdown/metadata.js';
import { isDraftSource, visibilityReason } from '../src/lib/visibility.js';
import { filenameKey } from './content-paths.mjs';
import { importSource, separateOutput } from './import-files.mjs';
import {
	exportArticle,
	exportPageName,
	htmlFiles,
	localLinks,
	localReference
} from './local-html.mjs';
import { staticSvg } from './static-svg.mjs';
import { markdownDigest, reconcileEdits } from './website-edits.mjs';

const MiB = 1024 * 1024;
const pageLimit = 2 * MiB;
const imageLimit = 5 * MiB;
const reportFile = 'mark-static-import.json';
const detailLimit = 500;
const checkpointFile = '.mark-static-resume.json';
const imageExt = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;
const sourceExt = /\.(?:mdx?|markdown)$/i;
const maxWebsitePages = 100;
const sha = /^[a-f0-9]{40}$/;
const utf8 = new TextDecoder('utf-8', { fatal: true });

class ImportLimit extends Error {}

function importProgress(json) {
	if (json || !process.stdout.isTTY || !process.stderr.isTTY) return () => {};
	let phase;
	let last;
	return (label, current, total) => {
		const now = Date.now();
		if (phase === label && current !== total && now - last < 750) return;
		phase = label;
		last = now;
		const count = current ? ' ' + current + (total ? ' of ' + total : '') : '';
		console.error(label + count + '…');
	};
}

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

// A checkpoint is local, opt-in and separate from the publishable Markdown.
// Only replay exact requests reached by normal discovery. Never let a cached
// URL expand the selected host, path, byte budget or set of output files.
async function resumeDownloads(directory, source) {
	const invalid = () => {
		throw new Error(
			'Invalid website checkpoint. Use the original URL and a trusted partial import directory.'
		);
	};
	const file = path.join(directory, checkpointFile);
	if (!(await exists(directory))?.isDirectory() || !(await exists(file))?.isFile()) invalid();
	const input = await fs.open(
		file,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
	);
	try {
		const stat = await input.stat();
		if (!stat.isFile() || stat.size > 46 * MiB) invalid();
		let data;
		try {
			data = JSON.parse(await input.readFile('utf8'));
		} catch {
			invalid();
		}
		if (
			data?.version !== 1 ||
			data.source !== source ||
			!Array.isArray(data.responses) ||
			data.responses.length > 200
		)
			invalid();
		const saved = new Map();
		const pages = new Set();
		for (const entry of data.responses) {
			if (
				!publicUrl(entry?.address) ||
				!publicUrl(entry.url) ||
				saved.has(entry.address) ||
				![
					'text/html',
					'text/plain',
					'image/svg+xml',
					'image/png',
					'image/jpeg',
					'image/gif',
					'image/webp',
					'image/avif'
				].includes(entry.type) ||
				typeof entry.body !== 'string' ||
				entry.body.length > 7 * MiB
			)
				invalid();
			if (entry.type === 'text/html') {
				if (pages.has(entry.url) || pages.size >= maxWebsitePages) invalid();
				pages.add(entry.url);
				const { markdown } = entry;
				if (
					markdown !== undefined &&
					(typeof markdown?.file !== 'string' ||
						!markdown.file.startsWith('docs/') ||
						!safePath(markdown.file.slice('docs/'.length)) ||
						!markdown.file.endsWith('.md') ||
						typeof markdown.sha256 !== 'string' ||
						!/^[a-f0-9]{64}$/.test(markdown.sha256))
				)
					invalid();
			}
			saved.set(entry.address, entry);
		}
		return saved;
	} finally {
		await input.close();
	}
}

// A website URL is the only user-controlled origin. GitHub endpoints are
// constructed below from validated identifiers, never taken from API responses.
function downloader(saved, report) {
	const deadline = globalThis.AbortSignal.timeout(120_000);
	let remaining = 32 * MiB;
	return async function download(url, limit, { scope, accept = '*/*' } = {}) {
		const cached = saved?.get(url.href);
		if (cached) {
			const target = new URL(cached.url);
			const bytes = Buffer.from(cached.body, 'base64');
			if (
				!scope?.(url) ||
				!scope(target) ||
				!bytes.length ||
				bytes.toString('base64') !== cached.body ||
				bytes.length > Math.min(remaining, limit)
			)
				throw new Error('Invalid cached website response.');
			remaining -= bytes.length;
			report.reusedDownloads++;
			return { url: target, bytes, type: cached.type };
		}
		const signal = globalThis.AbortSignal.any([deadline, globalThis.AbortSignal.timeout(12_000)]);
		for (let redirects = 0; redirects <= 3; redirects++) {
			signal.throwIfAborted();
			if (remaining <= 0) throw new ImportLimit('Reached the 32 MiB import limit.');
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
				if (length > Math.min(limit, remaining))
					throw new ImportLimit('Download exceeds size limit.');
				let size = 0;
				const parts = [];
				for await (const chunk of response) {
					size += chunk.length;
					remaining -= chunk.length;
					if (size > limit || remaining < 0) throw new ImportLimit('Download exceeds size limit.');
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

function shellPath(file) {
	return /^[\w./-]+$/.test(file) ? file : "'" + file.replaceAll("'", "'\\''") + "'";
}

function githubLimit(reason, { project, file, folder }, { commit, scope = file ?? folder }) {
	const target = scope ? ' ' + shellPath(scope === '.' ? '.' : './' + scope) : '';
	const checkout = './' + project.split('/')[1] + '-checkout';
	const selected = scope && scope !== '.' ? checkout + '/' + scope : checkout;
	// Use only the validated GitHub project and resolved commit. Keep npx
	// outside the clone so repository dependencies never supply the CLI.
	return new Error(
		reason +
			' Select a smaller folder with --path or run npx mark-static dev' +
			target +
			' --no-config in a trusted local checkout.\n' +
			'For a new checkout, choose an unused directory and run:\n  ' +
			`git clone --filter=blob:none --no-checkout -- https://github.com/${project}.git ${checkout}` +
			` && git -C ${checkout} checkout --detach ${commit}\n` +
			'Review the selected content before previewing it from here:\n  ' +
			'npx mark-static dev ' +
			shellPath(selected) +
			' --no-config'
	);
}

function githubFolder(entries) {
	const paths = entries
		.filter(
			({ type, mode, path }) =>
				type === 'blob' &&
				mode === '100644' &&
				(markdownFile.test(path) || /(?:^|\/)book\.toml$/.test(path)) &&
				safePath(path) &&
				!instructionFile.test(path) &&
				!isDraftSource(path)
		)
		.map((entry) => entry.path);
	const candidates = manualFolders(paths);
	if (candidates.length > 1) {
		const choices = candidates.slice(0, 20).map(({ path, pages, samples }) => {
			const count = pages + ' Markdown file' + (pages === 1 ? '' : 's');
			return '--path ' + shellPath(path) + ' (' + count + ', e.g. ' + samples.join(', ') + ')';
		});
		throw new Error(
			'Multiple documentation folders. Choose a folder before downloading files.\n  ' +
				choices.join('\n  ') +
				(candidates.length > choices.length ? '\n  …' : '')
		);
	}
	return candidates[0]?.path;
}

function githubVisibility(bytes, file) {
	const markdown = utf8.decode(bytes);
	if (markdown.includes('\0')) throw new Error('Expected UTF-8 Markdown.');
	let data;
	try {
		data = parseMarkdown(markdown, file).data;
	} catch {
		// Parser errors can quote private source text.
		throw new Error('Invalid frontmatter in ' + file + '.');
	}
	const reason = visibilityReason(data, file);
	if (reason?.startsWith('invalid ')) throw new Error(file + ': ' + reason + '.');
	return reason;
}

async function githubImport(
	{ project, ref, folder, file: requested },
	{ report, download, save, skip, progress }
) {
	progress('Resolving GitHub revision');
	const api = 'https://api.github.com/repos/' + project;
	const resolved = await download(new URL(api + '/commits/' + encodeURIComponent(ref)), 1024, {
		accept: 'application/vnd.github.sha'
	});
	const commit = utf8.decode(resolved.bytes).trim();
	if (!sha.test(commit)) throw new Error('GitHub did not return a commit for this ref.');
	report.commit = commit;
	progress('Checking GitHub files');
	report.ref = ref;
	report.limitations.push(
		requested
			? 'Only the requested Markdown file is copied. Check links to other pages and images.'
			: 'Only regular public .md and .markdown files, raster images and simple sanitized SVGs are copied. Check links to files outside the selected folder, MDX and generated content.'
	);
	async function tree(id, recursive) {
		const url = new URL(api + '/git/trees/' + id + (recursive ? '?recursive=1' : ''));
		const response = await download(url, 8 * MiB, { accept: 'application/vnd.github+json' });
		const data = JSON.parse(utf8.decode(response.bytes));
		if (data.truncated || !Array.isArray(data.tree))
			throw new ImportLimit('Incomplete GitHub tree.');
		return data.tree;
	}
	// Walk explicit directories one level at a time so monorepos need not fit
	// in one recursive tree. Do not follow symlinks or submodules.
	if (requested) folder = path.posix.dirname(requested);
	let id = commit;
	if (folder && folder !== '.') {
		for (const segment of folder.split('/')) {
			const entry = (await tree(id, false)).find((item) => item.path === segment);
			if (entry?.type !== 'tree' || (entry.mode && entry.mode !== '040000') || !sha.test(entry.sha))
				throw new Error('GitHub folder not found. Check --ref and --path.');
			id = entry.sha;
		}
	}
	// A blob link still needs its parent's tree to verify mode and size. Never
	// inventory descendants or fall back to another document on a miss.
	const entries = await tree(id, !requested);
	const filename = requested && path.posix.basename(requested);
	let prefix = '';
	const automatic = folder === undefined;
	if (automatic) {
		const detected = githubFolder(entries);
		folder = detected ?? '.';
		if (detected) prefix = detected + '/';
		else
			report.limitations.push(
				'No conventional docs folder found. Imported root documents and common image folders. Use --path . for a whole documentation repository.'
			);
	}
	report.scope = requested ?? folder;
	const selected = [];
	for (const entry of entries) {
		if (requested && entry.path !== filename) continue;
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
		if (!image && !markdownFile.test(file)) {
			if (/\.(?:mdx|mdown|mkd|rst|adoc|asciidoc)$/i.test(file))
				skip(safePath(file) ? file : undefined, 'Unsupported format');
			continue;
		}
		if (!safePath(file)) {
			skip(undefined, 'Unsafe path');
			continue;
		}
		if (entry.type !== 'blob' || entry.mode !== '100644') {
			skip(file, 'Executable, symlink or other non-regular file');
			continue;
		}
		if (instructionFile.test(file)) {
			skip(file, 'Instruction file');
			continue;
		}
		if (isDraftSource(requested ?? file)) {
			skip(file, 'draft');
			continue;
		}
		const limit = image ? imageLimit : pageLimit;
		if (!Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > limit) {
			if (requested && entry.size > limit)
				throw new ImportLimit('Requested GitHub file exceeds size limit.');
			skip(file, 'Empty or oversized file');
			continue;
		}
		selected.push({ file, image, limit, size: entry.size });
		if (selected.length > 250) throw new ImportLimit('Over 250 files.');
	}
	if (!selected.some((item) => !item.image))
		throw new Error(
			requested
				? 'Requested GitHub file is missing, excluded or not a regular Markdown file.'
				: 'No Markdown found. Select a folder with --path.'
		);
	if (selected.reduce((total, entry) => total + entry.size, 0) > 32 * MiB)
		throw new ImportLimit('Selected files exceed the 32 MiB import limit.');
	let attempted = 0;
	for (const { file, image, limit, size } of selected) {
		progress('Downloading GitHub file', ++attempted, selected.length);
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
			else {
				const reason = githubVisibility(response.bytes, requested ?? file);
				if (reason) {
					skip(file, reason);
					continue;
				}
			}
		} catch (error) {
			if (!image) throw error;
			skip(file, error.message);
			continue;
		}
		save(file, response.bytes, url.href, image);
	}
	if (!report.pages.length) throw new Error('No public Markdown found in the selected source.');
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

function documentBody(html, local = false) {
	const document = new BoundedDocument();
	new Parser(document).end(html);
	const first = (name) => findOne((node) => node.name === name, document.root.children);
	// Titles in SVGs, templates and hidden subtrees are not page metadata.
	const titleNode = findOne(
		(node) =>
			node.name === 'title' &&
			(node.parent === document.root || node.parent.name === 'head' || node.parent.name === 'html'),
		document.root.children
	);
	const title = innerText(titleNode ?? []).trim();
	// Navigation can lead to otherwise unlinked articles. Hidden elements,
	// embedded documents and form controls must never initiate downloads.
	function visible(node) {
		if (!node.children) return true;
		if (
			ignored.test(node.name) ||
			node.attribs?.hidden !== undefined ||
			node.attribs?.['aria-hidden']?.toLowerCase() === 'true' ||
			/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(node.attribs?.style) ||
			(local && node.name === 'nav')
		)
			return false;
		node.children = node.children.filter(visible);
		return true;
	}
	visible(document.root);
	const body = first('body') ?? document.root;
	const main = first('main') ?? first('article') ?? body;
	return local ? exportArticle({ body, main, title }) : { body, main, title };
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
	/^(?:head|title|script|style|template|noscript|iframe|object|embed|applet|video|audio|svg|canvas|form|input|button|select|textarea|footer)$/;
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

function codeFence(code, minimum) {
	let length = minimum;
	for (const match of code.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
	return '`'.repeat(length);
}

// Prism, Expressive Code and Shiki paint whole rows. A row can already
// contain its own break or have a literal newline between it and the next.
// Prism puts "line-numbers" on the entire pre. Only its separate
// line-numbers-rows element is decoration.
const gutter =
	/(?:^|\s)(?:gutter|linenos?|line-number|line-numbers-rows|codeLineNumber_\w+)(?:\s|$)/;
const codeRow = (node) =>
	!gutter.test(node.attribs?.class) &&
	(/^(?:div|li|tr)$/.test(node.name) ||
		/(?:^|\s)(?:token-line|ec-line|line|code-line)(?:\s|$)/.test(node.attribs?.class));

function codeBlock(pre, page, report, block) {
	let reconstructed = false;
	let warning;
	function read(node) {
		if (node.type === 'text') return node.data.replace(/\r\n?/g, '\n');
		if (node.name === 'br') {
			reconstructed = true;
			return '\n';
		}
		if (!node.children || (node !== pre && gutter.test(node.attribs?.class))) return '';
		if (node.name === 'table') warning = 'Check column spacing in a table of code.';
		if (node.name === 'img') warning = 'Image omitted from preformatted code.';
		if (!node.children.some(codeRow)) return node.children.map(read).join('');
		reconstructed = true;
		const lines = [];
		let afterRow = false;
		for (const child of node.children) {
			const value = read(child);
			if (codeRow(child)) {
				if (lines.length && !lines.at(-1).endsWith('\n')) lines.push('\n');
				lines.push(value.endsWith('\n') ? value : value + '\n');
				afterRow = true;
			} else if (child.name === 'br') {
				if (!afterRow) lines.push('\n');
				afterRow = false;
			} else if (value.trim()) {
				// Mixed text and line wrappers have no reliable visual boundary.
				warning ??= 'Check line breaks between raw text and highlighted rows.';
				lines.push(value);
				afterRow = false;
			} else if (afterRow && value.includes('\n')) {
				// One literal separator duplicates the row boundary. Any
				// additional breaks are empty lines in the sample.
				const extra = value.replace(/[^\n]/g, '').slice(1);
				if (extra) lines.push(extra);
			}
		}
		return lines.join('');
	}
	const code = read(pre);
	if (report) {
		report.code.blocks++;
		if (reconstructed) report.code.reconstructed++;
		if (warning) {
			report.code.warnings++;
			if (report.codeWarnings.length < detailLimit)
				report.codeWarnings.push({
					file: 'docs/' + page.file,
					block,
					reason: warning
				});
		}
	}
	const fence = codeFence(code, 3);
	const language =
		[pre.children.find((child) => child.name === 'code'), pre]
			.map(
				(node) =>
					/(?:^|\s)language-([\w.+-]+)(?=\s|$)/.exec(node?.attribs.class)?.[1] ??
					/^[\w.+-]+$/.exec(node?.attribs['data-language'] ?? '')?.[0]
			)
			.find(Boolean) ?? '';
	return '\n\n' + fence + language + '\n' + code.replace(/\n$/, '') + '\n' + fence + '\n\n';
}

// Some generators leave Markdown hrefs intact while serving a sibling page
// such as install.md at /install/. Index only downloaded URLs, including
// redirects. Slugified filenames can collide and are never evidence.
function articleLinks(links, scope, base, discovered) {
	const stem = (url) =>
		url.pathname.replace(/(?:\/index)?\.(?:html?|mdx?|markdown)$|\/$/i, '') || '/';
	const routes = new Map();
	for (const [address, page] of links) {
		const key = stem(new URL(address));
		routes.set(key, routes.has(key) && routes.get(key) !== page ? null : page);
	}
	// A known but unavailable child must not fall through to a sibling
	// with the same name elsewhere in the manual (or vice versa).
	for (const address of discovered)
		if (!links.has(address)) routes.set(stem(new URL(address)), null);
	return (url, href, page) => {
		const exact = links.get(url.href);
		if (exact || !sourceExt.test(url.pathname) || !scope(url)) return exact;
		const child = routes.get(stem(url));
		if (
			!page.url.pathname.endsWith('/') ||
			page.url.pathname === base ||
			/^(?:\/|\.\.\/|[a-z][\w+.-]*:)/i.test(href)
		)
			return child;
		// Try the original file's directory as well as the browser's URL.
		// A bare index.md in deploy.md names the sibling landing page.
		const sibling = destination(href, page.url.href.slice(0, -1))?.url;
		if (!sibling || !scope(sibling)) return child;
		const peer = routes.get(stem(sibling));
		if (peer === undefined || child === peer) return child;
		if (
			child === undefined ||
			(child === page && /^(?:\.\/)?index\.(?:mdx?|markdown)(?:#|$)/i.test(href))
		)
			return peer;
		return null;
	};
}

function markdown(
	{ main, title, format },
	page,
	{ resolveLink, images, skip = () => {}, report, collectImage }
) {
	let h1 = false;
	let blockNumber = 0;
	const ids = new Set();
	// Only the final conversion knows which links were actually localized.
	function originalLink(url, hash, reason) {
		if (!report || url.origin !== page.url.origin) return;
		report.dependencyCount++;
		if (report.dependencies.length < detailLimit) {
			reason ??=
				report.skipped.find((item) => item.source === url.href)?.reason ??
				'Destination not imported';
			report.dependencies.push({ file: 'docs/' + page.file, url: url.href + hash, reason });
		}
	}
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
		if (!children || name === 'nav' || (name === 'aside' && format !== 'notion')) return '';
		if (name === 'br') return '  \n';
		if (name === 'hr') return '\n\n---\n\n';
		if (
			name === 'pre' ||
			(name === 'code' && children.some((child) => child.name === 'br' || codeRow(child)))
		)
			return codeBlock(node, page, report, ++blockNumber);
		if (name === 'code') {
			const code = innerText(node).replace(/\r\n?|\n/g, ' ');
			if (!code) return '';
			const fence = codeFence(code, 1);
			return fence + (/^ +$/.test(code) ? code : ' ' + code + ' ') + fence;
		}
		if (name === 'img') {
			const image = page.local
				? localReference(attribs.src, page.url.href)
				: destination(attribs.src, page.url);
			collectImage?.(image?.url.href);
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
			const target =
				page.local && !/^https:\/\//i.test(attribs.href)
					? localReference(attribs.href, page.url.href)
					: destination(attribs.href, page.local ? undefined : page.url);
			if (!target) {
				skip(page.url.href, 'Omitted unsafe or query-bearing link');
				return body;
			}
			const { url } = target;
			let { hash } = target;
			if (hash && /^([#¶§]|\\#|🔗)$/.test(text)) return '';
			const linked = resolveLink?.(url, attribs.href, page);
			if (hash && linked) {
				let id;
				try {
					id = decodeURIComponent(hash.slice(1));
				} catch {
					// Keep an unknown fragment on the original site for review.
				}
				if (target.local && !linked.ids.has(id)) {
					skip(page.url.href, 'Heading unavailable in the imported page');
					hash = '';
				} else if (!linked.ids.has(id)) {
					originalLink(url, hash, 'Heading unavailable in the imported page');
					skip(
						url.href + hash,
						'Heading unavailable in the imported page. Link kept on the original site.'
					);
					return '[' + text + '](' + url.href + hash + ')';
				}
			}
			const file = linked?.file ?? images.get(url.href);
			if (target.local && !file) {
				skip(page.url.href, 'Local destination unavailable');
				return body;
			}
			if (!file) originalLink(url, hash);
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
		if (name === 'li') {
			// Extra list indentation becomes part of a fenced example.
			const marker = node.parent.name === 'ol' ? '1. ' : '- ';
			return '\n' + marker + text.replaceAll('\n', '\n' + ' '.repeat(marker.length));
		}
		if (name === 'blockquote' || name === 'aside')
			return '\n\n> ' + text.replaceAll('\n', '\n> ') + '\n\n';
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

function pageName(pathname, names) {
	const relative = pathname.replace(/\/$|\.html?$/i, '');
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

function imageName(pathname, number) {
	const name = path.posix
		.basename(pathname)
		.toLowerCase()
		.replace(/[^\w.-]/g, '-')
		.slice(-100);
	return 'images/' + number + '-' + name;
}

async function websiteImport(
	start,
	maxPages,
	{ report, download, save, skip, checkpoint, progress }
) {
	function remember(address, url, type, bytes) {
		if (!checkpoint) return;
		const entry = { address, url: url.href, type, body: Buffer.from(bytes).toString('base64') };
		checkpoint.push(entry);
		return entry;
	}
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
	const limited = new Set();
	const imageQueue = new Set();
	const pages = [];
	const links = new Map();
	const images = new Map();
	const names = new Set(['index.md']);
	let failed = false;
	let attempted = 0;
	for (const address of queue) {
		if (links.has(address)) continue;
		progress('Reading website page', ++attempted);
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
			const file = pages.length ? pageName(url.pathname.slice(base.length), names) : 'index.md';
			const page = { url, html, file };
			// Reject empty applications before accepting their links as pages.
			markdown(document, page, { images });
			pages.push(page);
			page.snapshot = remember(address, url, type, bytes);
			links.set(address, page);
			links.set(url.href, page);
			for (const anchor of findAll((node) => node.name === 'a', document.body.children)) {
				const next = destination(anchor.attribs.href, url)?.url;
				if (!next || !scope(next) || queue.has(next.href) || links.has(next.href)) continue;
				// Resolve source links after discovery, without fetching Markdown.
				if (sourceExt.test(next.pathname)) continue;
				if (/\.[^/]+$/.test(next.pathname) && !/\.html?$/i.test(next.pathname)) {
					skip(next.href, 'Non-HTML link');
					continue;
				}
				if (queue.size >= maxPages) {
					// Count distinct candidates separately from repeated references.
					if (queue.size + limited.size <= maxWebsitePages) limited.add(next.href);
					skip(next.href, 'Page limit');
				} else queue.add(next.href);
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
			failed = true;
			skip(address, error.message);
		}
	}
	attempted = 0;
	for (const address of imageQueue) {
		progress('Reading website image', ++attempted, imageQueue.size);
		try {
			const url = new URL(address);
			const image = await download(url, imageLimit, { scope });
			const bytes = checkedImage(url.pathname, image);
			const file = imageName(url.pathname, images.size + 1);
			save(file, bytes, address, true);
			images.set(address, file);
			remember(address, image.url, image.type, bytes);
		} catch (error) {
			failed = true;
			skip(address, error.message);
		}
	}
	report.discoveredPageUrls = queue.size + limited.size;
	if (report.discoveredPageUrls > maxWebsitePages)
		report.limitations.push(
			'The website exceeds the 100-page URL limit. Import smaller sections separately or use the original Markdown folder.'
		);
	if (limited.size ? maxPages < maxWebsitePages : failed) report.retry = await websiteRetry(report);
	if (checkpoint && report.retry) {
		report.retry.resume = report.retry.command + ' --resume-from ' + shellPath(report.output);
		report.retry.replay =
			'Resuming carries over edits to public Markdown pages when the generated page is unchanged. Check edits.conflicts in the new report. ' +
			report.retry.replay;
		report.limitations.push(
			'The private checkpoint ' +
				checkpointFile +
				' contains original public HTML and checked images. Keep it out of version control and public output. Remove it when finished.'
		);
	}
	const resolveLink = articleLinks(links, scope, base, [...queue, ...limited]);
	for (const page of pages) {
		const document = documentBody(page.html);
		// Count unresolved source links from navigation too, even though
		// navigation itself is left out of the converted article.
		const sourceLink = (node) =>
			node.name === 'a' && sourceExt.test(node.attribs.href?.split('#', 1)[0]);
		for (const { attribs } of findAll(sourceLink, document.body.children)) {
			const target = destination(attribs.href, page.url)?.url;
			if (!target || !scope(target)) continue;
			const linked = resolveLink(target, attribs.href, page);
			if (!linked) skip(target.href, linked === null ? 'Ambiguous Markdown link' : 'Non-HTML link');
		}
		const article = markdown(document, page, { resolveLink, images, skip, report });
		// Preserve historical paths relative to the selected site mount.
		// Local import can then propose redirects even for renamed files.
		const from = page.url.pathname.slice(base.length);
		const text = '---\npermalink: ' + JSON.stringify('/' + from) + '\n---\n\n' + article;
		const bytes = Buffer.from(text);
		save(page.file, bytes, page.url.href, false);
		// Record only generated content, before carrying over any local edits.
		if (page.snapshot)
			page.snapshot.markdown = { file: 'docs/' + page.file, sha256: markdownDigest(bytes) };
	}
}

async function htmlImport(input, output, maxPages, { report, save, skip, progress }) {
	progress('Checking local HTML export');
	const source = await htmlFiles(input, output, maxPages, report, skip);
	report.limitations.push(
		'Converted local static HTML and referenced images only. No scripts ran and no network requests were made. Check page titles, links, navigation and formatting before publishing.'
	);
	const names = new Set(['index.md']);
	const pages = [];
	const formats = new Set();
	const imageQueue = new Set();
	const images = new Map();
	for (const [index, address] of source.files.entries()) {
		progress('Reading HTML file', index + 1, source.files.length);
		try {
			const html = utf8.decode(await source.read(address, pageLimit));
			if (html.includes('\0')) throw new Error('Expected UTF-8 HTML.');
			const document = documentBody(html, true);
			const file = pages.length
				? pageName(exportPageName(address, document.format), names)
				: 'index.md';
			const page = { url: { href: address }, local: true, html, file };
			// Discover only images that survive the conversion. Navigation, code
			// samples and metadata can contain unrelated or private resources.
			const wanted = new Set();
			markdown(document, page, { images, collectImage: (file) => wanted.add(file) });
			for (const file of wanted) {
				if (!file || !imageExt.test(file))
					skip(address, 'Omitted unsupported or out-of-scope image');
				else if (!imageQueue.has(file)) {
					if (imageQueue.size >= 100) skip(file, 'Image limit');
					else imageQueue.add(file);
				}
			}
			pages.push(page);
			if (document.format) formats.add(document.format);
		} catch (error) {
			if (source.single) throw error;
			skip(address, error.code ? 'Unreadable or invalid HTML' : error.message);
		}
	}
	if (!pages.length)
		throw new Error('No readable public static HTML pages in the selected export.');
	if (formats.size === 1) report.exportFormat = [...formats][0];
	let attempted = 0;
	for (const address of imageQueue) {
		progress('Reading local image', ++attempted, imageQueue.size);
		let image;
		try {
			const bytes = await source.read(address, imageLimit);
			const ext = path.posix.extname(address).slice(1).toLowerCase();
			const type = 'image/' + (ext === 'svg' ? 'svg+xml' : ext === 'jpg' ? 'jpeg' : ext);
			image = checkedImage(address, { type, bytes });
		} catch (error) {
			skip(address, error.code ? 'Unreadable image' : error.message);
			continue;
		}
		const file = imageName(address, images.size + 1);
		save(file, image, address, true);
		images.set(address, file);
	}
	const resolveLink = localLinks(pages, source.inventory);
	for (const page of pages) {
		const article = markdown(documentBody(page.html, true), page, {
			resolveLink,
			images,
			skip,
			report
		});
		// Literal leading rules must never become YAML metadata in the copy.
		save(page.file, Buffer.from(article.replace(/^---/, '\\---')), page.url.href, false);
	}
}

async function exists(file) {
	return fs.lstat(file).catch((error) => {
		if (error.code !== 'ENOENT') throw error;
	});
}

// A retry is a fresh snapshot. Never merge remote files into a working
// project or run commands from a downloaded report.
async function websiteRetry({ output, source, maxPages, discoveredPageUrls }) {
	const stem = path.join(path.dirname(output), path.basename(output) + '-retry');
	let next = stem;
	for (let i = 2; await exists(next); i++) {
		if (i > 100) return;
		next = stem + '-' + i;
	}
	if (next.startsWith('-')) next = '.' + path.sep + next;
	const limit = Math.min(maxWebsitePages, Math.max(maxPages, discoveredPageUrls));
	return {
		output: next,
		maxPages: limit,
		command: `npx mark-static import ${shellPath(source)} --out-dir ${shellPath(next)} --max-pages ${limit}`,
		replay:
			'For a fresh retry, compare the two projects and transfer edits manually. In the new project, replay saved choices with npx mark-static import ./docs --review-file ../mark-static-repairs.json --dry-run. Adjust the file path and repeat your original options. Rebuild the review if any choices are stale.'
	};
}

const projectOptions = {
	'out-dir': { type: 'string' },
	'max-pages': { type: 'string' },
	json: { type: 'boolean' }
};

export async function localHtmlImport(args) {
	const { positionals, values } = parseArgs({
		args,
		allowPositionals: true,
		options: { ...projectOptions, html: { type: 'boolean' } }
	});
	const [input] = positionals;
	if (
		positionals.length !== 1 ||
		!input.trim() ||
		/[\p{Cc}\p{Bidi_Control}]|^[a-z][\w+.-]*:\/\//iu.test(input)
	)
		throw new Error('Choose a local HTML file or export folder.');
	return importProject(input, values, 'html');
}

export async function remoteImport(args) {
	const [address, ...flags] = args;
	const github = /^https:\/\/(?:github\.com|raw\.githubusercontent\.com)(?:[/?#]|$)/i.test(address);
	if (!github && !publicUrl(address))
		throw new Error(
			'Use a public HTTPS URL with a literal path, without credentials, a port, query or fragment.'
		);
	const { values } = parseArgs({
		args: flags,
		options: {
			...projectOptions,
			ref: { type: 'string' },
			path: { type: 'string' },
			resumable: { type: 'boolean' },
			'resume-from': { type: 'string' }
		}
	});
	return importProject(address, values, github ? 'github' : 'website');
}

async function importProject(address, values, kind) {
	const github = kind === 'github';
	const local = kind === 'html';
	const out = values['out-dir'];
	if (!out?.trim() || /[\p{Cc}\p{Bidi_Control}]/u.test(out))
		throw new Error('Specify --out-dir <new-directory>.');
	const root = path.resolve(out);
	if (await exists(root)) throw new Error('--out-dir already exists. Choose a new directory.');
	const remote = github && githubAddress(address, values);
	const source = remote ? remote.url.split('#')[0] : local ? undefined : address;
	if (!github && (values.ref !== undefined || values.path !== undefined))
		throw new Error('--ref and --path require a GitHub repository URL.');
	const maxPages = values['max-pages'] ?? '25';
	if (!/^[1-9]\d*$/.test(maxPages) || Number(maxPages) > maxWebsitePages)
		throw new Error('Choose --max-pages from 1 to 100.');
	const report = {
		source,
		kind,
		output: out,
		pages: [],
		images: [],
		skipped: [],
		skippedCount: 0,
		dependencies: [],
		dependencyCount: 0,
		code: { blocks: 0, reconstructed: 0, warnings: 0 },
		codeWarnings: [],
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
		if (report.skipped.length < detailLimit) report.skipped.push({ source, reason });
	}
	const from = values['resume-from'];
	if (values.resumable && from !== undefined)
		throw new Error('Use --resumable on the first import and --resume-from on later attempts.');
	if (from !== undefined && (!from.trim() || /[\p{Cc}\p{Bidi_Control}]/u.test(from)))
		throw new Error('Choose a partial website import directory for --resume-from.');
	const resumable = values.resumable || from !== undefined;
	if (resumable && github) throw new Error('Download checkpoints are for website imports only.');
	const previous = from ? (await importSource(from)).root : undefined;
	if (previous) await separateOutput(previous, root);
	const saved = previous ? await resumeDownloads(previous, source) : undefined;
	if (saved) report.reusedDownloads = 0;
	const checkpoint = resumable ? [] : undefined;
	const progress = importProgress(values.json);
	const context = { report, save, skip, checkpoint, progress };
	if (local) await htmlImport(address, root, Number(maxPages), context);
	else {
		context.download = downloader(saved, report);
		if (github) {
			try {
				await githubImport(remote, context);
			} catch (error) {
				if (error instanceof ImportLimit && report.commit)
					throw githubLimit(error.message, remote, report);
				throw error;
			}
		} else await websiteImport(new URL(source), Number(maxPages), context);
	}
	let comparable;
	if (saved) {
		progress('Checking previous edits');
		comparable = await reconcileEdits(previous, saved, report, files, pageLimit, 32 * MiB - size);
	}
	report.partial = Boolean(
		report.skippedCount ||
		report.dependencyCount ||
		report.code.warnings ||
		report.edits?.conflicts.length
	);
	for (const file of paths)
		for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir))
			if (paths.has(dir)) throw new Error('Conflicting file and directory names.');

	// Reserve the final directory exclusively after validating the whole snapshot.
	// An existing directory, even an empty one or a symlink, must never be merged.
	progress('Writing new project');
	await fs.mkdir(path.dirname(root), { recursive: true });
	await fs.mkdir(root, { mode: 0o700 });
	if (report.retry?.resume) {
		await fs.writeFile(
			path.join(root, checkpointFile),
			JSON.stringify({ version: 1, source, responses: checkpoint }),
			{ flag: 'wx', mode: 0o600 }
		);
	}
	for (const [file, bytes] of files) {
		const target = path.join(root, 'docs', file);
		await fs.mkdir(path.dirname(target), { recursive: true });
		await fs.writeFile(target, bytes, { flag: 'wx' });
	}
	const json = JSON.stringify(report, null, 2);
	await fs.writeFile(path.join(root, reportFile), json + '\n', { flag: 'wx' });
	if (values.json) console.log(json);
	else {
		const count = (n, name) => n + ' ' + name + (n === 1 ? '' : 's');
		console.log(
			'Imported ' +
				count(report.pages.length, 'page') +
				' and ' +
				count(report.images.length, 'image') +
				' into ' +
				path.join(out, 'docs') +
				'.'
		);
		console.log('Imported from ' + report.scope + (report.commit ? ' at ' + report.commit : ''));
		if (report.partial) console.log('Partial import. Review before publishing.');
		if (report.exportFormat)
			console.log(
				'Detected ' + (report.exportFormat === 'notion' ? 'Notion' : 'Confluence') + ' HTML export.'
			);
		if (report.discoveredPageUrls > report.maxPages)
			console.log(
				`Found at least ${report.discoveredPageUrls} distinct ${local ? 'HTML files' : 'page URLs'}. The current limit is ${report.maxPages}.`
			);
		if (report.skippedCount) console.log('Skipped ' + report.skippedCount + ' during import.');
		if (report.dependencyCount)
			console.log(
				'Kept ' + count(report.dependencyCount, 'link') + ' pointing to the original site.'
			);
		if (report.code.blocks)
			console.log('Converted ' + count(report.code.blocks, 'code block') + '.');
		if (report.code.warnings)
			console.log('Check formatting in ' + count(report.code.warnings, 'code block') + '.');
		console.log('Review the import in ' + path.join(out, reportFile));
		if (saved) {
			console.log(
				'Reused ' + count(report.reusedDownloads, 'download') + ' from the original snapshot.'
			);
			console.log('Preserved edits in ' + count(report.edits.preserved.length, 'page') + '.');
			if (report.edits.conflicts.length)
				console.log('Review ' + count(report.edits.conflicts.length, 'edit conflict') + '.');
			if (comparable.length) {
				console.log(
					'Compare the new conversion with your edits before changing folders. Lines marked + are yours.'
				);
				for (const file of comparable) {
					const current = shellPath(path.join(out, file));
					const edited = shellPath(path.join(from, file));
					console.log(
						'  git diff --no-index --no-ext-diff --no-textconv -- ' + current + ' ' + edited
					);
				}
			}
		}
		if (report.retry) {
			if (report.retry.resume)
				console.log('Resume the original snapshot in a new directory:\n  ' + report.retry.resume);
			console.log(
				'Retry from here in a new directory before changing folders:\n  ' + report.retry.command
			);
			console.log(report.retry.replay);
		}
		for (const note of report.limitations) console.log(note);
		console.log('\nNext steps:\n  ' + report.next.join('\n  '));
	}
}
