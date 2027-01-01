import { staticSvg } from '../../scripts/static-svg.mjs';
import { Marked } from 'marked';
import { parseDocument } from 'htmlparser2';
import { findAll, innerText } from 'domutils';
import GithubSlugger, { slug } from 'github-slugger';
import { parseComponents } from '../lib/markdown/static-components.js';
import { docsBlock, escapeHtml, renderQuote } from '../lib/markdown/blocks.js';
import { footnotes, headingText } from '../lib/markdown/footnotes.js';
import { visibleHtml } from '../lib/markdown/visible-html.js';
import { imageReference, mappedImages } from '../lib/reader-project.js';
import { fileBytes } from './try-files.js';
import { markdown } from './try-input.js';
import { localName, readerReview } from './reader-review.js';
import { repairable, reviewRepairs } from './reader-repairs.js';
import { externalLink, githubTargets, localTarget } from './reader-targets.js';

const tags = new Set(
	'p span strong em del s b i kbd mark sub sup code pre blockquote ol ul li table thead tbody tr th td details summary h1 h2 h3 h4 h5 h6'.split(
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
	return { bytes, src: 'data:image/' + type + ';base64,' + globalThis.btoa(binary) };
}

function missingImage(alt) {
	return '<span class="missing">Image unavailable' + (alt ? ' · ' + alt : '') + '</span>';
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
function fragmentIds(root, block) {
	const ids = new Map();
	const reserved = new Set();
	const targets = findAll(
		(node) => /^(?:a|span|h[1-6])$/.test(node.name) || block(node),
		root.children
	);
	for (const node of targets) {
		const last = node.children.at(-1);
		const suffix =
			/^h[1-6]$/.test(node.name) &&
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
		if (!/^h[1-6]$/.test(node.name) || ids.has(node)) continue;
		const title = innerText(node).trim();
		let id = slugger.slug(title);
		while (reserved.has(id)) id = slugger.slug(title);
		ids.set(node, id);
	}
	return ids;
}

// Only our block renderers can opt into reader controls. A copied data
// attribute in raw HTML must never hide prose or create a tab group.
function articleMarkup(page) {
	const key = globalThis.crypto.getRandomValues(new Uint32Array(4)).join('-');
	const marker = ' data-ms-block="' + key + '"';
	const notes = footnotes();
	const parser = new Marked({
		extensions: [
			{
				...docsBlock,
				renderer(token) {
					return docsBlock.renderer.call(this, token, marker);
				}
			},
			{
				name: 'blockquote',
				renderer(token) {
					return renderQuote.call(this, token, marker);
				}
			},
			...notes.extensions
		]
	});
	let markup = visibleHtml(parser.parse(page.text));
	const root = parseComponents(
		markup,
		(value) => {
			markup = value;
			return parseDocument(value, { withStartIndices: true });
		},
		(name) => name === 'reference' || name === 'anchor'
	);
	const block = (node) => node.attribs['data-ms-block'] === key;
	const ids = fragmentIds(root, block);
	page.headings = new Set(ids.values());
	const footnoteIssues = notes.collect(root, page.headings, page.id + '-');
	let panel = 0;
	for (const node of findAll(
		(node) => block(node) && node.attribs['data-ms-panel'],
		root.children
	)) {
		let id;
		do id = 'ms-panel-' + ++panel;
		while (page.headings.has(id));
		page.headings.add(id);
		ids.set(node, id);
	}
	page.aliases = headingVariants(ids, page.headings);
	return { root, markup, ids, block, footnoteIssues, generated: notes.generated };
}

// Keep exact IDs authoritative. Only repair spelling and punctuation
// variants when a single visible heading owns that spelling on this page.
function headingVariants(ids, anchors) {
	const variants = new Map();
	function add(alias, id) {
		if (!alias) return;
		variants.set(alias, variants.has(alias) && variants.get(alias) !== id ? null : id);
	}
	for (const id of anchors) add(id.toLowerCase(), id);
	for (const [node, id] of ids) {
		if (!/^h[1-6]$/.test(node.name)) continue;
		const title = headingText(node).trim();
		add(slug(title), id);
		add(
			title
				.toLowerCase()
				.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
				.replace(/^-|-$/g, ''),
			id
		);
		add(id.toLowerCase().replace(/-+/g, '-'), id);
	}
	return variants;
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
			dir + 'readme.markdown',
			// A clean URL may name an omitted MDX page.
			name + '.mdx',
			dir + 'index.mdx',
			dir + 'readme.mdx'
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
	previous = new Map(),
	repairs = []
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
	const imagePaths = new Map();
	const github = githubTargets(collection, folder);
	// A checkout may link from the repository root, even when opened at
	// /docs/. Prefer exact local paths. Never look outside the reviewed files.
	const prefix = folder || collection.prefix;
	function repositoryPath(target, url) {
		if (!url.startsWith('/')) return;
		if (prefix && target.path.startsWith(prefix)) return target.path.slice(prefix.length);
		if (github?.prefix && target.path.startsWith(github.prefix))
			return target.path.slice(github.prefix.length);
	}
	const references = [];
	const issues = [];
	const review = readerReview();
	const pending = [];
	let unavailable = 0;
	function report(page, kind, url = '', cause = kind) {
		review.issue(page, cause, url);
		unavailable++;
		if (issues.length >= 20) return;
		// Keep diagnostics outside the download. Omit query parameters, external
		// URLs (which can include credentials) and inline data.
		const target = localName(url).slice(0, 180);
		issues.push({ source: page.path, kind, target });
	}
	let renderedSize = 0;
	for (const page of pages) {
		const { root, markup, ids, block, footnoteIssues, generated } = articleMarkup(page);
		// Hash only when a portable project actually contains local mappings.
		// Look up image bytes in the selected inventory, never fetch a URL.
		const mapped =
			!github && collection.imagePaths?.size
				? await mappedImages(
						collection.imagePaths,
						page.path,
						findAll((node) => node.name === 'img', root.children).map((node) => node.attribs.src)
					)
				: new Map();
		page.fragments = [];
		const entry = review.article(page, root, markup, footnoteIssues);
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
				const remote = github?.image(page.path, attribs.src);
				let path = target && folder + target.path;
				if (remote) path = folder + remote.key;
				else if (mapped.has(attribs.src)) path = mapped.get(attribs.src).path;
				else if (target && !collection.images.has(path)) {
					const relative = repositoryPath(target, attribs.src);
					if (relative) path = folder + relative;
				}
				if (collection.images.has(path) || (remote && collection.githubRepository)) {
					if (!assets.has(path))
						assets.set(path, {
							id: 'image-' + assets.size,
							sources: new Map(),
							remote,
							keys: new Set()
						});
					const asset = assets.get(path);
					if (mapped.has(attribs.src)) asset.keys.add(mapped.get(attribs.src).key);
					if (!asset.sources.has(page)) asset.sources.set(page, []);
					asset.sources.get(page).push(attribs.src);
					return '<img data-image="' + asset.id + '" alt="' + alt + '">';
				}
				const cause = /^(?:[a-z][a-z\d+.-]*:|[\\/]{2})/i.test(attribs.src)
					? 'External or inline image'
					: !target && attribs.src?.includes('..')
						? 'Outside the folder'
						: 'Image missing';
				report(page, 'Image unavailable', attribs.src, cause);
				return missingImage(alt);
			}
			let body = children.map(render).join('');
			if (generated.has(node)) {
				// Only the footnote builder's own nodes have trusted attributes.
				// Their Markdown children still pass through render individually.
				const attrs = Object.entries(attribs)
					.map(([key, value]) => ' ' + key + '="' + escapeHtml(value) + '"')
					.join('');
				return '<' + name + attrs + '>' + body + '</' + name + '>';
			}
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
					entry.externalLinks++;
					if (!externalLink(url)) {
						report(page, 'Link unavailable', url, 'Unsupported link');
						if (body === escapeHtml(url)) body = 'Link unavailable';
						return '<span class="missing" title="Link unavailable">' + body + '</span>';
					}
					return (
						'<button class="outside" data-url="' + escapeHtml(url) + '">' + body + ' ↗</button>'
					);
				}
				const target = localTarget(page.path, url);
				const repo = github?.target(page.path, url);
				if (target || repo) {
					let linked = target && articleAt(routes, target.path);
					if (linked === undefined && target) {
						const relative = repositoryPath(target, url);
						if (relative) linked = articleAt(routes, relative);
					}
					// A relative link can leave the selected folder and re-enter
					// it. Check the normalized path against omissions as well.
					if (linked === undefined && repo && repo.path.startsWith(github.prefix))
						linked = articleAt(routes, repo.path.slice(github.prefix.length));
					const hash = (target || repo).hash;
					if (linked && !hash) return '<a href="#' + linked.id + '">' + body + '</a>';
					const repair = linked === undefined && target && repairable(url);
					if (linked || repair || (linked === undefined && repo)) {
						const link = { linked, hash, url };
						if (!target) link.cause = 'Outside the folder';
						if (repair) {
							link.path = '/' + target.path;
							link.source = entry.source;
							link.sourcePath = page.path;
							pending.push(link);
						}
						if (!linked && repo) github.queue(link, repo.path, entry);
						const index = page.fragments.push(link) - 1;
						return `<!--fragment-${index}-->${body}<!--/fragment-${index}-->`;
					}
					report(
						page,
						'Link unavailable',
						url,
						linked === false ? 'Page left out' : 'Page missing'
					);
				} else {
					report(
						page,
						'Link unavailable',
						url,
						url.startsWith('../') ? 'Outside the folder' : 'Unsupported link'
					);
				}
				return '<span class="missing" title="Link unavailable">' + body + '</span>';
			}
			if (!tags.has(name) && !block(node)) return body;
			let attrs = '';
			if (ids.has(node)) {
				if (name === 'h1') heading ??= headingText(node).trim() || undefined;
				attrs = ' id="' + page.id + '-' + escapeHtml(ids.get(node)) + '" tabindex="-1"';
			}
			if (block(node)) {
				for (const key of ['data-ms-notice', 'data-ms-tabs', 'data-ms-panel', 'data-ms-default'])
					if (key in attribs) attrs += ' ' + key + '="' + escapeHtml(attribs[key]) + '"';
				if (name === 'details' && 'open' in attribs) attrs += ' open';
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

	const { approvals, ...decisions } = await reviewRepairs(pages, pending, repairs, (path) =>
		articleAt(routes, path)
	);
	const githubPaths = await github?.resolve();
	// All pages now have heading IDs. Only the renderer above can emit this
	// marker. Resolve forward links without keeping every parsed tree in memory.
	for (const page of pages) {
		page.html = page.html.replace(/<!--(\/?)fragment-(\d+)-->/g, (_, end, index) => {
			const { linked, hash, url, outside, cause } = page.fragments[index];
			if (end) return outside ? ' ↗</button>' : '</a>';
			if (outside) {
				if ((renderedSize += outside.length) > 8 * 1024 * 1024)
					throw new Error('The rendered site is too large. Try a smaller folder.');
				return '<button class="outside" data-url="' + escapeHtml(outside) + '">';
			}
			if (!linked) {
				report(page, 'Link unavailable', url, cause || 'Page missing');
				return '<a class="missing" title="Link unavailable">';
			}
			if (!hash) return '<a href="#' + linked.id + '">';
			const id = linked.headings.has(hash) ? hash : linked.aliases.get(hash.toLowerCase());
			if (id) return '<a href="#' + linked.id + '-' + encodeURIComponent(id) + '">';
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
	const missingImages = new Set();
	for (const [path, { id, sources, remote, keys }] of assets) {
		const bytes = collection.images.has(path)
			? await fileBytes(collection.images.get(path))
			: await collection.githubRepository.image(remote.path).catch(() => undefined);
		const image = bytes && imageData(path, bytes);
		if (image) {
			// Only the sanitized version of a remote SVG belongs in a snapshot.
			collection.images.set(path, remote ? image.bytes : bytes);
			images += '<template id="' + id + '">' + image.src + '</template>';
			imageCount++;
			references.push(path);
			review.image(path.slice(folder.length), sources.keys());
			for (const key of keys) imagePaths.set(key, path);
			if (remote) {
				for (const [page, urls] of sources) {
					for (const url of new Set(urls)) {
						if (localTarget(page.path, url)?.path === path) continue;
						const key = await imageReference(page.path, url);
						if (key) imagePaths.set(key, path);
					}
				}
			}
		} else {
			missingImages.add(id);
			for (const [page, urls] of sources)
				for (const url of urls)
					if (bytes) report(page, 'Unreadable image', url);
					else report(page, 'Image unavailable', url, 'Image missing');
		}
	}
	if (missingImages.size)
		for (const page of pages)
			page.html = page.html.replace(
				/<img data-image="(image-\d+)" alt="([^"]*)">/g,
				(tag, id, alt) => (missingImages.has(id) ? missingImage(alt) : tag)
			);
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
<div id="content" tabindex="-1" class="page-content">
<p hidden id="missing-bookmark" role="status">That bookmark is unavailable. Use search to find the page.</p>
${pages.map(({ id, title, html, legacy }, i) => `<article id="${id}"${legacy ? ' data-legacy="' + legacy + '"' : ''} aria-label="${title}" tabindex="-1"${i ? ' hidden' : ''}>${html}</article>`).join('\n')}
</div></main>
<dialog aria-labelledby="confirm-title"><h2 id="confirm-title">Open an external link?</h2><p></p><button>Cancel</button> <button class="outside">Open link ↗</button></dialog>
${images}
<script nonce="${nonce}" type="module">${script}</script>
</body></html>`;
	const matched = pages.filter((page) => page.legacy).length;
	return {
		html,
		legacy: previous.size ? { matched, total: previous.size } : undefined,
		pages: pages.length,
		images: imageCount,
		unavailable,
		issues,
		approvals,
		review: {
			...(github?.prefix &&
				/^(?:[\w][\w.-]*\/)+$/.test(github.prefix) && {
					repositoryPath: github.prefix.slice(0, -1)
				}),
			...review.finish(
				previous,
				decisions,
				collection.omitted ?? [],
				folder,
				collection.docs.filter(({ path }) => path.startsWith(folder) && omitted.has(path)).length
			)
		},
		references,
		imagePaths,
		githubPaths,
		githubLinks: github?.references,
		included: pages.map(({ path }) => folder + path)
	};
}
