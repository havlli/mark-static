import { isUtf8 } from 'node:buffer';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { blocks } from '../src/lib/markdown/blocks.js';
import { parseMarkdown } from '../src/lib/markdown/metadata.js';
import { isPublicPath, publicEntry, resolveDirectory } from './content-paths.mjs';

const snippet = /^\{\*\s+(\S+?)(?:\s+hl\[(\d+(?::\d+)?(?:,\s*\d+(?::\d+)?)*)\])?\s+\*\}$/;
const book =
	/^\{\{#(include|rustdoc_include|playground)\s+(?:"([^"]+)"|([^\s:"]+))(?::([\w:-]+))?(?:\s+([\w, -]+))?\s*\}\}$/;
const hugo =
	/^\{\{(?:<\s*include\s+["']([^"']+)["']\s*\/?>|%\s*include\s+["']([^"']+)["']\s*\/?%)\}\}$/;
const codeFile =
	/\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|c|cc|cpp|h|hpp|cs|rb|php|swift|sh|bash|sql|css|html?|svelte|vue|toml|json|ya?ml|xml|txt)$/i;
const markdown = /\.(?:md|markdown)$/i;
const term = /^\{\{%\s*glossary-term\s+(?:"([\w -]+)"|([\w-]+))\s*%\}\}(?=\s|$)/;
const includeStart =
	/\{\{(?:#(?:include|playground|rustdoc_include)|[<%]\s*(?:include|glossary-term))\s|\{\*\s/;
const nextInclude = new RegExp('\\n {0,3}(?=' + includeStart.source + ')');

export function resolveIncludeRoots(contentRoot, entries = {}) {
	if (!entries || typeof entries !== 'object' || Array.isArray(entries))
		throw new Error('includeRoots must map include prefixes to directories.');
	const roots = new Map();
	for (const [prefix, dir] of Object.entries(entries)) {
		if (
			![prefix, dir].every(
				(value) => typeof value === 'string' && isPublicPath(value.replace(/^(?:\.\.\/)+/, ''))
			)
		)
			throw new Error('Invalid includeRoots entry: ' + prefix);
		roots.set(prefix, resolveDirectory(contentRoot, dir, 'includeRoots'));
	}
	return roots;
}

function directive(line) {
	const code = snippet.exec(line);
	if (code) return { file: code[1], root: true, code: true, highlight: code[2] };
	const include = hugo.exec(line);
	if (include) return { file: (include[1] || include[2]).replace(/^\/(?!\/)/, ''), root: true };
	const match = book.exec(line);
	if (match && (!match[5]?.trim() || match[1] === 'playground'))
		return { file: match[2] || match[3], selector: match[4], rust: match[1] !== 'include' };
}

function select(text, selector, rust) {
	let lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
	if (selector) {
		const range = /^(\d*)(?::(\d*))?$/.exec(selector);
		if (range) {
			const start = Number(range[1] || 1);
			const end = range[2] === undefined ? start : Number(range[2] || lines.length);
			if (start < 1 || start > end || start > lines.length) return;
			lines = lines.slice(start - 1, end);
		} else {
			// mdBook reads to EOF for an open anchor and hides nested markers.
			let found = false;
			const selected = [];
			for (const line of lines) {
				const marker = /\bANCHOR(_END)?:\s*([\w-]+)/.exec(line);
				if (!marker) {
					if (found) selected.push(line);
				} else if (marker[2] === selector) {
					if (!marker[1]) found = true;
					else if (found) break;
				}
			}
			if (!found) return;
			lines = selected;
		}
	}
	if (rust)
		lines = lines
			.filter((line) => !/^\s*#(?: |$)/.test(line))
			.map((line) => line.replace(/^(\s*)##/, '$1#'));
	return lines.join('\n');
}

// Marked calls the tokenizer only at real block boundaries, after frontmatter and
// plugins. An include can emit Markdown tokens or inert code, never a JS module.
export function fileIncludes(context, source, body) {
	if (!includeStart.test(body)) return;
	const { contentRoot, includeRoots, includeDrafts, editionRoot } = context;
	const files = new Map();
	const warnings = new Set();
	const errors = new Set();
	const missingRoots = new Map();
	// Metadata extraction and HTML rendering must see the same inputs.
	const inputs = new Map();
	function definition(line) {
		const match = term.exec(line);
		if (!match) return;
		const slug = (match[1] || match[2]).trim().toLowerCase().replace(/ +/g, '-');
		const edition = path.relative(contentRoot, editionRoot).split(path.sep).join('/');
		// Track both locations so creating, moving or removing a definition
		// invalidates the including page, even if it was previously ambiguous.
		const candidates = ['glossary', 'quick-reference/glossary']
			.map((dir) => path.posix.join(edition, dir, slug + '.md'))
			.filter((file) => {
				if (!files.has(file)) files.set(file, { absolute: path.join(contentRoot, file) });
				return publicEntry(contentRoot, file)?.isFile();
			});
		const problem =
			candidates.length > 1
				? 'ambiguous glossary term'
				: !candidates.length
					? 'missing glossary term'
					: undefined;
		return { file: candidates[0] ?? slug, root: true, raw: match[0], problem };
	}
	function extension(onUnavailable) {
		const stack = [source];
		let remaining = 4 * 1024 * 1024;
		let count = 0;
		function expand(spec, lexer, raw) {
			const { file, root, code, selector, rust, highlight } = spec;
			const fenced = !lexer;
			const name = path.posix.join(root ? '.' : path.posix.dirname(stack.at(-1)), file);
			function unavailable(reason, fatal = true) {
				onUnavailable?.(file);
				if (reason)
					(fatal ? errors : warnings).add(
						source + ': ' + reason + ': ' + file + (selector ? ':' + selector : '')
					);
				const text = 'Include unavailable: ' + file;
				return fenced ? text : { type: 'code', raw, text };
			}
			function missingRoot(dir) {
				if (!missingRoots.has(dir)) missingRoots.set(dir, new Set());
				missingRoots.get(dir).add(name);
				return unavailable();
			}
			if (spec.problem) return unavailable(spec.problem, false);
			if (
				/^(?:\/|\w+:)/.test(file) ||
				/[\\\0]/.test(file) ||
				(!codeFile.test(file) && !markdown.test(file))
			)
				return unavailable('unsupported include path');
			if (stack.includes(name)) return unavailable('circular include');
			if (stack.length > 12 || ++count > 256) return unavailable('include limit exceeded');
			let dir = contentRoot;
			let relative = name;
			let prefix;
			for (const [key, base] of includeRoots) {
				if (name.startsWith(key + '/') && (!prefix || key.length > prefix.length)) {
					prefix = key;
					dir = base;
					relative = name.slice(key.length + 1);
				}
			}
			if (!prefix && name.startsWith('../')) {
				const sibling = /^(?:\.\.\/)+(?:examples|listings)(?=\/)/.exec(name);
				if (sibling) return missingRoot(sibling[0]);
				return unavailable('include outside the Markdown directory, check includeRoots', false);
			}
			if (!isPublicPath(relative) || (prefix && !codeFile.test(relative)))
				return unavailable('unsupported include path');
			const absolute = path.join(dir, relative);
			files.set(name, { absolute, prefix, relative });
			let input = inputs.get(absolute);
			if (!input) {
				const stat = publicEntry(dir, relative);
				if (!stat?.isFile()) {
					if (!prefix && name.startsWith('docs_src/') && !publicEntry(dir, 'docs_src'))
						return missingRoot('docs_src');
					return unavailable('missing or unsafe include', false);
				}
				if (stat.size > 1024 * 1024 || stat.size > remaining)
					return unavailable('include size limit exceeded');
				const bytes = readFileSync(absolute);
				if (bytes.includes(0) || !isUtf8(bytes))
					return unavailable('expected a UTF-8 text include');
				input = { size: bytes.length, text: bytes.toString() };
				inputs.set(absolute, input);
			}
			remaining -= input.size;
			if (remaining < 0) return unavailable('include size limit exceeded');
			let { text } = input;
			if (markdown.test(name)) {
				const parsed = parseMarkdown(text, name);
				if (parsed.data.draft && !includeDrafts) return unavailable('cannot include a draft');
				text = parsed.content;
			}
			text = select(text, selector, rust);
			if (text === undefined) return unavailable('invalid include range or anchor');
			files.get(name).included = true;
			if (fenced) return text;
			if (markdown.test(name) && !code && !rust) {
				stack.push(name);
				const tokens = blocks(lexer, text + '\n');
				stack.pop();
				return { type: 'docsBlock', raw, kind: 'plain', tokens };
			}
			const ext = path.posix.extname(name).slice(1).toLowerCase();
			const lang = { py: 'python', rs: 'rust', js: 'javascript', ts: 'typescript' }[ext] || ext;
			return { type: 'code', raw, text, lang: highlight ? lang + ' hl[' + highlight + ']' : lang };
		}
		return {
			name: 'fileInclude',
			level: 'block',
			start(src) {
				const index = src.search(nextInclude);
				if (index !== -1) return index + 1;
			},
			tokenizer(src) {
				if (/^ {0,3}\{[{*]/.test(src)) {
					const line = src.split('\n', 1)[0];
					const spec = directive(line.trim()) || definition(line.trim());
					if (spec)
						return expand(
							spec,
							this.lexer,
							spec.raw ? line.slice(0, line.indexOf(spec.raw) + spec.raw.length) : line
						);
				}
				// mdBook expands whole-line includes in source-language fences.
				// Leave escaped helpers and Markdown examples alone.
				if (!/^ {0,3}(?:`{3,}|~{3,})\w/.test(src)) return;
				const fence = this.lexer.tokenizer.fences(src);
				if (!fence || !fence.text.includes('{{#') || /^(?:md|markdown|mdx|hbs)\b/i.test(fence.lang))
					return;
				fence.text = fence.text.replace(
					/^([ \t]{0,16})(\{\{#(?:rustdoc_)?include[ \t]+[^\n]+?\}\})[ \t]*$/gm,
					(line, indent, marker) => {
						const spec = directive(marker);
						if (!spec) return line;
						fence.lang = fence.lang.replace(/^rust,/, 'rust ');
						return indent + expand(spec).replaceAll('\n', '\n' + indent);
					}
				);
				return fence;
			}
		};
	}
	return { extension, files, warnings, errors, missingRoots };
}
