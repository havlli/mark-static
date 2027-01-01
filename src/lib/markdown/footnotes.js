import { appendChild, findAll, innerText, prependChild, replaceElement } from 'domutils';
import { parseDocument } from 'htmlparser2';
import { blocks, indentedBody } from './blocks.js';

export const footnoteLabels = {
	'missing-footnote': 'missing footnote definition',
	'duplicate-footnote': 'duplicate footnote definition',
	'unused-footnote': 'unused footnote definition',
	'empty-footnote': 'empty footnote'
};

export const footnoteAdvice = {
	'missing-footnote': 'Add a matching footnote definition on this page.',
	'duplicate-footnote': 'Give each definition a unique label. References use the first definition.',
	'unused-footnote': 'Add a reference or move the text into the article.',
	'empty-footnote': 'Add visible Markdown to the footnote.'
};

// Claim definitions before Marked can interpret a one-word note as a URL.
// Leave the body in the document lexer so references, code and includes obey
// the same rules as in the surrounding article.
export const footnoteDefinition = {
	name: 'footnoteDefinition',
	level: 'block',
	start(src) {
		const index = src.search(/\n {0,3}\[\^[^\s[\]]+\]:/);
		if (index !== -1) return index + 1;
	},
	tokenizer(src) {
		if (this.lexer.state.inFootnote) return;
		const match = /^ {0,3}\[\^([^\s[\]]+)\]:[ \t]*([^\n]*)(?:\n|$)/.exec(src);
		if (!match) return;
		const more = indentedBody(src, match[0].length);
		const body = match[2] + '\n' + (more?.body ?? '');
		this.lexer.state.inFootnote = true;
		const tokens = blocks(this.lexer, body);
		this.lexer.state.inFootnote = false;
		return {
			type: 'footnoteDefinition',
			raw: src.slice(0, more?.end ?? match[0].length),
			label: match[1],
			tokens
		};
	}
};

export const footnoteReference = {
	name: 'footnoteReference',
	level: 'inline',
	tokenizer(src) {
		if (this.lexer.state.inLink || this.lexer.state.inRawBlock) return;
		const match = /^\[\^([^\s[\]]+)\](?!\(|\[(?!\^))/.exec(src);
		if (match) return { type: 'footnoteReference', raw: match[0], label: match[1], text: '' };
	}
};

const textNode = parseDocument(' ').children[0];
function text(value) {
	const node = textNode.cloneNode();
	node.data = value;
	return node;
}

const element = parseDocument('<div></div>').children[0];

// Citation numbers can change when editing an earlier paragraph. Keep them
// out of navigation titles and heading bookmarks.
export function headingText(node) {
	if (node.type !== 'tag') return innerText(node);
	if (node.attribs.role === 'doc-noteref') return '';
	return node.children.map(headingText).join('');
}

// Bind only markers from this parse after sanitation. Numbering follows the
// first visible citation. Generated IDs never contain an author's label and
// cannot shadow headings, named anchors or another page in a reader export.
export function footnotes() {
	const markers = new Map();
	const generated = new WeakSet();
	let nonce;
	function marker(label) {
		nonce ??= globalThis.crypto.getRandomValues(new Uint32Array(4)).join('-');
		const key = nonce + '-' + markers.size;
		markers.set(key, label);
		return ' data-ms-footnote="' + key + '"';
	}
	function tag(name, attribs = {}, node = element.cloneNode()) {
		node.name = name;
		node.attribs = attribs;
		generated.add(node);
		return node;
	}
	function collect(root, anchors, prefix = '') {
		const issues = [];
		const definitions = new Map();
		const references = [];
		const notes = new Map();
		function reserve(base) {
			let id = base;
			for (let i = 1; anchors.has(id); i++) id = base + '-' + i;
			anchors.add(id);
			return prefix + id;
		}
		const nodes = findAll((node) => 'data-ms-footnote' in node.attribs, root.children);
		for (const node of nodes) {
			const label = markers.get(node.attribs['data-ms-footnote']);
			delete node.attribs['data-ms-footnote'];
			if (!label) continue;
			const key = label.normalize().toLowerCase();
			if (node.name === 'span') references.push({ key, label, node });
			else if (definitions.has(key)) {
				issues.push({ kind: 'duplicate-footnote', label });
				prependChild(node, text('[^' + label + ']: '));
			} else definitions.set(key, { label, node });
		}
		for (const { key, label, node } of references) {
			if (!definitions.has(key)) {
				issues.push({ kind: 'missing-footnote', label });
				replaceElement(node, text('[^' + label + ']'));
				continue;
			}
			if (!notes.has(key)) {
				const number = notes.size + 1;
				notes.set(key, { number, id: reserve('fn-' + number), refs: [] });
			}
			const { id, number, refs } = notes.get(key);
			const ref = reserve('fnref-' + number + (refs.length ? '-' + (refs.length + 1) : ''));
			refs.push(ref);
			const sup = tag('sup', {}, node);
			const link = tag('a', {
				id: ref,
				href: '#' + id,
				role: 'doc-noteref',
				'aria-label': 'Footnote ' + number
			});
			appendChild(link, text(String(number)));
			appendChild(sup, link);
		}
		for (const [key, { node, label }] of definitions) {
			if (!innerText(node).trim() && !findAll((el) => el.name === 'img', node.children).length)
				issues.push({ kind: 'empty-footnote', label });
			if (!notes.has(key)) {
				issues.push({ kind: 'unused-footnote', label });
				prependChild(node, text('[^' + label + ']: '));
			}
		}
		if (!notes.size) return issues;
		const section = tag('section', { role: 'doc-endnotes', 'aria-label': 'Footnotes' });
		const list = tag('ol');
		appendChild(section, list);
		appendChild(root, section);
		for (const [key, { id, number, refs }] of notes) {
			const { node } = definitions.get(key);
			const item = tag('li', { id, tabindex: '-1' }, node);
			appendChild(list, item);
			const last = item.children.findLast((child) => child.type === 'tag');
			const parent = last?.name === 'p' ? last : item;
			for (const [index, ref] of refs.entries()) {
				const suffix = refs.length === 1 ? '' : ' (' + (index + 1) + ')';
				const link = tag('a', {
					href: '#' + ref,
					role: 'doc-backlink',
					'aria-label': 'Back to reference ' + number + suffix
				});
				appendChild(link, text('↩' + (refs.length === 1 ? '' : index + 1)));
				appendChild(parent, text(' '));
				appendChild(parent, link);
			}
		}
		return issues;
	}
	return {
		extensions: [
			{
				...footnoteDefinition,
				renderer({ label, tokens }) {
					return '<div' + marker(label) + '>' + this.parser.parse(tokens) + '</div>\n';
				}
			},
			{
				...footnoteReference,
				renderer({ label }) {
					return '<span' + marker(label) + '></span>';
				}
			}
		],
		collect,
		generated
	};
}
