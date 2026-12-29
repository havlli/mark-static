import { removeElement } from 'domutils';
import { parseDocument, Parser } from 'htmlparser2';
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

// Drop a leading default import only when every use became a static anchor.
// Keep unsupported imports visible to content validation, along with examples
// in code blocks and any imports mixed with ordinary prose.
function removeAnchorImports(document, uses) {
	const declaration = /^import[ \t]+([A-Z]\w*)[ \t]+from[ \t]+(['"])[^'"\r\n]+\2;?[ \t]*$/;
	for (const node of [...document.children]) {
		if (node.type === 'text' && !node.data.trim()) continue;
		if (node.name !== 'p' || node.children.length !== 1 || node.children[0].type !== 'text') break;
		const text = node.children[0];
		const lines = text.data.split('\n');
		const names = lines.map((line) => declaration.exec(line)?.[1]);
		if (names.some((name) => !name)) break;
		const remaining = lines.filter((_, i) => uses.get(names[i]) !== 0);
		if (!remaining.length) removeElement(node);
		else text.data = remaining.join('\n');
	}
}

// Marked has already escaped code fences, inline code and literal examples.
// Replace only the component's tag boundaries. Children still go through the
// normal HTML sanitizer, and no prop other than a literal ID reaches the page.
export function parseArticle(html, sanitize) {
	if (!/<[A-Z]\w*\s/.test(html) || !/\sid\s*=/.test(html)) return parseDocument(sanitize(html));
	const candidates = new Map();
	const uses = new Map();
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
				const start = parser.startIndex;
				const original = html.slice(start + 1, start + 1 + name.length);
				const component = !blocked && !nativeTags.has(name) && /^[A-Z]\w*$/.test(original);
				if (component) uses.set(original, (uses.get(original) ?? 0) + 1);
				let tag;
				if (id) {
					// Reserve real IDs even if a component appeared earlier. Never
					// invent a destination for two components with the same ID.
					if (
						component &&
						!dynamic &&
						!candidates.has(id) &&
						/^[\p{L}\p{M}\p{N}_.:-]+$/u.test(id)
					) {
						tag = { start, end: parser.endIndex + 1, original };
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
		uses.set(tag.original, uses.get(tag.original) - 1);
		edits.push([tag.start, tag.end, '<span id="' + id + '">' + (tag.empty ? '</span>' : '')]);
		if (tag.close) edits.push(tag.close);
	}
	let offset = 0;
	const parts = [];
	for (const [start, end, replacement] of edits.sort((a, b) => a[0] - b[0])) {
		parts.push(html.slice(offset, start), replacement);
		offset = end;
	}
	const document = parseDocument(sanitize(parts.join('') + html.slice(offset)));
	if (edits.length) removeAnchorImports(document, uses);
	return document;
}
