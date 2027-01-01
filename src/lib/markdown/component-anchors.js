import { parseComponents } from './static-components.js';
import { parseDocument } from 'htmlparser2';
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

export function parseArticle(html, sanitize) {
	return parseComponents(
		html,
		(markup) => parseDocument(sanitize(markup)),
		(name) => !nativeTags.has(name)
	);
}
