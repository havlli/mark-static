import { prepend, removeElement } from 'domutils';

// Only symbolic references can become links. In particular a Markdown URL
// in a docstring is never treated as a path or a request to read a file.
export function symbolicReference(src, links, lexer) {
	const match = /^\[([^\]\n[]+)\]\[([\w.]*)\]/.exec(src);
	if (!match || lexer.state.inLink) return;
	const [, label, key] = match;
	const symbol = key || label.replace(/^`([^`]+)`$/, '$1');
	if (
		!/^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)+$/.test(symbol) ||
		Object.hasOwn(links, (key || label).toLowerCase())
	)
		return;
	lexer.state.inLink = true;
	const tokens = lexer.inlineTokens(label);
	lexer.state.inLink = false;
	return { type: 'link', raw: match[0], href: '', tokens, symbol };
}

// Carry compiler-owned markers through sanitization and ID deduplication.
// Authored HTML cannot register symbols, even if it copies a marker attribute.
export function apiMarkup() {
	const markers = new Map();
	let prefix;
	function marker(entry) {
		prefix ??= globalThis.crypto.randomUUID();
		const key = prefix + '-' + markers.size;
		markers.set(key, entry);
		return ' data-ms-api="' + key + '"';
	}
	return {
		target(symbol) {
			return marker({ symbol, target: true });
		},
		link(symbol, label) {
			return '<span' + marker({ symbol }) + '>' + label + '</span>';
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
					if (node.attribs.id) apiTargets.push({ symbol: entry.symbol, id: node.attribs.id });
				} else {
					apiLinks.push(entry.symbol);
					nodes.push(node);
				}
			}
			return {
				apiTargets,
				apiLinks,
				renderApiLinks(urls) {
					for (const [i, node] of nodes.entries()) {
						if (urls?.[i]) {
							node.name = 'a';
							node.attribs.href = urls[i];
						} else {
							for (const child of [...node.children]) prepend(node, child);
							removeElement(node);
						}
					}
				}
			};
		}
	};
}
