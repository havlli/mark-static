import { staticSvg } from '../../scripts/static-svg.mjs';
import { marked } from 'marked';
import { parseDocument } from 'htmlparser2';
import { findAll, innerText } from 'domutils';
import GithubSlugger from 'github-slugger';
import { escapeHtml } from '../lib/markdown/blocks.js';
import { fileBytes } from './try-files.js';
import { markdown } from './try-input.js';

const tags = new Set(
	'p strong em del s b i kbd mark sub sup code pre blockquote ol ul li table thead tbody tr th td details summary h1 h2 h3 h4 h5 h6'.split(
		' '
	)
);

function imageData(path, bytes) {
	let type = path.split('.').pop().toLowerCase();
	if (type === 'svg') {
		bytes = staticSvg(bytes);
		if (!bytes) return;
		type = 'svg+xml';
	} else {
		if (type === 'jpg') type = 'jpeg';
		const header = String.fromCharCode(...bytes.subarray(0, 12));
		if (type === 'jpeg' && !header.startsWith('\xff\xd8\xff')) return;
		if (type === 'png' && !header.startsWith('\x89PNG\r\n\x1a\n')) return;
		if (type === 'gif' && !/^GIF8[79]a/.test(header)) return;
		if (type === 'webp' && !/^RIFF....WEBP/s.test(header)) return;
	}
	let binary = '';
	for (let i = 0; i < bytes.length; i += 8192)
		binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
	return 'data:image/' + type + ';base64,' + globalThis.btoa(binary);
}

function localTarget(source, url) {
	if (!url || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url)) return;
	try {
		const [file, hash = ''] = url.split(/#(.*)/s);
		const target = decodeURIComponent(file.split('?')[0]).normalize();
		const parts = target.startsWith('/') ? [] : source.split('/').slice(0, -1);
		for (const part of target.split('/')) {
			if (!part || part === '.') continue;
			if (part === '..') {
				if (!parts.length) return;
				parts.pop();
			} else parts.push(part);
		}
		return { path: target ? parts.join('/') : source, hash: decodeURIComponent(hash) };
	} catch {
		return;
	}
}

