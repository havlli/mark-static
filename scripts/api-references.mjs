import matter from 'gray-matter';
import { Marked } from 'marked';
import { blocks, escapeHtml } from '../src/lib/markdown/blocks.js';
import { apiDirective, symbolicReference } from '../src/lib/markdown/api-links.js';
import { isDocumentedSpecial, validPythonSymbol } from './python-api.mjs';

export const maxApiCharacters = 6 * 1024 * 1024;
const maxDeclarations = 2048;

// mkdocstrings directives occupy a Markdown block. A single word can also
// start a custom container, so require evidence before consuming one.
const settingsStart =
	/^\n(?:[ \t]*\n)*(?: {4}|\t)[ \t]*(?:handler|options|members|rendering|selection):/;

export function readApiReference(src) {
	const ref = apiDirective(src);
	if (!ref) return;
	const rest = src.slice(ref.raw.length);
	const settings = settingsStart.test(rest);
	if (!ref.depth && !ref.target.includes('.') && !settings && rest.trim()) return;
	if (settings) {
		let end = ref.raw.length;
		for (const [line] of rest.matchAll(/\n[^\n]*/g)) {
			if (!/^\n(?: {4}|\t|\s*$)/.test(line)) break;
			end += line.length;
		}
		ref.raw = src.slice(0, end).trimEnd();
	}
	return ref;
}

