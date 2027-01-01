import { createRequire } from 'node:module';
import { Marked, Renderer } from 'marked';
import { markedHighlight } from 'marked-highlight';
import { parseDocument } from 'htmlparser2';
import { appendChild, findAll, innerText, nextElementSibling, prepend } from 'domutils';
import { render } from 'dom-serializer';
import sanitizeHtml from 'sanitize-html';
import GithubSlugger, { slug } from 'github-slugger';
import { visibleSnippets } from '../../../scripts/pymdown-snippets.mjs';
import { headingTitle, MarkdownTokenizer, parseMarkdown, splitHeading } from './metadata.js';
import { docsBlock, escapeHtml, renderQuote } from './blocks.js';
import { footnotes, headingText } from './footnotes.js';
import { visibleHtml } from './visible-html.js';
import { parseArticle } from './component-anchors.js';
import { addArticleControls } from './controls.js';
import { apiDirective, apiMarkup, symbolicReference } from './api-links.js';
import { mystMarkup } from './myst.js';
import { mystDirective, mystTable } from './myst-directives.js';

export function isExternalUrl(url) {
	return /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url);
}

const headingAttrs = ['id', 'class', 'title', 'lang', 'dir', 'aria-label', 'data-ms-api'];
const sanitizeRenderedMarkdown = (html) =>
	sanitizeHtml(html, {
		allowedTags: sanitizeHtml.defaults.allowedTags.concat([
			'img',
			'h1',
			'h2',
			'h3',
			'h4',
			'h5',
			'h6',
			'pre',
			'code',
			'span',
			'table',
			'thead',
			'tbody',
			'tr',
			'th',
			'td',
			'kbd',
			'details',
			'summary'
		]),
		allowedAttributes: {
			...sanitizeHtml.defaults.allowedAttributes,
			'*': [{ name: 'aria-hidden', values: ['true', 'false'] }],
			a: ['href', 'id', 'name', 'target', 'rel', 'title', 'data-ms-ref', 'data-ms-myst'],
			code: ['class'],
			h1: headingAttrs,
			h2: headingAttrs,
			h3: headingAttrs,
			h4: headingAttrs,
			h5: headingAttrs,
			h6: headingAttrs,
			hr: ['id'],
			strong: ['id'],
			details: ['id', 'open'],
			img: ['src', 'alt', 'title', 'width', 'height', 'loading', 'data-ms-image'],
			pre: ['class', 'data-ms-snippet'],
			span: ['class', 'id', 'data-ms-api', 'data-ms-myst', 'data-ms-footnote'],
			div: [
				'id',
				'data-ms-notice',
				'data-ms-tabs',
				'data-ms-panel',
				'data-ms-default',
				'data-ms-footnote',
				'data-ms-myst'
			],
			table: ['width', 'data-ms-align'],
			col: ['width'],
			td: ['align'],
			th: ['align', 'scope']
		},
		allowedSchemes: ['http', 'https', 'mailto', 'tel'],
		allowProtocolRelative: false,
		transformTags: {
			a(tagName, attribs) {
				if (attribs.href && /^https?:\/\//.test(attribs.href)) {
					return {
						tagName,
						attribs: {
							...attribs,
							target: '_blank',
							rel: 'noopener noreferrer'
						}
					};
				}

				return { tagName, attribs };
			}
		}
	});

// GFM discards cells beyond the header width. Recover a missing newline only
// when every complete row starts with an explicit anchor in its first cell.
function splitJoinedRows(line, width) {
	const row = line.trim();
	if (!row.startsWith('|') || !row.endsWith('|')) return line;
	// Mask escaped characters without shifting the original cell boundaries.
	const pipes = Array.from(row.replace(/\\./g, '  ').matchAll(/\|/g), (match) => match.index);
	const cells = pipes.length - 1;
	if (cells <= width || cells % width || pipes.at(-1) !== row.length - 1) return line;
	const rows = [];
	for (let i = 0; i < cells; i += width) {
		const part = row.slice(pipes[i], pipes[i + width] + 1);
		if (!/^\|\s*<a\s+(?:id|name)=/i.test(part)) return line;
		rows.push(part);
	}
	return rows.join('\n');
}