// Escape the delimiter as well as URI punctuation so no page ID can
// ever be mistaken for another page's heading, regardless of sort order.
export function pageId(path) {
	return (
		'page-' +
		encodeURIComponent(path.normalize())
			.replace(/[!'()*~-]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
			.replaceAll('%', '~')
	);
}

// Earlier readers assigned IDs by position. Import only their navigation
// pairs, never its script, page bodies or unchecked HTML attributes.
export async function legacyLinks(file) {
	if (file.size > 64 * 1024 * 1024)
		throw new Error('Choose a previous reader HTML file up to 64 MB.');
	const nav = (await file.text()).match(/<nav aria-label="Pages">([\s\S]*?)<\/nav>/)?.[1];
	const previous = new Map();
	const ids = new Set();
	if (nav && nav.length < 1024 * 1024) {
		const root = parseDocument(nav);
		for (const node of findAll((node) => node.name === 'a', root.children)) {
			const id = node.attribs.href?.match(/^#(page-[1-9]\d{0,2})$/)?.[1];
			const path = innerText(
				node.children.find((child) => child.name === 'small') ?? { type: 'text', data: '' }
			).normalize();
			if (!id || !path || ids.has(id) || previous.has(path))
				throw new Error('Choose an original reader export with numbered links.');
			ids.add(id);
			previous.set(path, id);
		}
	}
	if (!previous.size) throw new Error('No numbered reader links found in that HTML file.');
	return previous;
}

function homeRank({ path }) {
	if (/^index\.(?:md|markdown)$/i.test(path)) return 0;
	return /^readme\.(?:md|markdown)$/i.test(path) ? 1 : 2;
}

// Reserve author-provided IDs before generating slugs, even for headings
// further down the page. Only the ID is carried over from untrusted HTML.
function fragmentIds(root) {
	const ids = new Map();
	const reserved = new Set();
	const targets = findAll((node) => /^(?:a|h[1-6])$/.test(node.name), root.children);
	for (const node of targets) {
		const last = node.children.at(-1);
		const suffix =
			node.name !== 'a' &&
			last?.type === 'text' &&
			/[ \t]+\{#([\p{L}\p{M}\p{N}_.:-]+)\}\s*$/u.exec(last.data);
		const id = suffix ? suffix[1] : node.attribs.id || (node.name === 'a' && node.attribs.name);
		if (!id || !/^[\p{L}\p{M}\p{N}_.:@/-]+$/u.test(id) || reserved.has(id)) continue;
		if (suffix) last.data = last.data.slice(0, suffix.index);
		reserved.add(id);
		ids.set(node, id);
	}
	const slugger = new GithubSlugger();
	for (const node of targets) {
		if (node.name === 'a' || ids.has(node)) continue;
		const title = innerText(node).trim();
		let id = slugger.slug(title);
		while (reserved.has(id)) id = slugger.slug(title);
		ids.set(node, id);
	}
	return ids;
}

function articleAt(routes, path) {
	const file = path.toLowerCase();
	const clean = file.replace(/\.html?$/, '');
	for (const name of clean === file ? [file] : [file, clean]) {
		const dir = name ? name + '/' : '';
		for (const key of [
			name,
			name + '.md',
			name + '.markdown',
			dir + 'index.md',
			dir + 'readme.md',
			dir + 'index.markdown',
			dir + 'readme.markdown'
		]) {
			if (routes.has(key)) return routes.get(key);
		}
	}
}

export async function buildSite(
	collection,
	folder,
	css,
	script,
	excluded = [],
	previous = new Map()
) {
	const omitted = new Set(excluded);
	const pages = collection.docs
		.filter(({ path }) => path.startsWith(folder) && !omitted.has(path))
		.map((page) => ({ ...page, path: page.path.slice(folder.length) }))
		.sort((a, b) => homeRank(a) - homeRank(b) || a.path.localeCompare(b.path));
	if (!pages.length) throw new Error('Select at least one Markdown page to preview.');
	const routes = new Map();
	// A link to an excluded page must not fall through to a different
	// destination after stripping a repository or directory prefix.
	for (const path of [...excluded, ...(collection.omitted ?? []).map((item) => item.path)]) {
		if (path.startsWith(folder)) routes.set(path.slice(folder.length).toLowerCase(), false);
	}
	for (const page of pages) {
		page.id = pageId(page.path);
		const alias = previous.get(page.path);
		if (/^page-[1-9]\d{0,2}$/.test(alias)) page.legacy = alias;
		routes.set(page.path.toLowerCase(), page);
	}
	const assets = new Map();
	// A checkout may link from the repository root, even when opened at
	// /docs/. Prefer exact local paths. Never look outside the reviewed files.
	const prefix = folder || collection.prefix;
	function repositoryPath(target, url) {
		if (prefix && url.startsWith('/') && target.path.startsWith(prefix))
			return target.path.slice(prefix.length);
	}
	const references = [];
	const issues = [];
	let unavailable = 0;
	function report(page, kind, url = '') {
		unavailable++;
		if (issues.length >= 20) return;
		// Keep diagnostics outside the download. Omit query parameters, external
		// URLs (which can include credentials) and inline data.
		const clean = url.replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
		const local = !/^(?:[a-z][a-z\d+.-]*:|[\\/]{2})/i.test(clean);
		const target = local ? clean.split('?')[0].slice(0, 180) : '';
		issues.push({ source: page.path, kind, target });
	}
	let renderedSize = 0;
	for (const page of pages) {
		const root = parseDocument(marked.parse(page.text));
		const ids = fragmentIds(root);
		page.headings = new Set(ids.values());
		page.fragments = [];
		let heading;
		// Treat Marked output (including raw HTML) as untrusted data. Rebuild only
		// known tags, escaping all text and generating every attribute ourselves.
		function render(node) {
			if (node.type === 'text') return escapeHtml(node.data);
			if (node.type !== 'tag') return '';
			const { name, attribs, children } = node;
			if (name === 'br' || name === 'hr') return '<' + name + '>';
			if (name === 'input' && attribs.type === 'checkbox')
				return 'checked' in attribs ? '☑ ' : '☐ ';
			if (name === 'img') {
				const alt = escapeHtml(attribs.alt || '');
				const target = localTarget(page.path, attribs.src);
				let path = target && folder + target.path;
				if (target && !collection.images.has(path)) {
					const relative = repositoryPath(target, attribs.src);
					if (relative) path = folder + relative;
				}
				if (collection.images.has(path)) {
					if (!assets.has(path))
						assets.set(path, { id: 'image-' + assets.size, page, url: attribs.src });
					return '<img data-image="' + assets.get(path).id + '" alt="' + alt + '">';
				}
				report(page, 'Image unavailable', attribs.src);
				return '<span class="missing">Image unavailable' + (alt ? ' · ' + alt : '') + '</span>';
			}
			let body = children.map(render).join('');
			if (name === 'a') {
				if (ids.has(node))
					body =
						'<span id="' +
						page.id +
						'-' +
						escapeHtml(ids.get(node)) +
						'" tabindex="-1"></span>' +
						body;
				const url = attribs.href;
				if (url === undefined) return body;
				if (/^https?:\/\//i.test(url)) {
					return (
						'<button class="outside" data-url="' + escapeHtml(url) + '">' + body + ' ↗</button>'
					);
				}
				const target = localTarget(page.path, url);
				if (target) {
					let linked = articleAt(routes, target.path);
					if (linked === undefined) {
						const relative = repositoryPath(target, url);
						if (relative) linked = articleAt(routes, relative);
					}
					if (linked) {
						if (!target.hash) return '<a href="#' + linked.id + '">' + body + '</a>';
						const index = page.fragments.push({ linked, hash: target.hash, url }) - 1;
						return '<a data-fragment="' + index + '">' + body + '</a>';
					}
				}
				report(page, 'Link unavailable', url);
				return '<span class="missing" title="Link unavailable">' + body + '</span>';
			}
			if (!tags.has(name)) return body;
			let attrs = '';
			if (ids.has(node)) {
				const title = innerText(node).trim();
				if (name === 'h1' && title) heading ??= title;
				attrs = ' id="' + page.id + '-' + escapeHtml(ids.get(node)) + '" tabindex="-1"';
			}
			return '<' + name + attrs + '>' + body + '</' + name + '>';
		}
		page.html = root.children.map(render).join('');
		if ((renderedSize += page.html.length) > 8 * 1024 * 1024)
			throw new Error('The rendered site is too large. Try a smaller folder.');
		page.title = escapeHtml(
			(page.title || heading || page.path.split('/').pop().replace(markdown, '')).slice(0, 150)
		);
	}

	// All pages now have heading IDs. Only the renderer above can emit this
	// marker. Resolve forward links without keeping every parsed tree in memory.
	for (const page of pages) {
		page.html = page.html.replace(/<a data-fragment="(\d+)">/g, (_, index) => {
			const { linked, hash, url } = page.fragments[index];
			if (linked.headings.has(hash))
				return '<a href="#' + linked.id + '-' + encodeURIComponent(hash) + '">';
			report(page, 'Heading missing', url);
			return (
				'<a class="missing" title="Heading missing. Opens the page instead." href="#' +
				linked.id +
				'">'
			);
		});
	}

	// Store each referenced image once, even if it is used on every page.
	let images = '';
	let imageCount = 0;
	for (const [path, { id, page, url }] of assets) {
		const bytes = await fileBytes(collection.images.get(path));
		// Reuse the reviewed bytes on save and subsequent page selections.
		collection.images.set(path, bytes);
		const src = imageData(path, bytes);
		if (src) {
			images += '<template id="' + id + '">' + src + '</template>';
			imageCount++;
			references.push(path);
		} else report(page, 'Unreadable image', url);
	}
	const nonce = globalThis.crypto.getRandomValues(new Uint32Array(4)).join('');
	const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${pages[0].title}</title><style>${css}</style></head>
<body>
<a class="skip" href="#content">Skip to content</a>
<header><strong>${pages[0].title}</strong><input type="search" maxlength="160" aria-label="Search pages" placeholder="Search pages…"></header>
<main>
<nav aria-label="Pages">
${pages.map(({ id, path, title }) => `<a href="#${id}">${title}<small>${escapeHtml(path)}</small></a>`).join('\n')}
<p hidden>No matching pages</p><span role="status"></span>
</nav>
<div id="content" tabindex="-1">
<p hidden id="missing-bookmark" role="status">That bookmark is unavailable. Use search to find the page.</p>
${pages.map(({ id, title, html, legacy }, i) => `<article id="${id}"${legacy ? ' data-legacy="' + legacy + '"' : ''} aria-label="${title}" tabindex="-1"${i ? ' hidden' : ''}>${html}</article>`).join('\n')}
</div></main>
<dialog aria-labelledby="confirm-title"><h2 id="confirm-title">Open an external link?</h2><p></p><button>Cancel</button> <button class="outside">Open link ↗</button></dialog>
${images}
<script nonce="${nonce}">${script}</script>
</body></html>`;
	const matched = pages.filter((page) => page.legacy).length;
	return {
		html,
		legacy: previous.size ? { matched, total: previous.size } : undefined,
		pages: pages.length,
		images: imageCount,
		unavailable,
		issues,
		references,
		included: pages.map(({ path }) => folder + path)
	};
}
