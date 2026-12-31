import { isUtf8 } from 'node:buffer';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { lexer, walkTokens } from 'marked';
import { parseMarkdown } from '../src/lib/markdown/metadata.js';
import { visibilityReason } from '../src/lib/visibility.js';
import { isPublicPath, literalEntries, markdownExtension as markdown } from './content-paths.mjs';
import { relativeDir } from './detect-import.mjs';

const limit = 1024 * 1024;

function validPath(name) {
	return isPublicPath(name) && markdown.test(name) && !/[%?#\p{Cc}\p{Bidi_Control}]/u.test(name);
}

// A ref selects one literal document. Refuse ambiguous spelling, nested
// checkouts, drafts and transitive refs, even on a case-insensitive disk.
function reader(root) {
	const { entry } = literalEntries(root);
	const bodies = new Map();
	return (name, files) => {
		const file = path.join(root, name);
		if (!bodies.has(name)) {
			const stat = entry(name);
			if (stat === undefined || stat?.isFile()) files.add(file);
			if (!stat?.isFile()) return stat;
			if (stat.size > limit) return null;
			const bytes = readFileSync(file);
			if (!isUtf8(bytes) || bytes.includes(0)) return null;
			const raw = bytes.toString();
			const { content, data } = parseMarkdown(raw);
			if (visibilityReason(data, name) || data.ref !== undefined) return null;
			if (!raw.endsWith(content) || !content.trim()) return null;
			bodies.set(name, content);
		}
		files.add(file);
		return bodies.get(name);
	};
}

// Treat replacement keys as data. Support escaped punctuation and single
// punctuation character classes used by framework guides, never run a regex
// from a document. Cap work before constructing an expanded string.
function replace(text, replacements = {}) {
	if (!replacements || typeof replacements !== 'object' || Array.isArray(replacements)) return;
	const rules = Object.entries(replacements);
	if (rules.length > 64) return;
	for (const [pattern, value] of rules) {
		if (!pattern || pattern.length > 1024 || typeof value !== 'string') return;
		let key = pattern.replace(
			/\\([^\w\s])|\[([(){}])\]/g,
			(_, escaped, single) => escaped || single
		);
		// Some guides spell a two-part version as \d+\.\d+. Bind it
		// only when the surrounding literal text picks a unique version.
		const version = '\\d+.\\d+';
		if (key.includes(version)) {
			const [before, after, more] = key.split(version);
			if (more !== undefined) continue;
			const matches = new Set();
			for (const match of text.matchAll(/\b\d+\.\d+\b/g)) {
				if (
					text.endsWith(before, match.index) &&
					text.startsWith(after, match.index + match[0].length)
				)
					matches.add(match[0]);
			}
			if (matches.size !== 1) continue;
			key = key.replace(version, matches.values().next().value);
		}
		let size = text.length;
		if (value.length > key.length) {
			for (let i = text.indexOf(key); i !== -1; i = text.indexOf(key, i + key.length)) {
				size += value.length - key.length;
				if (size > limit) return;
			}
		}
		text = text.replaceAll(key, () => value);
	}
	return text;
}

// Only paired standalone markers delimit an override. A literal example in
// a fenced block is part of the article, even if it looks like a marker.
function sections(markdown) {
	const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
	const pairs = new Map();
	const unmatched = new Set();
	let fence, start;
	for (const [index, line] of lines.entries()) {
		const delimiter = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
		if (delimiter) {
			if (!fence) fence = delimiter[1];
			else if (delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = undefined;
		}
		if (fence) continue;
		const marker = /^( {0,3})\[\/\/\]: # (['"])([\w-]+)\2[ \t]*$/.exec(line);
		if (!marker) continue;
		const [, indent, , name] = marker;
		if (start?.name === name) {
			if (pairs.has(name) || pairs.size >= 256) return;
			pairs.set(name, { ...start, end: index });
			start = undefined;
		} else {
			if (start) unmatched.add(start.name);
			start = { name, index, indent };
		}
	}
	if (start) unmatched.add(start.name);
	return { lines, pairs, unmatched };
}

function compose(parent, child, replacements) {
	const base = sections(parent);
	const overrides = sections(child);
	if (!base || !overrides || overrides.unmatched.size)
		return { issue: 'Check duplicate or unpaired section markers.' };
	for (const name of overrides.pairs.keys()) {
		if (!base.pairs.has(name)) return { issue: 'Missing shared section ' + name + '.' };
	}
	const inherited = [];
	const pieces = [];
	let next = 0;
	for (const [name, { index, end, indent }] of base.pairs) {
		inherited.push(base.lines.slice(next, index).join('\n'));
		const local = overrides.pairs.get(name);
		if (local) {
			pieces.push({ text: inherited.join('\n') });
			inherited.length = 0;
			const lines = overrides.lines.slice(local.index + 1, local.end);
			pieces.push({
				local: true,
				text: lines
					.map(
						(line) =>
							line &&
							indent + (line.startsWith(local.indent) ? line.slice(local.indent.length) : line)
					)
					.join('\n')
			});
		} else inherited.push(base.lines.slice(index + 1, end).join('\n'));
		next = end + 1;
	}
	inherited.push(base.lines.slice(next).join('\n'));
	pieces.push({ text: inherited.join('\n') });
	const output = [];
	let length = 0;
	for (const part of pieces) {
		const text = part.local ? part.text : replace(part.text, replacements);
		if (text === undefined || (length += text.length) > limit)
			return { issue: 'Check the replacement map and shared article size.' };
		output.push(text);
	}
	// Some framework guides add their own prose outside named sections.
	// Keep it once, without duplicating text already present in the guide.
	next = 0;
	for (const { index, end } of [...overrides.pairs.values(), { index: overrides.lines.length }]) {
		const extra = overrides.lines.slice(next, index).join('\n').trim();
		if (extra && !output.some((text) => text.includes(extra))) output.push('\n' + extra);
		next = end + 1;
	}
	const body = output.join('\n');
	if (body.length > limit || !body.trim())
		return { issue: 'Check the resulting shared article size.' };
	return {
		body,
		issue: base.unmatched.size ? 'Check unpaired source section markers.' : undefined
	};
}

// Keep local articles editable. An import or export snapshots only the
// referenced bodies that would otherwise require a separate checkout.
export function sharedArticles(contentRoot, project, settings) {
	if (!project && settings === undefined) return;
	if (settings !== undefined) {
		if (!settings || typeof settings !== 'object' || Array.isArray(settings))
			throw new Error('sharedMarkdown must map refs to Markdown files or snapshots.');
		for (const [ref, item] of Object.entries(settings)) {
			if (
				!validPath(ref) ||
				!item ||
				(item.file === undefined
					? typeof item.markdown !== 'string' || item.markdown.length > limit
					: !validPath(item.file) || item.markdown !== undefined)
			)
				throw new Error('Invalid sharedMarkdown entry: ' + ref);
		}
	}
	const local = reader(contentRoot);
	const root = project?.projectRoot;
	const checkout = root && reader(root);
	const directory = root
		? relativeDir(root, project.source ?? contentRoot)
		: path.basename(contentRoot);
	const docs = /^(?:.*?\/)?(?:docs|documentation)\//.exec(directory + '/')?.[0];
	return (source, { ref, replace }, content) => {
		if (typeof ref !== 'string' || !markdown.test(ref)) return;
		const files = new Set();
		const problem = {
			ref,
			files,
			issue: 'Supply a matching public Markdown file or check its ref.'
		};
		if (!validPath(ref) || content.length > limit) return problem;
		const stored = settings && Object.hasOwn(settings, ref) && settings[ref];
		let file, text;
		try {
			if (stored) {
				file = stored.file;
				text = file ? local(file, files) : stored.markdown;
			} else if (project) {
				// Repository paths are rooted at the selected docs tree. Never
				// discover arbitrary checkout files from a frontmatter value.
				const prefix = directory + '/';
				const inTree = ref.startsWith(prefix);
				const fromDocs = checkout && docs && ref.startsWith(docs);
				if (!fromDocs || inTree) {
					file = inTree ? ref.slice(prefix.length) : ref;
					text = local(file, files);
				}
				if (fromDocs && text === undefined && (!inTree || project.source !== contentRoot)) {
					file = undefined;
					text = checkout(ref, files);
				}
			}
		} catch {
			return problem;
		}
		if (file === source || typeof text !== 'string') return problem;
		const merged = compose(text, content, replace);
		return {
			ref,
			files,
			...merged,
			original: text,
			local: content,
			setting: file ? { file } : { markdown: text }
		};
	};
}

// A source fallback belongs only to a URL actually inherited from the
// shared article. Identical URLs in a local override require manual review.
function links(body) {
	const urls = new Set();
	walkTokens(lexer(body), (token) => {
		if (token.type === 'link' || token.type === 'image') urls.add(token.href);
	});
	return urls;
}

export function inheritedLink(shared, url) {
	if (!shared?.body) return false;
	if (!shared.urls) {
		shared.urls = links(shared.original);
		for (const local of links(shared.local)) shared.urls.delete(local);
	}
	return shared.urls.has(url);
}
