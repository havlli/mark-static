import { Parser } from 'htmlparser2';

const hidden = /\shidden(?=[\s=/>])/i;

// Run on Marked output, never raw Markdown. Fences and inline code are
// already escaped. Remove whole hidden subtrees before sanitization can
// discard a wrapper or its attributes, retaining the original bytes and
// case of all other HTML (including static component names).
export function visibleHtml(html, mask = false) {
	if (!hidden.test(html)) return html;
	const parts = [];
	let depth = 0;
	let start,
		offset = 0;
	const parser = new Parser(
		{
			onopentag(name, attrs) {
				if (depth) depth++;
				else if (Object.hasOwn(attrs, 'hidden')) {
					start = parser.startIndex;
					depth = 1;
				}
			},
			onclosetag(name, implied) {
				if (!depth || --depth) return;
				parts.push(html.slice(offset, start));
				// A void tag closes at its own '>'. A new sibling can also
				// implicitly close a paragraph or list item before its opener.
				offset = implied && parser.startIndex !== start ? parser.startIndex : parser.endIndex + 1;
				if (mask) parts.push(' '.repeat(offset - start));
			}
		},
		{ recognizeSelfClosing: true }
	);
	parser.end(html);
	return parts.length ? parts.join('') + html.slice(offset) : html;
}

// Marked can split one HTML wrapper across several blocks. For metadata,
// keep only HTML tokens and one position per Markdown token, so a hidden
// wrapper cannot contribute a page title, heading slug or setup script.
export function visibleTokens(tokens) {
	if (!tokens.some((token) => token.type === 'html' && hidden.test(token.text))) return tokens;
	const source = tokens.map((token) => (token.type === 'html' ? token.text : '.')).join('');
	const visible = visibleHtml(source, true);
	if (visible === source) return tokens;
	let offset = 0;
	const kept = [];
	for (const token of tokens) {
		if (token.type !== 'html') {
			if (visible[offset++] === '.') kept.push(token);
			continue;
		}
		const text = visible.slice(offset, offset + token.text.length);
		offset += token.text.length;
		if (text.trim()) kept.push({ ...token, text, raw: text });
	}
	return kept;
}
