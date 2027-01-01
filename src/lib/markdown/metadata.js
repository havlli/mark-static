import { innerText } from 'domutils';
import matter from 'gray-matter';
import { parseDocument } from 'htmlparser2';
import { Marked, Tokenizer } from 'marked';
import sanitizeHtml from 'sanitize-html';
import { docsBlock } from './blocks.js';
import { footnoteDefinition, footnoteReference } from './footnotes.js';
import { visibleTokens } from './visible-html.js';
import { mystLabel, mystRole } from './myst.js';
import { mystDirective } from './myst-directives.js';

const extensions = [docsBlock, footnoteDefinition, footnoteReference, mystLabel, mystRole];
const markdownLexer = new Marked({ extensions: [...extensions, mystDirective()] });

// Metadata and rendered headings need the same inline URL boundaries.
export class MarkdownTokenizer extends Tokenizer {
	url(src) {
		const token = super.url(src);
		if (!token) return;
		// GFM can swallow a closing escaped backtick into a bare URL. Let
		// Marked handle its own trailing punctuation and the separate escape.
		const end = token.raw.indexOf('\\`');
		return end < 0 ? token : super.url(token.raw.slice(0, end));
	}
}

function quoteLabel(line, field, raw) {
	const code = /^(`[^`]+`)(?:[ \t]+#.*)?$/.exec(raw.trimEnd());
	const value = code?.[1] ?? raw.split(/[ \t]#/, 1)[0].trimEnd();
	// Template directives can fail YAML parsing or look like a one-key map.
	// Leave actual mappings, lists, quotes, block scalars, tags and aliases alone.
	const directive = /^\{[#@%][^{}]+\}$/.test(value);
	const shorthand = /^\{(?:[:/][^{}:,]+|\{[^{}:,]+\}|[^{}:,]+ \.\.\.)\}$/.test(value);
	const label = /^[\p{L}\p{N}$_./<(]/u.test(value) && /:(?:[ \t]|$)/.test(value);
	if (!directive && !shorthand && !label && !code && !value.startsWith('@')) return line;
	return field + ': ' + JSON.stringify(value);
}

function parseYaml(header) {
	const parse = matter.engines.yaml.parse;
	let data, failure;
	try {
		data = parse(header);
		if (typeof data?.title !== 'object' && typeof data?.description !== 'object') return data;
	} catch (error) {
		if (error.name !== 'YAMLException') throw error;
		failure = error;
	}
	// Only retry unindented, single-line labels. Reparse the whole header so
	// draft flags, duplicate keys and unrelated syntax errors retain YAML semantics.
	const quoted = header.replace(/^(title|description):[ \t]+(.+)$/gm, quoteLabel);
	if (quoted !== header) return parse(quoted);
	if (failure) throw failure;
	return data;
}

const engines = {
	yaml: parseYaml,
	json(header) {
		const data = JSON.parse(header);
		// JSON.parse silently accepts duplicate keys, including visibility
		// flags. Check for duplicates with the same parser as YAML headers.
		matter.engines.yaml.parse(header);
		return data;
	},
	javascript() {
		throw new Error('JavaScript frontmatter is not supported. Use YAML or JSON.');
	}
};

export function parseMarkdown(markdown, source) {
	// Treat documentation as data, including when previewing another repository.
	const start = markdown.trimStart();
	if (!start.startsWith('---')) return { content: markdown, data: {} };
	let parsed;
	try {
		const end = /\n(---|\.\.\.)[ \t]*\r?(?:\n|$)/.exec(start);
		if (!end || start.startsWith('----')) {
			// A leading horizontal rule can be ordinary Markdown. Don't turn
			// unfinished visibility metadata into a public article, though.
			if (/(?:^|[{,\n])\s*["']?(?:draft|hidden|private|published)["']?\s*:/i.test(markdown))
				throw new Error('Missing closing delimiter for visibility metadata.');
			return { content: markdown, data: {} };
		}
		parsed = matter(start, { engines, delimiters: ['---', end[1]] });
		if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data))
			throw new Error('Expected a mapping of metadata fields.');
	} catch (error) {
		if (!source) throw error;
		// Parser excerpts can contain unpublished text.
		const reason = error.reason ?? (error instanceof SyntaxError ? 'Invalid JSON.' : error.message);
		throw new Error(source + ': invalid frontmatter. ' + reason, { cause: error });
	}
	const { content, data } = parsed;
	if (content.trim()) return { content, data };
	return { content: homeContent(data) || content, data };
}

function homeUrl(value) {
	if (typeof value !== 'string' || /[\s<>\\\p{Cc}]|^\/\//u.test(value)) return;
	if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^https?:\/\//i.test(value)) return;
	return value;
}

// Escape ASCII punctuation, including Markdown block markers and HTML.
export function plainText(value) {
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

export function headingTitle(tokens, literalReferences = false) {
	return visibleTokens(tokens)
		.map((token) => {
			const label = token.tokens
				? headingTitle(token.tokens, literalReferences)
				: (token.text ?? token.raw);
			return literalReferences && token.symbol ? '[' + label + token.suffix : label;
		})
		.join('');
}

// Parse the entire suffix or leave it literal. In particular, do not interpret
// template expressions like {#each items as item} as heading attributes.
function headingAttributes(list) {
	const attrs = {};
	const classes = new Set();
	const identifier = /^[\p{L}\p{M}\p{N}_.:-]+$/u;
	const field =
		/(?:([#.])([^\s]+)|([a-z][\w-]*)=(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))(?:[ \t]+|$)/y;
	while (field.lastIndex < list.length) {
		const part = field.exec(list);
		if (!part) return;
		const key = part[1] ? (part[1] === '#' ? 'id' : 'class') : part[3];
		const value = part[2] ?? part[4] ?? part[5] ?? part[6];
		if (key === 'id') {
			if (attrs.id || !identifier.test(value)) return;
			attrs.id = value;
		} else if (key === 'class') {
			for (const name of value.split(/[ \t]+/)) {
				if (!/^[\p{L}\p{N}_-]+$/u.test(name)) return;
				classes.add(name);
			}
		} else if (['title', 'lang', 'dir', 'aria-label'].includes(key)) {
			attrs[key] = value;
		}
	}
	if (classes.size) attrs.class = [...classes].join(' ');
	if (Object.keys(attrs).length) return attrs;
}

// Match the source suffix before interpreting formatting. An ID such as
// {#_internal_} can span multiple inline tokens because of emphasis.
export function splitHeading({ text, tokens }) {
	// A paired percent marker also occurs directly after Chinese punctuation.
	const match = text.endsWith('}%')
		? /(?<=[^\\\s])\s*%\{#([\p{L}\p{M}\p{N}_.:≤≥-]+)\}%$/u.exec(text)
		: /[ \t]+\{\/\*\s*#([\p{L}\p{M}\p{N}_.:-]+)\s*\*\/\}$/u.exec(text);
	const suffix = !match && /[ \t]+\{:?([^{}\n]+)\}$/.exec(text);
	if (!match && !suffix) return { tokens };
	const attrs = match ? { id: match[1] } : headingAttributes(suffix[1].trim());
	if (!attrs) return { tokens };
	const title = tokens.slice();
	let remaining = (match || suffix)[0].length;
	// Python-Markdown permits closing hashes before the attribute list.
	if (suffix) remaining += /[ \t]+#+$/.exec(text.slice(0, suffix.index))?.[0].length ?? 0;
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
	return { tokens: title, ...attrs };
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
	const first = tokens.find(
		(token) =>
			!['space', 'def', 'footnoteDefinition', 'blockquote', 'mystLabel'].includes(token.type)
	);
	if (
		first?.type === 'heading' &&
		first.depth === 2 &&
		headings.filter((heading) => heading.depth === 2).length === 1
	) {
		return headingTitle(splitHeading(first).tokens).trim();
	}
}

// Only top-level blocks can supply generation markers. An example in a
// fence, list or blockquote must survive import and subsequent builds.
export function generatedMarkers(markdown) {
	return markdownLexer.lexer(markdown).flatMap(({ type, raw }) => {
		const marker = raw.trim();
		if (type === 'paragraph' && marker === '@VERSION@') return [marker];
		if (type !== 'html') return [];
		return /^<!--\s*auto[- ]?generated\b[\w .:-]*-->$/i.test(marker) ||
			/^<[A-Z]\w*(?:Index|Repl)\s*\/>$/.test(marker) ||
			/^<ClientOnly>\s*<[A-Z]\w*(?:Index|Repl)\s*\/>\s*<\/ClientOnly>$/.test(marker)
			? [marker]
			: [];
	});
}

// A collection template is replaced only while it is still a template.
// Never interpret or run the template engine's expressions.
export function collectionName(body) {
	if (!body.trimStart().startsWith('{%') || /^ {0,3}(?:#{1,6}\s|`{3,}|~{3,})/m.test(body)) return;
	return /^{%-?\s*for\s+type,\s*\w+\s+in\s+([a-z]+s)\.types\s*-?%}$/m.exec(body)?.[1];
}