// A missing closing fence can swallow the rest of a reference page. Keep
// the code inert. Never parse settings or look up a file inside the fence.
export function fencedApiReferences(raw) {
	const opening = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
	const closing = /\n {0,3}(`{3,}|~{3,})[ \t]*\n?$/.exec(raw)?.[1];
	if (!opening || closing?.startsWith(opening)) return [];
	const targets = [];
	for (const { index } of raw.matchAll(/\n(?= {0,3}(?:#{1,6}[ \t]*)?:::)/g)) {
		const src = raw.slice(index + 1);
		const ref = apiDirective(src);
		if (
			ref &&
			(ref.depth || ref.target.includes('.') || settingsStart.test(src.slice(ref.raw.length)))
		)
			targets.push(ref.target);
	}
	return targets;
}

// Google-style entries indent their descriptions by another four spaces.
// Parse those as Markdown in the entry, where a new paragraph is prose
// and a fenced or further-indented example is still literal code.
const docSection = {
	name: 'docSection',
	level: 'block',
	tokenizer(src) {
		const heading =
			/^(Modules|Attributes|Args|Arguments|Parameters|Keyword [Aa]rguments): *\n/.exec(src);
		if (!heading) return;
		let end = heading[0].length;
		const entries = [];
		for (const [line] of src.slice(end).matchAll(/[^\n]*\n|[^\n]+$/g)) {
			if (line.trim() && !line.startsWith('    ')) break;
			const match = /^ {4}(\*{0,2}[\w.]+)(?: \(([\w., |[\]]+)\))?: *(.*)/.exec(line);
			if (match) {
				const [, name, type, text] = match;
				entries.push({ name, type, lines: [text] });
			} else if (!line.trim() || line.startsWith('        ')) {
				entries.at(-1)?.lines.push(line.slice(8).trimEnd());
			} else return;
			end += line.length;
		}
		if (!entries.length) return;
		return {
			type: 'docSection',
			raw: src.slice(0, end),
			heading: heading[1],
			entries: entries.map(({ name, type, lines }) => ({
				name,
				type,
				tokens: blocks(this.lexer, lines.join('\n').trimEnd())
			}))
		};
	},
	renderer({ heading, entries }) {
		const { api, value, attributeRoot, inherited, via } = this.parser.options;
		let html = '<p><strong>' + heading + '</strong></p><ul>';
		for (const { name, type, tokens } of entries) {
			let label = '<code>' + escapeHtml(name) + '</code>';
			if (api && heading === 'Modules' && value.module && /^[a-zA-Z_]\w*$/.test(name))
				label = api.link(value.qualified + '.' + name, label);
			// Instance fields may be documented only in the class docstring.
			// A declared field already has its own heading and anchor.
			if (api && heading === 'Attributes' && attributeRoot) {
				const prefix = value.qualified.split('.').at(-1) + '.';
				const key = name.startsWith(prefix) ? name.slice(prefix.length) : name;
				if (/^[a-zA-Z]\w*$/.test(key) && !value.members.has(key) && !inherited?.has(key)) {
					const symbol = attributeRoot + '.' + key;
					const marker = api.target(
						symbol,
						value.qualified + '.' + key,
						undefined,
						via.map((name) => name + '.' + key)
					);
					label = '<span id="' + symbol + '"' + marker + '>' + label + '</span>';
				}
			}
			if (type) {
				const types = escapeHtml(type).replace(/[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*/g, (term) => {
					const symbol = value.qualify(term, true);
					return api && symbol ? api.link(symbol, term) : term;
				});
				label += ' (<code>' + types + '</code>)';
			}
			html += '<li>' + label + this.parser.parse(tokens) + '</li>';
		}
		return html + '</ul>\n';
	}
};

// Docstrings cannot import more files, set page anchors, execute HTML, or
// register resources. Only the compiler can supply a symbolic link's URL.
const prose = new Marked({
	extensions: [docSection],
	tokenizer: {
		reflink(src, links) {
			return symbolicReference(src, links, this.lexer) ?? false;
		}
	},
	renderer: {
		html({ text }) {
			return escapeHtml(text);
		},
		heading({ tokens }) {
			return '<p><strong>' + this.parser.parseInline(tokens) + '</strong></p>';
		},
		link({ tokens, symbol }) {
			const label = this.parser.parseInline(tokens);
			const { api, value } = this.options;
			return symbol && api
				? api.link(value.qualify(symbol) ?? symbol, label, { explicit: true })
				: label;
		},
		image({ text }) {
			return escapeHtml(text);
		}
	}
});

const name = /^[a-zA-Z_]\w*$/;
function memberSetting(value) {
	return (
		typeof value === 'boolean' ||
		(Array.isArray(value) && value.every((x) => typeof x === 'string' && name.test(x)))
	);
}

function settings(raw) {
	if (!raw.includes('\n')) return {};
	if (raw.length > 32768) return;
	let data;
	try {
		data = matter.engines.yaml.parse(raw.slice(raw.indexOf('\n')).replace(/^\t/gm, '    '));
	} catch {
		return;
	}
	if (!data || (data.handler !== undefined && data.handler !== 'python')) return;
	if (
		[data.selection, data.rendering, data.options].some(
			(value) => value != null && (typeof value !== 'object' || Array.isArray(value))
		)
	)
		return;
	const options = { ...data.selection, ...data.rendering, ...data.options };
	const members = options.members ?? data.members;
	if (members !== undefined && !memberSetting(members)) return;
	const filters = options.filters ?? [];
	// Never execute arbitrary regular expressions from a manual.
	if (
		!Array.isArray(filters) ||
		!filters.every((f) => typeof f === 'string' && /^(?:!\^_\[\^_\]|!?\^?[a-zA-Z_]\w*\$?)$/.test(f))
	)
		return;
	return { ...options, members, filters };
}

function filterMatches(filter, key) {
	if (filter === '!^_[^_]') return /^_[^_]/.test(key);
	const pattern = filter.replace(/^!/, '');
	const term = pattern.replace(/^\^|\$$/g, '');
	if (pattern.startsWith('^')) return pattern.endsWith('$') ? key === term : key.startsWith(term);
	return pattern.endsWith('$') ? key.endsWith(term) : key.includes(term);
}

function selected(object, options, extraNames, inherited, explicit) {
	const members = options.members;
	const inheritedNames = inherited?.keys() ?? [];
	if (Array.isArray(members) && members.length)
		return [...new Set([...members, ...(explicit ? inheritedNames : [])])];
	if (!object.members) return [];
	const names =
		members === false || members?.length === 0
			? []
			: (object.exports ??
				[...object.members].filter(([, item]) => !item.alias).map(([key]) => key));
	const filters = options.filters ?? [];
	const keys = new Set([...names, ...extraNames, ...inheritedNames]);
	return [...keys].filter((key) => {
		if (explicit && inherited?.has(key)) return true;
		const member = object.members.get(key) ?? inherited?.get(key);
		const visible =
			!key.startsWith('_') ||
			key === '__init__' ||
			(!object.module && (key === '__call__' || isDocumentedSpecial(key, member))) ||
			// mkdocstrings' default !^_[^_] filter retains documented double-underscore names.
			(inherited?.has(key) && key.startsWith('__') && !!member.doc);
		if (!filters.length) return visible;
		let keep = filters[0].startsWith('!') && visible;
		for (const filter of filters) {
			if (filterMatches(filter, key)) keep = !filter.startsWith('!');
		}
		return keep;
	});
}

function signatureHtml(value, api) {
	const { signature, types } = value;
	if (!api || !types?.length) return escapeHtml(signature);
	let html = '';
	let start = 0;
	for (const { from, to, name } of types) {
		const symbol = value.qualifySignature(name);
		if (!symbol) continue;
		html += escapeHtml(signature.slice(start, from)) + api.link(symbol, escapeHtml(name));
		start = to;
	}
	return html + escapeHtml(signature.slice(start));
}

function pythonHtml(
	ref,
	{ resolve, submodules, listing, inferredNames, listedMember, inheritedMembers },
	{ wholePage, heading, budget, api }
) {
	const { target, raw } = ref;
	const options = settings(raw);
	if (!options) return;
	function fits(length) {
		if (length <= budget.remaining) return true;
		ref.limit = maxApiCharacters.toLocaleString('en-US') + ' characters of API markup per article';
		return false;
	}
	if (!fits(1)) return;
	const reexports = [];
	const object = resolve(target.split('.'), reexports);
	if (!object) return;
	const level =
		ref.depth ??
		(Number.isInteger(options.heading_level)
			? Math.min(6, Math.max(1, options.heading_level))
			: wholePage
				? 1
				: 2);
	const hideRoot =
		options.show_root_heading === false ||
		(!ref.depth &&
			options.show_root_heading === undefined &&
			(options.show_root_toc_entry === false ||
				heading === target ||
				heading === '`' + target + '`'));
	const missing = [];
	const inherit = options.inherited_members;
	let unsupportedInheritance = inherit !== undefined && !memberSetting(inherit);
	const explicit = !unsupportedInheritance && Array.isArray(inherit) ? new Set(inherit) : undefined;
	const ancestors = new Set();
	let text = '';
	let count = 0;
	function append(value, path, depth, via, qualified = value.inheritedAs ?? value.qualified) {
		if (++count > maxDeclarations) {
			ref.limit = maxDeclarations.toLocaleString('en-US') + ' declarations per directive';
			return false;
		}
		let inherited;
		if ((inherit === true || explicit?.size) && value.sourceModule) {
			const available = inheritedMembers(value);
			if (!available) unsupportedInheritance = true;
			else if (explicit) {
				inherited = new Map();
				for (const key of explicit) {
					if (available.has(key)) inherited.set(key, available.get(key));
					else if (depth === level && !value.members.has(key)) missing.push(path + '.' + key);
				}
			} else inherited = available;
		}
		const title =
			(depth === level && options.show_root_full_path !== false) ||
			(depth === level + 1 && object.module)
				? path
				: path.split('.').at(-1);
		const tag = 'h' + Math.min(6, depth);
		const attrs = ' id="' + path + '"' + (api?.target(path, qualified, value.qualified, via) ?? '');
		if (depth === level && hideRoot) text += '<span' + attrs + '></span>';
		else text += '<' + tag + attrs + '><code>' + escapeHtml(title) + '</code></' + tag + '>\n';
		if (value.signature)
			text += '<pre><code class="language-python">' + signatureHtml(value, api) + '</code></pre>\n';
		if (value.doc) {
			const allMembers =
				depth !== level ||
				(!options.filters?.length && (options.members === undefined || options.members === true));
			const attributeRoot = value.members && !value.module && allMembers ? path : undefined;
			text += prose.parse(value.doc, { api, value, attributeRoot, inherited, via });
		}
		for (const [param, doc] of value.parameters ?? []) {
			text +=
				'<p><strong><code>' +
				escapeHtml(param) +
				'</code></strong></p>' +
				prose.parse(doc, { api, value });
		}
		if (!fits(text.length)) return false;
		const start = text.length;
		const summary = [];
		const selection = depth === level ? options : value.module ? { filters: options.filters } : {};
		let modules, inferred;
		const automatic = selection.members === undefined || selection.members === true;
		if (automatic && value.module) value = listing(value);
		if (
			automatic &&
			(value.stars || value.directory) &&
			!value.exports &&
			(!value.dynamicExports || value.candidates)
		) {
			inferred = inferredNames(value);
			if (!inferred) return false;
		}
		if (
			options.show_submodules === true &&
			value.directory &&
			selection.members !== false &&
			selection.members?.length !== 0
		) {
			modules = submodules(value);
			if (!modules) return false;
		}
		ancestors.add(value);
		const extraNames = [...(inferred ?? []), ...(modules ?? [])];
		for (const child of selected(value, selection, extraNames, inherited, explicit)) {
			const full = path + '.' + child;
			const aliases = via.map((name) => name + '.' + child);
			let member = value.members?.get(child) ?? inherited?.get(child);
			// An import binds a declaration, even when a file has the same
			// name. Only an explicit submodule request prefers the file.
			if ((inferred?.has(child) || member?.alias) && !modules?.has(child)) {
				const binding = listedMember(value, child);
				if (!binding && inferred?.has(child)) continue;
				member = binding?.member;
				if (binding?.via) aliases.push(...binding.via);
			}
			// Explicit exports can also name optional or type-checking
			// imports accepted by the direct symbol resolver.
			if (member?.alias || (!member && value.module))
				member = resolve([...value.module, child], aliases);
			// A re-export can point back to an ancestor or into private source.
			// Recurse only into a physical child of the current package.
			if (
				!member ||
				(member.module &&
					(!modules?.has(child) || member.qualified !== value.qualified + '.' + child))
			) {
				if (Array.isArray(selection.members) || value.exports || modules?.has(child))
					missing.push(full);
				continue;
			}
			const subclass = inherited?.has(child) || qualified !== value.qualified;
			// Inheriting nested classes can create paths deeper than any
			// single declaration or lead back to a class already on this path.
			if (subclass && (ancestors.has(member) || !validPythonSymbol(full.split('.')))) {
				unsupportedInheritance = true;
				continue;
			}
			const destination = subclass ? qualified + '.' + child : member.qualified;
			if (!append(member, full, depth + 1, aliases, destination)) return false;
			if (options.summary && api) {
				const kind = member.module
					? 'modules'
					: member.members
						? 'classes'
						: member.parameters
							? 'functions'
							: 'attributes';
				if (options.summary === true || options.summary[kind] === true)
					summary.push(api.link(full, '<code>' + escapeHtml(child) + '</code>'));
			}
		}
		ancestors.delete(value);
		if (summary.length)
			text = text.slice(0, start) + '<p>' + summary.join(' · ') + '</p>\n' + text.slice(start);
		return fits(text.length);
	}
	const complete = append(object, target, level, reexports);
	// Charge the work even if a large directive is discarded. Repeating an
	// over-budget block must not regenerate megabytes of markup each time.
	budget.remaining -= text.length;
	if (!complete) return;
	if (!object.doc && !object.signature && count === 1 && !missing.length) return;
	ref.via = 'python';
	if (missing.length) ref.missing = [...new Set(missing)];
	// Report unsupported settings separately from specific missing symbols.
	const unsupported = [];
	if (
		object.module &&
		options.show_submodules != null &&
		typeof options.show_submodules !== 'boolean'
	)
		unsupported.push('show_submodules');
	if (unsupportedInheritance) unsupported.push('inherited_members');
	if (unsupported.length) ref.unsupported = unsupported;
	return text;
}

export function renderApiReference(ref, onReference, python, context) {
	let text = pythonHtml(ref, python, context) ?? '';
	const unavailable = ref.missing ?? (ref.via ? [] : [ref.target]);
	// A dynamically populated module may have hundreds of missing exports.
	// Keep the full list in the review report without burying the article.
	for (const target of unavailable.slice(0, 3)) {
		text +=
			'<p><strong>API reference unavailable</strong> <code>' + escapeHtml(target) + '</code></p>\n';
	}
	if (unavailable.length > 3)
		text += '<p>Additional unavailable API references: ' + (unavailable.length - 3) + '</p>\n';
	onReference?.(ref);
	return { type: 'html', raw: ref.raw, block: true, text };
}
