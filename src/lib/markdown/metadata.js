import { innerText } from 'domutils';
import matter from 'gray-matter';
import { parseDocument } from 'htmlparser2';
import { Marked } from 'marked';
import sanitizeHtml from 'sanitize-html';
import { docsBlock } from './blocks.js';

const markdownLexer = new Marked({ extensions: [docsBlock] });

export function parseMarkdown(markdown) {
	// Treat documentation as data, including when previewing another repository.
	// A leading horizontal rule without a closing delimiter is ordinary Markdown.
	if (!/^\uFEFF?---/.test(markdown) || !/\n---[ \t]*\r?(?:\n|$)/.test(markdown)) {
		return { content: markdown, data: {} };
	}
	const { content, data } = matter(markdown, {
		engines: {
			javascript() {
				throw new Error('JavaScript frontmatter is not supported. Use YAML or JSON.');
			}
		}
	});
	if (content.trim()) return { content, data };
	return { content: homeContent(data) || content, data };
}

function homeUrl(value) {
	if (typeof value !== 'string' || /[\s<>\\\p{Cc}]|^\/\//u.test(value)) return;
	if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^https?:\/\//i.test(value)) return;
	return value;
}

// Escape ASCII punctuation, including Markdown block markers and HTML.
function plainText(value) {
	return typeof value === 'string'
		? value
				.trim()
				.replace(/\s+/g, ' ')
				.replace(/[!-/:-@\x5b-\x60{-~]/g, '\\$&')
		: '';
}

// Rspress and VitePress can put the whole landing page in YAML. Treat
// labels as plain text and let normal Markdown link validation handle actions.
function homeContent({ pageType, layout, title, hero, features }) {
	if ((pageType !== 'home' && layout !== 'home') || !hero) return;
	const headline = plainText(hero.text);
	const name = plainText(hero.name) || plainText(title) || headline;
	if (!name) return;
	const blocks = ['# ' + name];
	const image = homeUrl(hero.image?.src);
	if (image) blocks.push('![' + (plainText(hero.image.alt) || name) + '](<' + image + '>)');
	blocks.push(headline !== name && headline, plainText(hero.tagline));
	const actions = [];
	for (const action of Array.isArray(hero.actions) ? hero.actions : []) {
		const label = plainText(action?.text);
		let link = homeUrl(action?.link);
		if (!label || !link) continue;
		// Rspress mounts root-relative actions under the current language.
		if (pageType === 'home' && link.startsWith('/')) link = '.' + link;
		actions.push('- [' + label + '](<' + link + '>)');
	}
	blocks.push(actions.join('\n'));
	for (const feature of Array.isArray(features) ? features : []) {
		const heading = plainText(feature?.title);
		if (heading) blocks.push('## ' + heading, plainText(feature.details));
	}
	return blocks.filter(Boolean).join('\n\n');
}

export function headingTitle(tokens) {
	return tokens
		.map((token) => (token.tokens ? headingTitle(token.tokens) : (token.text ?? token.raw)))
		.join('');
}

// Match the source suffix before interpreting formatting. An ID such as
// {#_internal_} can span multiple inline tokens because of emphasis.
export function splitHeading({ text, tokens }) {
	// A paired percent marker also occurs directly after Chinese punctuation.
	const match = text.endsWith('}%')
		? /(?<=[^\\\s])\s*%\{#([\p{L}\p{M}\p{N}_.:≤≥-]+)\}%$/u.exec(text)
		: /\s+\{(?:#([\p{L}\p{M}\p{N}_.:-]+)|\/\*\s*#([\p{L}\p{M}\p{N}_.:-]+)\s*\*\/)\}$/u.exec(text);
	if (!match) return { tokens };
	const title = tokens.slice();
	let remaining = match[0].length;
	while (remaining && title.length) {
		const last = title.pop();
		if (last.raw.length > remaining) {
			if (last.type !== 'text') return { tokens };
			title.push({
				...last,
				raw: last.raw.slice(0, -remaining),
				text: last.text.slice(0, -remaining)
			});
			break;
		}
		remaining -= last.raw.length;
	}
	return { tokens: title, id: match[1] || match[2] };
}

function htmlPageTitle(tokens) {
	// Only inspect actual HTML blocks. Code samples, comments and stripped
	// elements must not provide a page title or create a synthetic anchor.
	for (const token of tokens) {
		if (token.type !== 'html' || !/<h1\b/i.test(token.text)) continue;
		const { children } = parseDocument(sanitizeHtml(token.text));
		for (const node of children) {
			if (node.name !== 'h1') continue;
			const title = innerText(node).replace(/\s+/g, ' ').trim();
			if (title) return title;
		}
	}
}

function markdownPageTitle(tokens) {
	const headings = tokens.filter((token) => token.type === 'heading');
	const h1 = headings.find((heading) => heading.depth === 1);
	if (h1) return headingTitle(splitHeading(h1).tokens).trim();

	// Some imported articles start at level two, sometimes after an attribution.
	// A later subsection or one of several peer headings isn't a page title.
	const first = tokens.find((token) => !['space', 'def', 'blockquote'].includes(token.type));
	if (
		first?.type === 'heading' &&
		first.depth === 2 &&
		headings.filter((heading) => heading.depth === 2).length === 1
	) {
		return headingTitle(splitHeading(first).tokens).trim();
	}
}

export function extractMetadata(markdown) {
	const tokens = markdownLexer.lexer(markdown);
	return {
		references: tokens.links,
		generatedSections: tokens.some(
			(token) => token.type === 'html' && /^<!--\s*auto[- ]?generated\b/i.test(token.raw)
		),
		markdownTitle: markdownPageTitle(tokens),
		htmlTitle: htmlPageTitle(tokens)
	};
}