export function applyGeneratedDocs(body, generated, source) {
	if (generated === undefined) return body;
	if (!generated || typeof generated !== 'object' || Array.isArray(generated))
		throw new Error(source + ': invalid generatedDocs entry.');
	const { blocks = {}, append = '', collection } = generated;
	if (!blocks || typeof blocks !== 'object' || Array.isArray(blocks) || typeof append !== 'string')
		throw new Error(source + ': expected generatedDocs blocks or appended Markdown.');
	body = body.replaceAll('\r\n', '\n');
	if (collection !== undefined) {
		const name = collectionName(body);
		if (
			!collection ||
			!name ||
			name !== collection.name ||
			typeof collection.markdown !== 'string' ||
			!collection.markdown.trim()
		)
			throw new Error(source + ': invalid or outdated generated collection.');
		return collection.markdown;
	}
	const markers = generatedMarkers(body);
	// Compute offsets on the original body. Never expand markers inside a
	// replacement or accidentally insert the same block twice.
	const replacements = Object.entries(blocks).map(([key, text]) => {
		const start = body.indexOf(key);
		if (
			!markers.includes(key) ||
			start < 0 ||
			start !== body.lastIndexOf(key) ||
			typeof text !== 'string' ||
			!text.trim()
		)
			throw new Error(source + ': missing, ambiguous or invalid generated block ' + key);
		return { start, end: start + key.length, text };
	});
	for (const { start, end, text } of replacements.sort((a, b) => b.start - a.start))
		body = body.slice(0, start) + text + body.slice(end);
	return append ? body + '\n\n' + append + '\n' : body;
}

function flattenIncludes(tokens) {
	return tokens.flatMap((token) =>
		token.kind === 'plain' ? flattenIncludes(token.tokens) : token
	);
}

export function extractMetadata(markdown, includes) {
	const include = includes?.extension();
	const lexer = include
		? new Marked({ extensions: [...extensions, include, mystDirective(include.expandMyst)] })
		: markdownLexer;
	const tokens = lexer.lexer(markdown, { ...lexer.defaults, tokenizer: new MarkdownTokenizer() });
	const visible = visibleTokens(tokens);
	const headings = includes ? visibleTokens(flattenIncludes(visible)) : visible;
	return {
		references: tokens.links,
		setupScripts: visible
			.filter(({ type, raw }) => type === 'html' && /^<script setup(?:\s[^>]*)?>/.test(raw))
			.map(({ raw }) => raw),
		generatedSections: visible.some(
			(token) => token.type === 'html' && /^<!--\s*auto[- ]?generated\b/i.test(token.raw)
		),
		markdownTitle: markdownPageTitle(headings),
		htmlTitle: htmlPageTitle(headings)
	};
}
