import { prepend, removeElement } from 'domutils';
import { parseDocument } from 'htmlparser2';

// Shared by source expansion and the final article check. A name reserved
// for a Markdown container must not trigger either kind of API handling.
const directive =
	/^ {0,3}(?:(#{1,6})[ \t]*:::[ \t]*|:::[ \t]+)([a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*)[ \t]*(?=\n|$)/;
const container = /^(?:tabs|note|tip|info|important|warning|caution|danger|details)$/i;

export function apiDirective(src) {
	const match = directive.exec(src);
	if (!match || container.test(match[2])) return;
	return { raw: match[0], target: match[2], depth: match[1]?.length };
}

// Only symbolic references can become links. In particular a Markdown URL
// in a docstring is never treated as a path or a request to read a file.
export function symbolicReference(src, links, lexer, allowGuideSymbol) {
	if (lexer.state.inLink || lexer.state.inRawBlock) return;
	const match = /^(!?)\[([^\]\n[<>]+)\](\n?)\[([\w.]*)\](?!\()/.exec(src);
	if (!match) return;
	const [, image, label, wrap, key] = match;
	const symbol = key || label.replace(/^`([^`]+)`$/, '$1');
	if (
		!/^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*$/.test(symbol) ||
		Object.hasOwn(links, (key || label).toLowerCase())
	)
		return;
	// Consume the opening bracket too. Marked otherwise advances past just
	// the '!' of an undefined image and retries the remaining text as a link.
	if (image) return { type: 'text', raw: '![', text: '![' };
	if (allowGuideSymbol && !allowGuideSymbol(symbol)) return;
	lexer.state.inLink = true;
	const tokens = lexer.inlineTokens(label);
	lexer.state.inLink = false;
	return {
		type: 'link',
		raw: match[0],
		href: '',
		tokens,
		symbol,
		suffix: ']' + wrap + '[' + key + ']'
	};
}

const bracket = parseDocument('[').children[0];

// Carry compiler-owned markers through sanitization and ID deduplication.
// Authored HTML cannot register symbols, even if it copies a marker attribute.
export function apiMarkup(markers = new Map()) {
	let prefix;
	function marker(entry) {
		prefix ??= globalThis.crypto.randomUUID();
		const key = prefix + '-' + markers.size;
		markers.set(key, entry);
		return ' data-ms-api="' + key + '"';
	}
	return {
		register(entries) {
			for (const [key, entry] of entries) markers.set(key, entry);
		},
		target(symbol, qualified, origin, via) {
			return marker({ symbol, qualified, origin, via, target: true });
		},
		link(symbol, label, { suffix, explicit = false } = {}) {
			return '<span' + marker({ symbol, suffix, explicit }) + '>' + label + '</span>';
		},
		collect(elements) {
			const apiTargets = [];
			const apiLinks = [];
			const nodes = [];
			for (const node of elements) {
				const key = node.attribs['data-ms-api'];
				if (key === undefined) continue;
				delete node.attribs['data-ms-api'];
				const entry = markers.get(key);
				if (!entry) continue;
				if (entry.target) {
					if (node.attribs.id)
						apiTargets.push({
							symbol: entry.symbol,
							qualified: entry.qualified,
							origin: entry.origin,
							via: entry.via,
							id: node.attribs.id
						});
				} else {
					apiLinks.push(entry);
					nodes.push({ node, suffix: entry.suffix });
				}
			}
			return {
				apiTargets,
				apiLinks,
				renderApiLinks(urls) {
					for (const [i, { node, suffix }] of nodes.entries()) {
						if (urls?.[i]) {
							node.name = 'a';
							node.attribs.href = urls[i];
						} else {
							// In a guide, an undefined reference may be ordinary literal
							// Markdown. Docstrings retain just the formatted label.
							if (suffix) prepend(node, bracket.cloneNode());
							for (const child of [...node.children]) prepend(node, child);
							if (suffix) {
								const end = bracket.cloneNode();
								end.data = suffix;
								prepend(node, end);
							}
							removeElement(node);
						}
					}
				}
			};
		}
	};
}
