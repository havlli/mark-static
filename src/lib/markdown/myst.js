import { innerText, nextElementSibling, prepend } from 'domutils';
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
	const titled = /^(.+?)\s*<([^<>]+)>$/.exec(value.trim());
	const target = (titled?.[2] ?? value).trim();
	const caption = titled?.[1].trim();
	return { target, caption, text: caption || target };
}

export const mystRole = {
	name: 'mystRole',
	level: 'inline',
	start(src) {
		return src.search(/(?:\{(?:std:)?(?:doc|ref)\}|:(?:std:)?(?:doc|ref):)\x60/);
	},
	tokenizer(src) {
		if (this.lexer.state.inLink || this.lexer.state.inRawBlock) return;
		const match =
			/^(?:\{(?:std:)?(doc|ref)\}|:(?:std:)?(doc|ref):)\x60([^\x60\n]+)\x60(?!\x60)/.exec(src);
		if (!match) return;
		const value = mystTarget(match[3]);
		if (value.target)
			return { type: 'mystRole', raw: match[0], role: match[1] || match[2], ...value };
	}
};

export function labelKey(label) {
	return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

// Only register markers that survive sanitization. Never infer a label from
// arbitrary HTML, or let a label displace an authored ID or a heading slug.
export function mystMarkup(titles) {
	const markers = new Map();
	let prefix;
	function marker(value) {
		prefix ??= globalThis.crypto.randomUUID();
		const key = prefix + '-' + markers.size;
		markers.set(key, value);
		return ' data-ms-myst="' + key + '"';
	}
	return {
		issues: [],
		extensions: [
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
			const targets = [];
			const roles = new Map();
			const labels = new Map();
			for (const node of elements) {
				const key = node.attribs['data-ms-myst'];
				if (key === undefined) continue;
				delete node.attribs['data-ms-myst'];
				const entry = markers.get(key);
				if (!entry) continue;
				if (entry.label) labels.set(node, entry.label);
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
			for (const [node, label] of labels) {
				const next = following.get(node);
				const heading = /^h[1-6]$/.test(next?.name) && next;
				const title = heading && innerText(heading).replace(/\s+/g, ' ').trim();
				let id = label.replace(/ +/g, '-');
				if (!anchors.has(id)) {
					node.attribs.id = id;
					anchors.add(id);
				} else if (heading?.attribs.id !== id) id = undefined;
				targets.push({ label, id, title });
			}
			// Sphinx normalizes punctuation in published bookmarks.
			const aliases = new Map();
			for (const [node, label] of labels) {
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
				anchors.add(id);
			}
			return { targets, roles };
		}
	};
}