// Replace only a literal Hugo destination in a Markdown link or definition.
// Marked still parses its label and title and consumes the original source.
function reference(src, prefix, tokenize, refs) {
	const start = prefix.exec(src)?.[0].length;
	if (!start) return;
	const match = /^\{\{(?:<\s*((?:rel)?ref\s+.*?)\s*>|%\s*((?:rel)?ref\s+.*?)\s*%)\}\}/.exec(
		src.slice(start)
	);
	if (!match) return;
	const args = /^(?:rel)?ref\s+(?:path\s*=\s*)?(['"])([^<>"'\\\r\n]+)\1$/.exec(
		match[1] || match[2]
	);
	if (!args || isExternalUrl(args[2])) return;
	const href = '<' + args[2] + '>';
	const token = tokenize(src.slice(0, start) + href + src.slice(start + match[0].length));
	if (!token || token.raw.length < start + href.length) return;
	token.raw = src.slice(0, token.raw.length + match[0].length - href.length);
	// Reference-style links keep only the href and title of their definition.
	// Keep the shortcode as the key until rendering so ordinary links to the
	// same URL still receive normal validation.
	refs.set(match[0], token.href);
	token.href = match[0];
	return token;
}

class DocsTokenizer extends MarkdownTokenizer {
	refs = new Map();
	guideSymbols = new Map();
	unpublishedSymbols = new Map();

	reflink(src, links) {
		const token = super.reflink(src, links);
		if (!this.apiSymbols || token?.type !== 'text') return token;
		return (
			symbolicReference(src, links, this.lexer, (symbol) => {
				const known = this.apiSymbols.get(symbol) === true;
				this.guideSymbols.set(symbol, known);
				// Unknown names stay ordinary Markdown, including in heading IDs.
				// Validate them later against this edition's API namespaces.
				if (!known && symbol.includes('.'))
					this.unpublishedSymbols.set(symbol, (this.unpublishedSymbols.get(symbol) ?? 0) + 1);
				return known;
			}) ?? token
		);
	}

	// Option lists in Python-Markdown use bold terms as fragment targets.
	emStrong(src, ...args) {
		const token = super.emStrong(src, ...args);
		if (token?.type !== 'strong') return token;
		const anchor = /^\{:?[ \t]*#([\p{L}\p{M}\p{N}_.:-]+)[ \t]*\}/u.exec(
			src.slice(token.raw.length)
		);
		if (anchor) {
			token.raw += anchor[0];
			token.id = anchor[1];
		}
		return token;
	}

	link(src) {
		return (
			super.link(src) ??
			reference(
				src,
				/^\[(?:[^[\]\\]|\\.|\[[^[\]]*\])*\]\(\s*/,
				(text) => super.link(text),
				this.refs
			)
		);
	}

	def(src) {
		return (
			super.def(src) ??
			reference(src, /^ {0,3}\[[^\]\n]+\]:[ \t]*/, (text) => super.def(text), this.refs)
		);
	}

	table(src) {
		const table = super.table(src);
		if (!table || table.header.length < 2 || !/<a\s/i.test(table.raw)) return table;
		const lines = table.raw.split('\n');
		for (let i = 2; i < lines.length; i++) {
			lines[i] = splitJoinedRows(lines[i], table.header.length);
		}
		const fixed = lines.join('\n');
		if (fixed === table.raw) return table;
		// Let Marked tokenize the recovered cells with this document's links.
		// The lexer still needs to consume exactly the original source length.
		const repaired = super.table(fixed);
		if (repaired?.raw === fixed) table.rows = repaired.rows;
		return table;
	}
}

