import { isUtf8 } from 'node:buffer';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { blocks } from '../src/lib/markdown/blocks.js';
import { apiMarkup } from '../src/lib/markdown/api-links.js';
import { parseMarkdown } from '../src/lib/markdown/metadata.js';
import { hasApiContent } from '../src/lib/markdown/render-content.js';
import { visibilityReason } from '../src/lib/visibility.js';
import { pythonResolver } from './python-api.mjs';
import {
	fencedApiReferences,
	maxApiCharacters,
	readApiReference,
	renderApiReference
} from './api-references.mjs';
import {
	absent,
	isLicense,
	isPublicPath,
	literalEntries,
	markdownExtension as markdown,
	markdownExtensions,
	projectDocument,
	publicEntry,
	resolveDirectory
} from './content-paths.mjs';
import { expandFigures, readSnippets, selectSnippet, snippetImage } from './pymdown-snippets.mjs';

const snippet = /^\{\*\s+(\S+?)(?:\s+hl\[(\d+(?::\d+)?(?:,\s*\d+(?::\d+)?)*)\])?\s+\*\}$/;
const vueSnippet = /^ {0,3}@\[code\]\((@snippets\/[^\s()]+)\)[ \t]*(?=\n|$)/;
const book =
	/^\{\{#(include|rustdoc_include|playground)\s+(?:"([^"]+)"|([^\s:"]+))(?::([\w:-]+))?(?:\s+([\w, -]+))?\s*\}\}$/;
const hugo =
	/^\{\{(?:<\s*include\s+["']([^"']+)["']\s*\/?>|%\s*include\s+["']([^"']+)["']\s*\/?%)\}\}$/;
const codeFile =
	/\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|c|cc|cpp|h|hpp|cs|rb|php|swift|sh|bash|sql|css|html?|svelte|vue|toml|json|ya?ml|xml|txt)$/i;
const exampleFile =
	/\.(?:output|out|tcss|hh|cxx|cmake|build|bazel|manifest|lua|ini|scala|dart|gradle|bat|ps1|properties|graphql|proto|csv)$|(?:^|\/)(?:Makefile|Dockerfile|BUILD|buildfile|manifest|testscript)$/i;
const term = /^\{\{%\s*glossary-term\s+(?:"([\w -]+)"|([\w-]+))\s*%\}\}(?=\s|$)/;
const includeStart =
	/\{\{(?:#(?:include|playground|rustdoc_include)|[<%]\s*(?:include|glossary-term))\s|\{\*\s|@\[code\]\(@snippets\/|\{(?:literal)?include\}/;
const nextInclude = new RegExp('\\n {0,3}(?=' + includeStart.source + '|;*-+8<-+|#{1,6}:::)');

export function resolveRepositoryIncludes(contentRoot, setting) {
	if (setting === undefined) return;
	if (
		!setting ||
		typeof setting.dir !== 'string' ||
		!Array.isArray(setting.files) ||
		!setting.files.every(projectDocument)
	)
		throw new Error(
			'repositoryIncludes requires a relative dir and a list of project document filenames.'
		);
	const root = resolveDirectory(contentRoot, setting.dir, 'repositoryIncludes');
	if (root === contentRoot) throw new Error('repositoryIncludes must use a separate directory.');
	return { root, files: new Set(setting.files) };
}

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

// MyST uses zero-based, end-exclusive line bounds. Sphinx literalinclude
// uses one-based inclusive ranges. Invalid selectors must never reveal the
// entire file, even when the requested start or end marker disappeared.
function selectMyst(text, options) {
	const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
	const ranges = options.get('lines');
	if (ranges !== undefined) {
		if (options.size > 1 + Number(options.has('language')) || !ranges) return;
		const selected = [];
		let last = 0;
		for (const part of ranges.split(',')) {
			const match = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
			if (!match) return;
			const start = Number(match[1]);
			const end = Number(match[2] ?? start);
			if (start <= last || start > end || end > lines.length) return;
			selected.push(lines.slice(start - 1, end).join('\n'));
			last = end;
		}
		return selected.join('\n');
	}
	const start = options.get('start-line') ?? '0';
	const end = options.get('end-line') ?? String(lines.length);
	if (!/^\d+$/.test(start) || !/^\d+$/.test(end) || +start > +end || +end > lines.length) return;
	text = lines.slice(+start, +end).join('\n');
	for (const selector of ['start-after', 'end-before']) {
		if (!options.has(selector)) continue;
		const marker = options.get(selector);
		const index = text.indexOf(marker);
		if (!marker || index < 0) return;
		text =
			selector === 'start-after'
				? text.slice(index + marker.length).replace(/^\n/, '')
				: text.slice(0, index).replace(/\n$/, '');
	}
	return text;
}

// Scan the original fence only. Code pulled in by one dialect must never
// turn into a live directive or a closing fence in another dialect.
function expandFence(fence, expand) {
	const { text } = fence;
	const bookFence = /^ {0,3}(?:`{3,}|~{3,})\w/.test(fence.raw);
	const output = [];
	let offset = 0;
	for (const match of text.matchAll(/^[ \t]*(?=;*-+8<-|\{\{#(?:rustdoc_)?include\s)/gm)) {
		if (match.index < offset) continue;
		const rest = text.slice(match.index);
		let group = readSnippets(rest);
		if (!group && bookFence) {
			const raw = rest.split('\n', 1)[0];
			const spec = directive(raw.trim());
			if (!spec || match[0].length > 16) continue;
			fence.lang = fence.lang.replace(/^rust,/, 'rust ');
			group = { raw, entries: [{ ...spec, indent: match[0] }] };
		}
		if (!group) continue;
		output.push(text.slice(offset, match.index));
		if (group.literal) output.push(group.literal);
		else {
			const lines = group.entries.map((spec) => {
				if (!spec) return '';
				const indent = spec.indent.slice(0, 32);
				const { text, snippets } = expand(spec);
				if (snippets) (fence.snippets ??= []).push(...snippets);
				return indent + text.replaceAll('\n', '\n' + indent);
			});
			output.push(lines.join('\n'));
		}
		offset = match.index + group.raw.length;
	}
	fence.text = output.join('') + text.slice(offset);
}

// Marked calls the tokenizer only at real block boundaries, after frontmatter and
// plugins. An include can emit Markdown tokens or inert code, never a JS module.
export function fileIncludes(context, source, body) {
	if (!includeStart.test(body) && !body.includes('8<-') && !body.includes(':::')) return;
	const {
		contentRoot,
		includeRoots,
		repositoryPath,
		repositoryIncludes,
		includeDrafts,
		editionRoot
	} = context;
	const files = new Map();
	const apiSymbols = new Set();
	const python = pythonResolver(context, files);
	const warnings = new Map();
	const errors = new Set();
	const missingRoots = new Map();
	const snippetRequests = [];
	// Metadata extraction and HTML rendering must see the same inputs.
	const inputs = new Map();
	const mystRoots = new Map();
	function definition(line) {
		const match = term.exec(line);
		if (!match) return;
		const slug = (match[1] || match[2]).trim().toLowerCase().replace(/ +/g, '-');
		const edition = path.relative(contentRoot, editionRoot).split(path.sep).join('/');
		// Track both locations so creating, moving or removing a definition
		// invalidates the including page, even if it was previously ambiguous.
		const candidates = ['glossary', 'quick-reference/glossary']
			.flatMap((dir) => markdownExtensions.map((ext) => path.posix.join(edition, dir, slug + ext)))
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
		return { file: candidates[0] ?? slug, root: true, raw: match[0], problem, glossary: true };
	}
	function extension(onUnavailable, onReference, api, onFencedApi) {
		if (onUnavailable) snippetRequests.length = 0;
		const stack = [source];
		const snapshots = context.generatedDocs?.[source]?.apiReferences;
		let inSnapshot = false;
		// Count expanded API markup separately from bytes read for snippets.
		const apiBudget = { remaining: maxApiCharacters };
		let remaining = 4 * 1024 * 1024;
		let count = 0;
		function expand(spec, lexer, raw) {
			const { file, root, code, selector, rust, highlight } = spec;
			const fenced = !lexer;
			let name = path.posix.join(root ? '.' : path.posix.dirname(stack.at(-1)), file);
			function unavailable(reason, fatal = true) {
				onUnavailable?.(file);
				if (reason) {
					const issue = source + ': ' + reason + ': ' + file + (selector ? ':' + selector : '');
					if (fatal) errors.add(issue);
					else warnings.set(issue, file);
				}
				const text = 'Include unavailable: ' + file;
				return { type: 'code', raw, text };
			}
			function missingRoot(dir) {
				if (!missingRoots.has(dir)) missingRoots.set(dir, new Set());
				missingRoots.get(dir).add(name);
				return unavailable();
			}
			if (spec.problem) return unavailable(spec.problem, false);
			if (
				spec.myst &&
				(!isPublicPath(file.replace(/^(?:\.\.?\/)+/, '')) ||
					/[%?#\p{Cc}\p{Bidi_Control}]/u.test(file))
			)
				return unavailable('unsupported include path');
			if (spec.vuepress && (!isPublicPath(file) || /[%?#\p{Cc}\p{Bidi_Control}]/u.test(file)))
				return unavailable('unsupported include path');
			const svg = spec.pymdown && /\.svg$/i.test(file);
			const example =
				codeFile.test(file) ||
				(spec.vuepress && /\.nu$/i.test(file)) ||
				(spec.pymdown && (exampleFile.test(file) || isLicense(file))) ||
				(spec.myst && (exampleFile.test(file) || isLicense(path.posix.basename(file))));
			if (/^(?:\/|\w+:)/.test(file) || /[\\\0]/.test(file))
				return unavailable('unsupported include path');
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
			// Only the rendered page can nominate an example directory. Also
			// remember incompatible directives that a prefix would capture.
			if (onUnavailable && name.includes('/') && !name.startsWith('../')) {
				snippetRequests.push({
					name,
					selector,
					mount: prefix && dir,
					eligible:
						spec.pymdown &&
						example &&
						selector !== '' &&
						isPublicPath(file) &&
						!/[?#%\p{Cc}\p{Bidi_Control}]/u.test(file)
				});
			}
			// A conventional MkDocs checkout addresses docs/ or content/ from
			// mkdocs.yml. Never shadow a directory, configured mount or symlink.
			const base = spec.pymdown && !prefix && /^(docs|content)\//.exec(name)?.[1];
			if (base) {
				files.set(base, { absolute: path.join(contentRoot, base) });
				if (absent(contentRoot, base)) relative = name = name.slice(base.length + 1);
			}
			// A nested manual may use checkout-relative paths in SVG figures.
			// Strip only its exact repository path and keep the file local.
			if (
				svg &&
				!prefix &&
				!fenced &&
				!selector &&
				isPublicPath(repositoryPath) &&
				isPublicPath(file) &&
				!/[?#%\p{Cc}\p{Bidi_Control}]/u.test(file) &&
				file.startsWith(repositoryPath + '/')
			) {
				const first = name.split('/', 1)[0];
				files.set('local:' + first, { absolute: path.join(contentRoot, first) });
				if (absent(contentRoot, first)) relative = name = file.slice(repositoryPath.length + 1);
			}
			let repositoryFile;
			// Only the precise path from this manual to an allowlisted checkout
			// document can leave the Markdown tree. Its actual directory may
			// have been relocated by a copied import or standalone export.
			if (spec.myst && !prefix && repositoryIncludes) {
				const document = path.posix.basename(name);
				const depth = isPublicPath(repositoryPath) ? repositoryPath.split('/').length : 1;
				if (repositoryIncludes.files.has(document) && name === '../'.repeat(depth) + document) {
					dir = repositoryIncludes.root;
					repositoryFile = relative = name = document;
				}
			}
			if (
				spec.pymdown &&
				!base &&
				!prefix &&
				repositoryIncludes?.files.has(name) &&
				(file === name || file === './' + name)
			) {
				// A wrapper such as docs/changelog.md can refer to CHANGELOG.md
				// even on a case-insensitive volume. A separate local file wins.
				const wrapper =
					name === source ||
					(name.toLowerCase() === source.toLowerCase() &&
						!(repositoryIncludes.local ??= new Set(readdirSync(contentRoot))).has(name));
				if (wrapper || absent(contentRoot, name)) {
					files.set('local:' + name, { absolute: path.join(contentRoot, name) });
					dir = repositoryIncludes.root;
					repositoryFile = name;
				}
			}
			const identity = repositoryFile ? 'repository:' + name : name;
			if (stack.includes(identity)) return unavailable('circular include');
			if (!prefix && name.startsWith('../')) {
				const sibling = /^(?:\.\.\/)+(?:examples|listings)(?=\/)/.exec(name);
				if (sibling) return missingRoot(sibling[0]);
				return unavailable('include outside the Markdown directory, check includeRoots', false);
			}
			if (!isPublicPath(relative) || (!example && (prefix || (!markdown.test(relative) && !svg))))
				return unavailable('unsupported include path');
			const absolute = path.join(dir, relative);
			// A case mismatch can resolve on the author's disk but fail on
			// the build host. Neither may publish an entire excerpt source.
			const snippet = !repositoryFile && !spec.glossary && /\.markdown$/i.test(name);
			files.set(identity, { absolute, prefix, relative, repositoryFile, snippet });
			if (spec.myst) {
				if (!mystRoots.has(dir)) mystRoots.set(dir, literalEntries(dir));
				if (!mystRoots.get(dir).entry(relative)?.isFile())
					return unavailable('missing or unsafe include', false);
			}
			let input = inputs.get(absolute);
			if (!input) {
				// Explicit roots can point to a trusted checkout of their own.
				const stat = publicEntry(dir, relative, {
					stayInCheckout:
						prefix === '@snippets' || (prefix && Object.hasOwn(context.snippetRoots, prefix))
				});
				if (
					!stat?.isFile() ||
					(repositoryFile &&
						!(repositoryIncludes.names ??= new Set(readdirSync(dir))).has(relative))
				) {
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
				const reason = visibilityReason(parsed.data, name);
				if (reason && !(reason === 'draft' && includeDrafts)) {
					files.get(identity).snippet = false;
					return unavailable(
						reason === 'draft'
							? 'cannot include a draft'
							: 'cannot include excluded Markdown (' + reason + ')'
					);
				}
				text = parsed.content;
			}
			text = spec.myst
				? selectMyst(text, spec.myst)
				: spec.pymdown
					? selectSnippet(text, selector)
					: select(text, selector, rust);
			if (text === undefined) return unavailable('invalid include range or anchor');
			files.get(identity).included = true;
			if (!fenced && svg && !selector) return snippetImage(raw, name, text);
			if (!fenced && markdown.test(name) && !code && !rust) {
				stack.push(identity);
				const tokens = blocks(lexer, text + '\n');
				stack.pop();
				return { type: 'docsBlock', raw, kind: 'plain', tokens, repositoryFile };
			}
			const ext = path.posix.extname(name).slice(1).toLowerCase();
			const lang = { py: 'python', rs: 'rust', js: 'javascript', ts: 'typescript' }[ext] || ext;
			const target = selector ? file + ':' + selector : file;
			return {
				type: 'code',
				raw,
				text,
				snippets: [{ target, empty: !text.trim() }],
				lang: spec.language || (highlight ? lang + ' hl[' + highlight + ']' : lang)
			};
		}
		return {
			name: 'fileInclude',
			expandMyst: expand,
			level: 'block',
			start(src) {
				const index = src.search(nextInclude);
				if (index !== -1) return index + 1;
			},
			tokenizer(src) {
				const vue = vueSnippet.exec(src);
				if (
					vue &&
					(includeRoots.has('@snippets') ||
						publicEntry(contentRoot, '@snippets')?.isDirectory() ||
						!isPublicPath(vue[1]))
				)
					return expand(
						{ file: vue[1], code: true, root: true, vuepress: true },
						this.lexer,
						vue[0]
					);
				if (/^ {0,3}(?:#{1,6}[ \t]*)?:::/.test(src)) {
					const ref = readApiReference(src);
					if (ref) {
						ref.nested = stack.length > 1 || inSnapshot;
						// Only replace live directives with exactly the reviewed settings.
						// A literal example or a newly included partial cannot consume a snapshot.
						const text = !ref.nested && snapshots?.[ref.raw];
						if (typeof text === 'string' && hasApiContent(text)) {
							inSnapshot = true;
							const tokens = blocks(this.lexer, text + '\n');
							inSnapshot = false;
							onReference?.({ ...ref, via: 'generated' });
							return { type: 'docsBlock', kind: 'plain', raw: ref.raw, tokens };
						}
						// Both passes must pay for exactly the same markup, including
						// internal markers. Publish only a complete directive's symbols.
						const markers = new Map();
						const token = renderApiReference(ref, onReference, python, {
							api: apiMarkup(markers),
							wholePage: body.trim() === ref.raw,
							heading: this.lexer.tokens.findLast((t) => t.type === 'heading')?.text,
							budget: apiBudget
						});
						if (ref.via && api) api.register(markers);
						else if (ref.via) {
							for (const { target, symbol, qualified, origin, via } of markers.values()) {
								if (!target) continue;
								apiSymbols.add(symbol);
								if (qualified) apiSymbols.add(qualified);
								if (origin) apiSymbols.add(origin);
								for (const name of via ?? []) apiSymbols.add(name);
							}
						}
						// Metadata needs the original heading even when its reference
						// is unavailable or the rendered root is intentionally hidden.
						if (ref.depth && !onReference)
							return {
								type: 'heading',
								depth: ref.depth,
								raw: ref.raw,
								text: ref.target,
								tokens: [{ type: 'text', raw: ref.target, text: ref.target }]
							};
						return token;
					}
				}
				if (/^ {0,3};*-+8<-/.test(src)) {
					const group = readSnippets(src);
					if (group) {
						const { raw, entries, literal } = group;
						if (literal)
							return { type: 'paragraph', raw, tokens: [{ type: 'text', raw, text: literal }] };
						const tokens = entries.filter(Boolean).map((spec) => expand(spec, this.lexer, raw));
						return { type: 'docsBlock', raw, kind: 'plain', tokens };
					}
				}
				if (/^ {0,3}<(?:div|figure)\b/i.test(src))
					return expandFigures(this.lexer.tokenizer.html(src), (spec, raw) =>
						expand(spec, this.lexer, raw)
					);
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
				// Source-language and unlabelled fences can contain snippets.
				// Keep Markdown examples and escaped helpers literal.
				if (!/^ {0,3}(?:`{3,}|~{3,})/.test(src)) return;
				const fence = this.lexer.tokenizer.fences(src);
				if (!fence || /^(?:\{?\.)?(?:md|markdown|mdx|hbs)\b/i.test(fence.lang)) return;
				if (onFencedApi && fence.raw.includes(':::'))
					for (const target of fencedApiReferences(fence.raw)) onFencedApi(target);
				if (fence.text.includes('8<-') || fence.text.includes('{{#')) expandFence(fence, expand);
				return fence;
			}
		};
	}
	return {
		extension,
		files,
		warnings,
		errors,
		missingRoots,
		snippetRequests,
		apiSymbols,
		apiLimits: python.limits,
		repositoryRoot: repositoryIncludes?.root
	};
}
