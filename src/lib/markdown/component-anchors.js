import { Parser } from 'htmlparser2';
import sanitizeHtml from 'sanitize-html';

// HTML is case-insensitive. A capitalized HTML tag must keep the sanitizer's
// original behavior, especially when it discards the entire element.
const nativeTags = new Set([
	...sanitizeHtml.defaults.allowedTags,
	...`html head body title base meta link style script noscript template slot
	iframe object embed img picture source audio video track canvas svg math map area
	form input label button select option optgroup datalist textarea fieldset legend
	output progress meter details summary dialog search xmp`.split(/\s+/)
]);
const literal = /^(?:pre|code|kbd|samp|script|style|textarea|template|noscript|svg|math)$/;

// Marked has already escaped code fences, inline code and literal examples.
// Replace only the component's tag boundaries. Children still go through the
// normal HTML sanitizer, and no prop other than a literal ID reaches the page.
export function preserveComponentAnchors(html) {
	if (!/<[A-Z]\w*\s/.test(html) || !/\sid\s*=/.test(html)) return html;
	const candidates = new Map();
	const stack = [];
	let blocked = 0;
	let dynamic = false;
	let hasId = false;
	const parser = new Parser(
		{
			onattribute(name, value, quote) {
				// Spreads, expressions and repeated props can override the ID.
				if (!/^[a-zA-Z_][\w-]*$/.test(name) || quote === null) dynamic = true;
				if (name === 'id') {
					if (hasId || !html.startsWith('id', parser.startIndex) || !quote) dynamic = true;
					hasId = true;
				}
			},
			onopentag(name, attrs) {
				if (blocked || literal.test(name)) blocked++;
				const { id } = attrs;
				if (name === 'a' && attrs.name) candidates.set(attrs.name, null);
				let tag;
				if (id) {
					// Reserve real IDs even if a component appeared earlier. Never
					// invent a destination for two components with the same ID.
					if (
						!blocked &&
						!dynamic &&
						!candidates.has(id) &&
						!nativeTags.has(name) &&
						/^[\p{L}\p{M}\p{N}_.:-]+$/u.test(id)
					) {
						const start = parser.startIndex;
						const original = html.slice(start + 1, start + 1 + name.length);
						if (/^[A-Z]\w*$/.test(original)) tag = { start, end: parser.endIndex + 1, original };
					}
					candidates.set(id, tag);
				}
				stack.push(tag);
				hasId = dynamic = false;
			},
			onclosetag(name, implied) {
				if (blocked) blocked--;
				const tag = stack.pop();
				if (!tag) return;
				const end = parser.endIndex + 1;
				if (implied && end === tag.end && html.endsWith('/>', end)) tag.empty = true;
				if (!implied && html.slice(parser.startIndex, end) === '</' + tag.original + '>')
					tag.close = [parser.startIndex, end, '</span>'];
			}
		},
		{ recognizeSelfClosing: true }
	);
	parser.end(html);
	const edits = [];
	for (const [id, tag] of candidates) {
		if (!tag?.empty && !tag?.close) continue;
		edits.push([tag.start, tag.end, '<span id="' + id + '">' + (tag.empty ? '</span>' : '')]);
		if (tag.close) edits.push(tag.close);
	}
	let offset = 0;
	const parts = [];
	for (const [start, end, replacement] of edits.sort((a, b) => a[0] - b[0])) {
		parts.push(html.slice(offset, start), replacement);
		offset = end;
	}
	return parts.join('') + html.slice(offset);
}
