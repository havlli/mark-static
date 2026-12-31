import { appendChild, innerText, nextElementSibling, prepend } from 'domutils';
import { parseDocument } from 'htmlparser2';
import { escapeHtml } from './blocks.js';

// These are block and inline tokens, never substitutions over the source.
// In particular, literal examples cannot declare targets or consume references.
const definition = /^ {0,3}\(([\p{L}\p{M}\p{N}_][\p{L}\p{M}\p{N}_.:/+ -]*)\)=[ \t]*(?:\n|$)/u;
export const mystLabel = {
	name: 'mystLabel',
	level: 'block',
	start(src) {
		const index = src.search(/\n {0,3}\([^\n()]+\)=[ \t]*(?:\n|$)/);
		if (index !== -1) return index + 1;
	},
	tokenizer(src) {
		const match = definition.exec(src);
		if (match) return { type: 'mystLabel', raw: match[0], label: match[1].trim() };
	}
};

export function mystTarget(value) {
	const titled = /^(.+)<([^<>]+)>$/.exec(value.trim());
	const target = (titled?.[2] ?? value).trim();
	const caption = titled?.[1].trim();
	return { target, caption, text: caption || target };
}

export const mystRole = {
	name: 'mystRole',
	level: 'inline',
	start(src) {
		return src.search(/(?:\{[a-zA-Z][\w:.-]*\}|:(?:std:)?(?:doc|ref):)\x60/);
	},
	tokenizer(src) {
		if (this.lexer.state.inLink || this.lexer.state.inRawBlock) return;
		const match =
			/^(?:\{([a-zA-Z][\w:.-]*)\}|:(?:std:)?(doc|ref):)\x60([^\x60\n]+)\x60(?!\x60)/.exec(src);
		if (!match) return;
		const role = (match[1] || match[2]).replace(/^std:/, '');
		if (['file', 'command', 'code', 'literal', 'program', 'samp'].includes(role))
			return { type: 'codespan', raw: match[0], text: match[3] };
		if (['kbd', 'sup', 'sub', 'strong', 'emphasis'].includes(role))
			return {
				type: 'mystText',
				raw: match[0],
				tag: role === 'emphasis' ? 'em' : role,
				text: match[3]
			};
		if (role === 'pep' && /^\d{1,5}$/.test(match[3])) {
			const text = 'PEP ' + match[3];
			return {
				type: 'link',
				raw: match[0],
				href: 'https://peps.python.org/pep-' + match[3].padStart(4, '0') + '/',
				text,
				tokens: [{ type: 'text', raw: text, text }]
			};
		}
		if (!['doc', 'ref'].includes(role)) {
			// Preserve the literal argument without importing Sphinx domains.
			return { type: 'codespan', raw: match[0], text: match[3], mystRoleIssue: match[1] };
		}
		const value = mystTarget(match[3]);
		if (value.target) return { type: 'mystRole', raw: match[0], role, ...value };
	}
};