// Marked walks code tokens synchronously. Load the language registry only
// when a fence needs it, keeping aliases and embedded languages intact.
const require = createRequire(import.meta.url);
let hljs;
const highlight = markedHighlight({
	langPrefix: 'hljs language-',
	highlight(code, lang, info) {
		const lines = /\shl\[([\d,: ]+)\]/.exec(info)?.[1];
		if (!lang && !lines) return code;
		hljs ??= require('highlight.js');
		const language = hljs.getLanguage(lang) ? lang : 'plaintext';
		if (lines) {
			const ranges = lines.split(',').map((range) => range.split(':').map(Number));
			return code
				.split('\n')
				.map((line, i) => {
					const html = hljs.highlight(line, { language }).value;
					return ranges.some(([from, to = from]) => i + 1 >= from && i + 1 <= to)
						? '<span class="ms-highlight">' + html + '</span>'
						: html;
				})
				.join('\n');
		}
		return hljs.highlight(code, { language }).value;
	}
});

// Marked encodes brackets throughout the URL. Keep an IPv6 host literal
// intact without decoding brackets in the path, query or fragment.
function renderIpLiteral(renderer, token) {
	const host = /^https?:\/\/\[[\da-f:.]+\](?=[:/?#]|$)/i.exec(token.href)?.[0];
	if (!host) return false;
	return Renderer.prototype[token.type].call(renderer, token).replace(encodeURI(host), host);
}

// Escaped punctuation and a missed directive look identical in rendered
// text. Count the escaped lines once, on blocks containing inline tokens.
function countEscapedApis(token, counts) {
	if (!token.tokens || !['heading', 'paragraph', 'text'].includes(token.type)) return;
	if (!token.text?.includes('\\') || !token.text.includes(':::')) return;
	for (const line of token.text.split('\n')) {
		const literal = /^ {0,3}\\([#:].*)$/.exec(line)?.[1];
		const ref = literal && apiDirective(literal);
		if (ref && (ref.depth || token.type === 'heading' || ref.target.includes('.')))
			counts.set(ref.target, (counts.get(ref.target) ?? 0) + 1);
	}
}

// Mark only images rendered by a repository document, including raw HTML
// images. Never grant the surrounding article access to the same directory.
function markImages(html, marker) {
	const root = parseDocument(html, { withStartIndices: true });
	let offset = 0;
	const pieces = [];
	for (const node of findAll((el) => el.name === 'img' && el.attribs.src, root.children)) {
		const end = node.startIndex + 4;
		pieces.push(html.slice(offset, end), ' data-ms-image="' + marker + '"');
		offset = end;
	}
	return pieces.join('') + html.slice(offset);
}

function createParser(
	includeExtension,
	refs,
	api,
	{ literalTitles, escapedApis, images, snippets, escapedSnippets, myst, notes }
) {
	const slugger = new GithubSlugger();
	const explicit = new Set();
	return new Marked(highlight, {
		extensions: [
			{
				...docsBlock,
				renderer(token) {
					const html = docsBlock.renderer.call(this, token);
					if (!token.repositoryFile) return html;
					images.marker ??= globalThis.crypto.randomUUID();
					return markImages(html, images.marker);
				}
			},
			{ name: 'blockquote', renderer: renderQuote },
			...notes.extensions,
			...myst.extensions,
			mystTable,
			...(includeExtension ? [includeExtension] : []),
			mystDirective(includeExtension?.expandMyst)
		],
		walkTokens(token) {
			if (token.mystIssue) myst.issues.push(token.mystIssue);
			if (token.mystRoleIssue) myst.unsupportedRoles.push(token.mystRoleIssue);
			if (token.type === 'mystTree') myst.trees.push(token.tree);
			// Capture the original block before highlighting mutates its text.
			// Keep multiple selections in a single fence attached to their block.
			if (token.snippets) {
				token.snippetId = globalThis.crypto.randomUUID();
				snippets.set(token.snippetId, { expected: token.text, entries: token.snippets });
			}
			if (token.type === 'paragraph' && token.raw?.includes('8<-')) {
				for (const line of token.raw.split('\n')) {
					const match = /^\s*[;\\](-+8<-+.*)$/.exec(line);
					if (match) {
						const literal = match[1].trim();
						escapedSnippets.set(literal, (escapedSnippets.get(literal) ?? 0) + 1);
					}
				}
			}
			countEscapedApis(token, escapedApis);
			if (token.type === 'strong' && token.id) explicit.add(token.id);
			if (token.type !== 'heading') return;
			const { id, tokens, ...attrs } = splitHeading(token);
			token.id = id;
			token.tokens = tokens;
			token.attrs = attrs;
			if (id) explicit.add(id);
		},
		renderer: {
			code(token) {
				if (!token.snippetId) return false;
				return highlight.renderer
					.code(token)
					.replace('<pre>', '<pre data-ms-snippet="' + token.snippetId + '">');
			},
			image(token) {
				return renderIpLiteral(this, token);
			},
			link(token) {
				if (token.symbol)
					return api.link(token.symbol, this.parser.parseInline(token.tokens), {
						suffix: token.suffix,
						explicit: true
					});
				if (!refs.has(token.href)) {
					const link = myst.link(token, this.parser);
					if (link) return link;
					const literal = renderIpLiteral(this, token);
					if (token.text.trim()) return literal;
					return myst.implicitLink(literal || Renderer.prototype.link.call(this, token));
				}
				const href = refs.get(token.href);
				return Renderer.prototype.link
					.call(this, { ...token, href })
					.replace(/^<a /, '<a data-ms-ref="true" ');
			},
			strong({ tokens, id }) {
				if (!id) return false;
				return `<strong id="${id}">${this.parser.parseInline(tokens)}</strong>`;
			},
			heading({ tokens, depth, id, attrs }) {
				const title = headingTitle(tokens).trim();
				if (!id) {
					do id = slugger.slug(title);
					while (explicit.has(id));
				}
				// Before API linking, the entire reference was visible in the
				// heading. Preserve bookmarks based on that spelling as aliases.
				const literal = headingTitle(tokens, true).trim();
				if (literal !== title) literalTitles.set(id, literal);
				const attributes = Object.entries(attrs)
					.map(([name, value]) => ` ${name}="${escapeHtml(value)}"`)
					.join('');
				return `<h${depth} id="${id}"${attributes}>${this.parser.parseInline(tokens)}</h${depth}>\n`;
			}
		}
	});
}

// Compare the text of the actual sanitized block. A matching example
// elsewhere on the page must not hide a missing or altered snippet.
function checkSnippets(elements, snippets) {
	const failures = [];
	const normalize = (text) => text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
	for (const node of elements) {
		const id = node.attribs['data-ms-snippet'];
		if (id === undefined) continue;
		delete node.attribs['data-ms-snippet'];
		const block = snippets.get(id);
		if (block && node.name === 'pre' && node.children[0]?.name === 'code')
			block.intact = normalize(innerText(node)) === normalize(block.expected);
	}
	for (const { entries, intact } of snippets.values())
		for (const { target, empty } of entries) if (!intact || empty) failures.push(target);
	return failures;
}

const spacing = new Set(['br', 'p', 'div', 'li', 'blockquote', 'th', 'td', 'tr', 'hr', 'summary']);
const clean = (text) => text.replace(/\s+/g, ' ').trim();
const isHeading = (tag) => /^h[1-6]$/.test(tag.name);

function emptyAnchor(tag) {
	return tag.name === 'a' && !tag.attribs.href && !tag.children.length;
}

// An explicit anchor next to its heading often repeats the generated slug.
// Elsewhere the same ID can refer to a different section. Keep the first
// destination and never borrow a later heading's slug or a legacy name.
function deduplicateIds(elements) {
	const reserved = new Set();
	for (const { attribs } of elements) {
		if (attribs.id) reserved.add(attribs.id);
		if (attribs.name) reserved.add(attribs.name);
	}
	const owners = new Map();
	const counters = new Map();
	for (const tag of elements) {
		const { id } = tag.attribs;
		if (!id) continue;
		const first = owners.get(id);
		if (!first) {
			owners.set(id, tag);
			continue;
		}
		if (emptyAnchor(tag)) {
			delete tag.attribs.id;
			continue;
		}
		if (emptyAnchor(first) && isHeading(tag)) {
			const parent = first.parent;
			const block = parent.name === 'p' && parent.children.length === 1 ? parent : first;
			if (nextElementSibling(block) === tag) {
				delete first.attribs.id;
				owners.set(id, tag);
				continue;
			}
		}
		let next = counters.get(id) ?? 1;
		while (reserved.has(id + '-' + next)) next++;
		tag.attribs.id = id + '-' + next;
		reserved.add(tag.attribs.id);
		counters.set(id, next + 1);
	}
}

// Use the reader's actual text and destinations, including named API table
// entries. Keep code examples separate so a mention can't outrank a definition.
function indexSections(document) {
	const sections = [];
	const headings = [];
	const headingGroups = [[]];
	let section;
	function start(id = '', title = '') {
		section = { id, title, text: '', code: '' };
		sections.push(section);
	}
	function visit(node, group) {
		if (node.type === 'text') {
			section.text += node.data;
			return;
		}
		if (node.type !== 'tag') return;
		const { name, attribs, children } = node;
		if (attribs.role === 'doc-noteref' || attribs.role === 'doc-backlink') return;
		if (name === 'li' && attribs.id && node.parent.parent?.attribs?.role === 'doc-endnotes')
			start(attribs.id);
		if (attribs['data-ms-panel'] && children[0]?.name === 'strong') {
			// A match in a non-default example must open that panel. Resume
			// indexing the surrounding section after the tab group.
			const parent = section;
			start(attribs.id, clean(innerText(children[0])));
			// Different tabs can use the same subheadings. IDs stay page-wide.
			const panel = [];
			headingGroups.push(panel);
			for (const child of children.slice(1)) visit(child, panel);
			section = parent;
			return;
		}
		if (name === 'pre') {
			section.code += ' ' + innerText(node);
			section.text += ' ';
			return;
		}
		const id = attribs.id || attribs.name;
		if (isHeading(node) || (name === 'a' && id && !attribs.href)) {
			const title = clean(headingText(node));
			if (isHeading(node) && id && title) {
				const heading = { depth: Number(name[1]), id, title };
				headings.push(heading);
				group.push(heading);
			}
			if (title) start(id, title);
			return;
		}
		if (spacing.has(name)) section.text += ' ';
		for (const child of children) visit(child, group);
		if (spacing.has(name)) section.text += ' ';
	}
	start();
	for (const child of document.children) visit(child, headingGroups[0]);
	for (const item of sections) {
		item.text = clean(item.text);
		item.code = clean(item.code);
	}
	return {
		headings,
		headingGroups,
		sections: sections.filter((item) => item.title || item.text || item.code)
	};
}

const aliasMarker = parseDocument('<span class="ms-heading-alias"></span>').children[0];
const previewNote = parseDocument('<span class="sr-only"> </span>').children[0];

function markUnresolved(node, original, { reason, href, id }) {
	const { name, alt } = node.attribs;
	const image = node.name === 'img';
	const description = reason + ': ' + original;
	if (href) node.attribs.href = href;
	else {
		// Preserve named destinations and formatted children. Discard src,
		// href and the original element's other navigation/image attributes.
		node.name = name ? 'a' : 'span';
		node.attribs = {};
		if (name) node.attribs.name = name;
		node.attribs.tabindex = '-1';
	}
	node.attribs.id = id;
	node.attribs['data-ms-unresolved'] = image ? 'image' : 'link';
	node.attribs.title = description;
	// Put user text into DOM nodes so the serializer escapes it exactly once.
	const note = previewNote.cloneNode(true);
	if (image || !node.children.length) {
		delete note.attribs.class;
		note.children[0].data = image ? 'Missing image — ' + (alt?.trim() || original) : original;
	} else note.children[0].data = ' (' + description + ')';
	appendChild(node, note);
}

// Other generators turn punctuation into separators (vi.fn → vi-fn) and
// strip leading dashes from CLI options. Only alias a unique, visible heading.
// Keep real IDs and legacy names reserved, including case-only variations.
function headingAliases(elements, anchors, headings, allowAlias, literalTitles) {
	const reserved = new Set(Array.from(anchors, (id) => id.toLowerCase()));
	const aliases = new Map();
	const roots = headings.filter((heading) => heading.depth === 1);
	const namespace = roots.length === 1 && roots[0].title.toLowerCase();
	const separated = (text) =>
		text
			.toLowerCase()
			.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
			.replace(/^-|-$/g, '');
	for (const { id, title } of headings) {
		const lower = title.toLowerCase();
		const candidates = [slug(title), separated(title), id.toLowerCase().replace(/-+/g, '-')];
		const literal = literalTitles.get(id);
		if (literal) {
			const oldId = slug(literal);
			candidates.push(oldId, separated(literal), oldId.replace(/-+/g, '-'));
		}
		// On the Vi page, vi.fn can also be linked as #fn. Do not drop a
		// qualifier from arbitrary prose or from a different namespace.
		const member = /^([\w$]+(?:\.[\w$]+)*)\.([a-z_$][\w$]*)$/.exec(lower);
		if (member && member[1] === namespace) candidates.push(member[2]);
		for (const alias of candidates) {
			if (!alias || reserved.has(alias) || !allowAlias(alias)) continue;
			if (aliases.has(alias) && aliases.get(alias) !== id) aliases.set(alias, null);
			else aliases.set(alias, id);
		}
	}
	// Bookmarks can reach these anchors without JavaScript. Keep the canonical
	// IDs on the headings themselves for search, navigation and rewritten links.
	const nodes = new Map(elements.filter(isHeading).map((tag) => [tag.attribs.id, tag]));
	for (const [alias, id] of aliases) {
		if (!id) {
			aliases.delete(alias);
			continue;
		}
		const marker = aliasMarker.cloneNode();
		marker.attribs.id = alias;
		prepend(nodes.get(id), marker);
	}
	return aliases;
}

export function resolveFragment({ anchors, headings, aliases }, hash) {
	if (anchors.has(hash)) return hash;
	// Tables of contents may slugify the original heading text differently.
	// Never guess between two possible destinations.
	const folded = hash.toLowerCase();
	const matches = [...anchors].filter((id) => id.toLowerCase() === folded);
	if (matches.length === 1) return matches[0];
	if (matches.length > 1) return;
	if (aliases.has(folded)) return aliases.get(folded);
	const normalized = slug(hash).replace(/-+/g, '-');
	if (!normalized) return;
	const candidates = headings.filter(
		({ id }) => anchors.has(id) && id.replace(/-+/g, '-') === normalized
	);
	if (candidates.length === 1) return candidates[0].id;
}

// Inspect the sanitized article before adding preview markers or aliases. Code
// and images are content, but examples and attributes are not template calls.
function inspectArticle(document, escapedApis, escapedSnippets) {
	const unexpandedSnippets = [];
	const templateCalls = new Map();
	const apiDirectives = [];
	let imports = 0;
	let visible = false;
	function visit(node) {
		if (node.type === 'text') {
			const text = node.data;
			if (!visible && /[^\s\u200b]/.test(text)) visible = true;
			// Raw HTML or unsupported heading syntax can bypass block expansion.
			// Only inspect standalone lines, outside literal examples.
			if (escapedSnippets && text.includes('8<-'))
				visibleSnippets(node, escapedSnippets, unexpandedSnippets);
			if (text.includes(':::')) {
				const lines = text.split('\n');
				for (const [i, line] of lines.entries()) {
					if ((i === 0 && node.prev) || (i === lines.length - 1 && node.next)) continue;
					const ref = apiDirective(line);
					if (!ref || (!ref.depth && !isHeading(node.parent) && !ref.target.includes('.')))
						continue;
					const escaped = escapedApis.get(ref.target);
					if (escaped) escapedApis.set(ref.target, escaped - 1);
					else apiDirectives.push(ref.target);
				}
			}
			if (text.includes('{{')) {
				const call = /\{\{\s*([a-zA-Z_]\w*(?:\.\w+)*)\s*\([^{}]*?\)\s*\}\}/g;
				for (const [, name] of text.matchAll(call))
					templateCalls.set(name, (templateCalls.get(name) ?? 0) + 1);
			}
			if (text.includes('import')) {
				const statement =
					/^[ \t]*import\s+(?:[\w$]+\s*,\s*)?(?:[\w$]+|\{[^{}]*\}|\*\s+as\s+[\w$]+)\s+from\s*['"][^'"\n]+['"]/gm;
				imports += text.match(statement)?.length ?? 0;
			}
			return;
		}
		if (node.type !== 'tag') return;
		if (node.name === 'img' && node.attribs.src) visible = true;
		if (['pre', 'code', 'kbd', 'samp'].includes(node.name)) {
			if (!visible && innerText(node).trim()) visible = true;
			return;
		}
		for (const child of node.children) visit(child);
	}
	for (const child of document.children) visit(child);
	return { visible, templateCalls, imports, apiDirectives, unexpandedSnippets };
}

// Check each generated replacement in isolation. Unrelated text elsewhere
// on the page cannot turn a heading, comment or stripped script into an API.
// No file includes or source lookups run during this check.
export function hasApiContent(markdown) {
	const parser = new Marked({ extensions: [docsBlock] });
	const tokens = parser.lexer(markdown);
	const escapedApis = new Map();
	let unexpanded = false;
	parser.walkTokens(tokens, (token) => {
		countEscapedApis(token, escapedApis);
		if (token.type === 'heading' || token.type === 'paragraph') {
			if (apiDirective(token.raw)) unexpanded = true;
		}
	});
	if (unexpanded) return false;
	const document = parseDocument(sanitizeRenderedMarkdown(visibleHtml(parser.parser(tokens))));
	if (inspectArticle(document, escapedApis).apiDirectives.length) return false;
	return indexSections(document).sections.some(({ text, code }) => text || code);
}

// Index the sanitized DOM so code samples and stripped tags cannot satisfy links.
// The compiler needs all destinations before it can rewrite the first link.
export async function prepareMarkdown(
	body,
	allowAlias = () => true,
	includes,
	apiSymbols,
	mystTitles
) {
	const tokenizer = new DocsTokenizer();
	tokenizer.apiSymbols = apiSymbols;
	// Includes are lexed again for metadata. Count only the rendering pass,
	// never a reader's literal "Include unavailable" code example.
	const unavailable = new Map();
	const apiReferences = [];
	const fencedApis = [];
	const api = apiMarkup();
	const myst = mystMarkup(mystTitles);
	const notes = footnotes();
	const extension = includes?.extension(
		(file) => unavailable.set(file, (unavailable.get(file) ?? 0) + 1),
		(ref) => apiReferences.push(ref),
		api,
		(target) => fencedApis.push(target)
	);
	const literalTitles = new Map();
	const escapedApis = new Map();
	const images = {};
	const snippets = new Map();
	const escapedSnippets = new Map();
	const parser = createParser(extension, tokenizer.refs, api, {
		myst,
		notes,
		literalTitles,
		escapedApis,
		images,
		snippets,
		escapedSnippets
	});
	const html = await parser.parse(body, { tokenizer });
	const document = parseArticle(visibleHtml(html), sanitizeRenderedMarkdown);
	const anchors = new Set();
	const elements = findAll(
		({ attribs }) =>
			attribs.id ||
			attribs.name ||
			attribs.src ||
			attribs['data-ms-snippet'] !== undefined ||
			attribs['data-ms-image'] !== undefined ||
			attribs['data-ms-myst'] !== undefined ||
			attribs.href ||
			attribs['data-ms-panel'] ||
			attribs['data-ms-api'] !== undefined,
		document.children
	);
	deduplicateIds(elements);
	const { apiTargets, apiLinks, renderApiLinks } = api.collect(elements);
	for (const { attribs } of elements) {
		if (attribs.id) anchors.add(attribs.id);
		if (attribs.name) anchors.add(attribs.name);
	}
	const { targets: mystTargets, roles, implicit, emptyLinks } = myst.collect(elements, anchors);
	const footnoteIssues = notes.collect(document, anchors);
	const repositoryImages = new Set();
	const links = elements.filter(({ attribs }) => {
		if (images.marker && attribs['data-ms-image'] === images.marker) repositoryImages.add(attribs);
		delete attribs['data-ms-image'];
		return attribs.src || attribs.href;
	});
	let panel = 0;
	for (const { attribs } of elements) {
		if (!attribs['data-ms-panel'] || attribs.id) continue;
		do attribs.id = 'ms-panel-' + ++panel;
		while (anchors.has(attribs.id));
		anchors.add(attribs.id);
	}
	// Keep links in the same paragraph or list item together for import
	// diagnostics, without retaining any DOM nodes in the renderer cache.
	const blocks = new Map();
	const resources = links.map((node) => {
		const { attribs } = node;
		const key = attribs.src ? 'src' : 'href';
		if (key === 'src') attribs.loading = 'lazy';
		const role = roles.get(attribs);
		const url = role?.target ?? attribs[key];
		const label = key === 'href' && !isExternalUrl(url) ? clean(innerText(node)) : undefined;
		const shortcode = attribs['data-ms-ref'] === 'true';
		delete attribs['data-ms-ref'];
		let parent = node.parent;
		while (parent?.parent && !['p', 'li', 'td', 'th'].includes(parent.name)) parent = parent.parent;
		if (!blocks.has(parent)) blocks.set(parent, blocks.size);
		return {
			...(role && { myst: role }),
			...(implicit.has(attribs) && !isExternalUrl(url) && { implicit: true }),
			key,
			url,
			attribs,
			label,
			shortcode,
			block: blocks.get(parent),
			repositoryImage: repositoryImages.has(attribs)
		};
	});
	const { headings, headingGroups, sections } = indexSections(document);
	return {
		anchors,
		footnoteIssues,
		mystTargets,
		emptyLinks,
		mystIssues: myst.issues,
		mystUnsupportedRoles: myst.unsupportedRoles,
		mystTrees: myst.trees,
		mystTitles,
		article: inspectArticle(document, escapedApis, escapedSnippets),
		incompleteSnippets: checkSnippets(elements, snippets),
		unavailable,
		apiReferences,
		fencedApis,
		guideSymbols: tokenizer.guideSymbols,
		unpublishedSymbols: tokenizer.unpublishedSymbols,
		apiTargets,
		apiLinks,
		headings,
		headingGroups,
		sections,
		aliases: headingAliases(elements, anchors, headings, allowAlias, literalTitles),
		resources,
		render(urls, fallbackAlts, apiUrls, messages) {
			renderApiLinks(apiUrls);
			for (const [i, url] of urls.entries()) {
				const { key, attribs, url: original } = resources[i];
				if (key === 'src' && !attribs.alt?.trim() && fallbackAlts?.has(original))
					attribs.alt = fallbackAlts.get(original);
				if (url?.reason) {
					markUnresolved(links[i], url.destination ?? original, url);
				} else if (url === null) {
					// Keep the text and any anchor destination without a dead hyperlink.
					delete attribs[key];
					if (!attribs.name) links[i].name = 'span';
				} else {
					attribs[key] = url;
				}
			}
			// Reader controls belong only in the site, after indexing, validation
			// and all rewrites of authored destinations have finished.
			if (messages) addArticleControls(document, messages);
			return render(document);
		}
	};
}

export async function renderMarkdownBody(body, resolveResource) {
	const prepared = await prepareMarkdown(body);
	return prepared.render(
		prepared.resources.map(({ url, key, attribs, myst }) =>
			myst ? null : resolveResource(url, key, attribs)
		)
	);
}

export async function renderMarkdownContent(markdown, page, basePath = '') {
	return renderMarkdownBody(parseMarkdown(markdown).content, (url, key) => {
		if (isExternalUrl(url)) return url;
		if (url.startsWith('/')) return basePath + url;
		if (key === 'src' && !url.startsWith('#')) return `${basePath}${page.assetsBase}/${url}`;
		return url;
	});
}