export function labelKey(label) {
	return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

// A label like "guide:install" looks like a URL scheme. Never pass it to
// the browser as a URL. Only a declared, unique target can supply the href.
const qualifiedLabel = /^[a-z][a-z\d+.-]*:[\p{L}\p{M}\p{N}_][\p{L}\p{M}\p{N}_.:/+ -]*$/iu;
const reserved = /^(?:https?|ftp|mailto|tel|data|javascript|vbscript|file|blob|inv|path):/i;
const captionText = parseDocument(' ').children[0];

// Generate links only to actual sanitized headings with final, unique IDs.
function contents(node, { title, local, depth }, elements, index) {
	let parent = 0;
	if (local) {
		for (let i = index - 1; i >= 0; i--) {
			if (/^h[1-6]$/.test(elements[i].name)) {
				parent = Number(elements[i].name[1]);
				break;
			}
		}
	}
	const items = [];
	for (let i = local ? index + 1 : 0; i < elements.length; i++) {
		const el = elements[i];
		if (!/^h[1-6]$/.test(el.name)) continue;
		const level = Number(el.name[1]);
		if (level <= parent) break;
		if (level > parent + depth || !el.attribs.id) continue;
		const text = innerText(el).trim();
		if (text)
			items.push(
				'<li><a href="#' +
					escapeHtml(encodeURI(el.attribs.id)) +
					'">' +
					escapeHtml(text) +
					'</a></li>'
			);
	}
	if (!items.length) return;
	const caption = title ? '<strong>' + escapeHtml(title) + '</strong>' : '';
	const dom = parseDocument(caption + '<ul>' + items.join('') + '</ul>');
	for (const child of [...dom.children]) appendChild(node, child);
}

// Only register markers that survive sanitization. Never infer a label from
// arbitrary HTML, or let a label displace an authored ID or a heading slug.
export function mystMarkup(titles) {
	const markers = new Map();
	const issues = [];
	let prefix;
	function marker(value) {
		prefix ??= globalThis.crypto.randomUUID();
		const key = prefix + '-' + markers.size;
		markers.set(key, value);
		return ' data-ms-myst="' + key + '"';
	}
	return {
		issues,
		unsupportedRoles: [],
		trees: [],
		link(token, parser) {
			const { href, text, raw } = token;
			const project = href.startsWith('project:');
			if (!project && (!raw.startsWith('[') || !qualifiedLabel.test(href) || reserved.test(href)))
				return;
			const role = project ? 'project' : 'ref';
			const target = project ? href.slice('project:'.length) : href;
			const caption = raw.startsWith('<') ? undefined : text.trim();
			const content = caption
				? parser.parseInline(token.tokens)
				: escapeHtml(titles?.get(role + ':' + target) || target || href);
			const tooltip = token.title ? ' title="' + escapeHtml(token.title) + '"' : '';
			return '<a' + marker({ role, target, caption }) + tooltip + '>' + content + '</a>';
		},
		implicitLink(html) {
			// Keep the normal Markdown URL encoding and sanitation for files,
			// local fragments, downloads and external links.
			return html.replace(/^<a /, '<a' + marker({ implicit: true }) + ' ');
		},
		extensions: [
			{
				name: 'mystText',
				renderer({ tag, text }) {
					return '<' + tag + '>' + escapeHtml(text) + '</' + tag + '>';
				}
			},
			{
				name: 'mystTree',
				renderer({ tree }) {
					if (tree.hidden) return '';
					const title = tree.caption
						? '<p><strong>' + escapeHtml(tree.caption) + '</strong></p>'
						: '';
					const links = tree.entries.map((entry) => {
						const link = entry.external
							? '<a href="' + escapeHtml(entry.target) + '">' + escapeHtml(entry.text) + '</a>'
							: this.parser.parseInline([entry]);
						return '<li>' + link + '</li>';
					});
					return title + '<ul>' + links.join('') + '</ul>\n';
				}
			},
			{
				name: 'mystContents',
				renderer({ title, depth, local }) {
					return '<div' + marker({ contents: { title, depth, local } }) + '></div>\n';
				}
			},
			{
				...mystLabel,
				renderer({ label }) {
					return '<span class="ms-heading-alias"' + marker({ label }) + '></span>\n';
				}
			},
			{
				...mystRole,
				renderer({ role, target, caption }) {
					const title = caption || titles?.get(role + ':' + target) || target;
					return '<span' + marker({ role, target, caption }) + '>' + escapeHtml(title) + '</span>';
				}
			}
		],
		collect(elements, anchors) {
			const roles = new Map();
			const implicit = new Set();
			let emptyLinks = 0;
			const labels = new Map();
			let contentsCount = 0;
			for (const [index, node] of elements.entries()) {
				const key = node.attribs['data-ms-myst'];
				if (key === undefined) continue;
				delete node.attribs['data-ms-myst'];
				const entry = markers.get(key);
				if (!entry) continue;
				if (entry.implicit) {
					const { href } = node.attribs;
					if (!href) {
						// An empty or stripped URL cannot provide a fallback caption.
						// Never restore a scheme the sanitizer removed.
						emptyLinks++;
						delete node.attribs.href;
						continue;
					}
					implicit.add(node.attribs);
					const text = captionText.cloneNode();
					text.data = titles?.get('link:' + href) || href;
					appendChild(node, text);
				} else if (entry.contents) {
					// Each generated outline may repeat all the article's headings.
					if (++contentsCount <= 16) contents(node, entry.contents, elements, index);
					else issues.push('contents');
				} else if (entry.label) labels.set(node, entry);
				else {
					roles.set(node.attribs, entry);
					node.name = 'a';
					node.attribs.href = '#';
				}
			}
			const following = new Map();
			for (const node of [...labels.keys()].reverse()) {
				const sibling = nextElementSibling(node);
				following.set(node, labels.has(sibling) ? following.get(sibling) : sibling);
			}
			for (const [node, target] of labels) {
				const next = following.get(node);
				const heading = /^h[1-6]$/.test(next?.name) && next;
				const caption =
					heading ||
					(next?.attribs['data-ms-notice'] && next.children[0]) ||
					(next?.name === 'table' && next.children[0]?.name === 'caption' && next.children[0]);
				const title = caption && innerText(caption).replace(/\s+/g, ' ').trim();
				let id = target.label.replace(/ +/g, '-');
				if (!anchors.has(id)) {
					node.attribs.id = id;
					anchors.add(id);
				} else if (heading?.attribs.id !== id) id = undefined;
				target.id = id;
				target.title = title;
			}
			// Sphinx normalizes punctuation in published bookmarks.
			const aliases = new Map();
			for (const [node, { label }] of labels) {
				const alias = labelKey(label)
					.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
					.replace(/-$/, '');
				if (alias && !anchors.has(alias)) aliases.set(alias, aliases.has(alias) ? null : node);
			}
			for (const [id, node] of aliases) {
				if (!node?.attribs.id) continue;
				const alias = node.cloneNode();
				alias.attribs.id = id;
				prepend(node, alias);
				labels.get(node).alias = id;
				anchors.add(id);
			}
			return { targets: [...labels.values()], roles, implicit, emptyLinks };
		}
	};
}
