import path from 'node:path';
import { filter, innerText } from 'domutils';
import { parseDocument } from 'htmlparser2';
import { escapeHtml } from '../src/lib/markdown/blocks.js';

// PyMdown's quoted one-line notation and file lists share a root and selectors.
// Parse only at a block boundary or on a whole line inside an eligible fence.
const marker = /^([ \t]*)(;*)-+8<-+(?:[ \t]+(?:"([^"\n]+)"|'([^'\n]+)'))?[ \t]*(?=\n|$)/;
const closer = /^[ \t]*-+8<-+[ \t]*$/m;

const section = /(?<![-;])-+8<-+[ \t]+\[[ \t]*(start|end)[ \t]*:[ \t]*([a-z][\w-]*)[ \t]*\]/i;

function entry(target, indent) {
	const colon = /^[a-z][\w+.-]*:\//i.test(target) ? -1 : target.indexOf(':');
	const file = colon < 0 ? target : target.slice(0, colon);
	const selector = colon < 0 ? undefined : target.slice(colon + 1);
	return { file, selector, indent, root: true, pymdown: true };
}

export function readSnippets(src) {
	const match = marker.exec(src);
	if (!match) {
		// A shared Markdown file can also be published as a page of its own.
		const line = src.split('\n', 1)[0].trimEnd();
		const boundary = section.exec(line);
		if (boundary && boundary[0] === line.trim()) return { raw: line, entries: [] };
		return;
	}
	const [line, space, escaped, double, single] = match;
	if (escaped) return { raw: line, literal: line.replace(';', '') };
	const target = double ?? single;
	if (target) return { raw: line, entries: [entry(target.trim(), space)] };
	const rest = src.slice(line.length + 1);
	const end = closer.exec(rest);
	if (!end) return;
	const entries = [];
	for (const item of rest.slice(0, end.index).split('\n')) {
		const name = item.trim();
		if (name.startsWith(';')) continue;
		entries.push(name ? entry(name, /^[ \t]*/.exec(item)[0]) : null);
	}
	if (!entries.at(-1)) entries.pop();
	return { raw: src.slice(0, line.length + 1 + end.index + end[0].length), entries };
}

// Inspect only standalone markers that survived sanitization in visible prose.
// This pass never opens files or expands directives.
export function visibleSnippets(node, escapedSnippets, unexpandedSnippets) {
	const text = node.data;
	let end = 0;
	for (const match of text.matchAll(/^[ \t]*-+8<-+/gm)) {
		if (match.index < end || (!match.index && node.prev)) continue;
		const group = readSnippets(text.slice(match.index));
		if (!group?.entries?.length) continue;
		end = match.index + group.raw.length;
		if (end === text.length && node.next) continue;
		const key = group.raw.trim();
		const escaped = escapedSnippets.get(key);
		if (escaped) {
			escapedSnippets.set(key, escaped - 1);
			continue;
		}
		for (const spec of group.entries)
			if (spec)
				unexpandedSnippets.push(spec.selector ? spec.file + ':' + spec.selector : spec.file);
	}
}

export function selectSnippet(text, selector, requirePair = false) {
	let lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
	if (selector && /^[a-z][\w-]*$/i.test(selector)) {
		const selected = [];
		let found = false;
		let closed = false;
		for (const line of lines) {
			const match = section.exec(line);
			if (!match) {
				if (found && !closed) selected.push(line);
			} else if (match[2] === selector) {
				if (match[1].toLowerCase() === 'end') {
					if (!requirePair) break;
					if (!found || closed) return;
					closed = true;
				} else {
					if (requirePair && found) return;
					found = true;
				}
			}
		}
		if (!found || (requirePair && !closed)) return;
		return selected.join('\n');
	}
	if (selector) {
		// Bounds are inclusive and one-based. A single bound reads to EOF.
		const selected = [];
		const index = (value) => (value < 0 ? lines.length + 1 + Number(value) : Number(value));
		let remaining = text.length + 1;
		for (const range of selector.split(',')) {
			const match = /^(-?\d+)?(?::(-?\d+)?)?$/.exec(range);
			if (!match || !range) return;
			const start = index(match[1] ?? 1);
			const end = index(match[2] ?? lines.length);
			if (start < 1 || start > end || end > lines.length) return;
			// A repeated range must not amplify a small input without bound.
			for (let i = start - 1; i < end; i++) {
				remaining -= lines[i].length + 1;
				if (remaining < 0) return;
				selected.push(lines[i]);
			}
		}
		lines = selected;
	}
	return lines.filter((line) => !section.test(line)).join('\n');
}

// Use the regular asset pipeline. Never insert raw SVG into article HTML.
export function snippetImage(raw, name, text) {
	const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(text)?.[1];
	const alt =
		(title && innerText(parseDocument(title)).trim()) ||
		path.posix.basename(name).slice(0, -4).replace(/[-_]+/g, ' ');
	const href = '/' + name.split('/').map(encodeURIComponent).join('/');
	return { type: 'html', raw, block: true, text: `<img src="${href}" alt="${escapeHtml(alt)}">\n` };
}

// Some manuals hide a setup cell that only their own generator executes.
// Consume just that complete wrapper before sanitization drops its style.
function hiddenSetup(text) {
	const lines = text.trim().split('\n', 6);
	if (lines.length !== 5) return false;
	const [open, start, body, end, close] = lines.map((line) => line.trim());
	if (
		!/^<div\s+(?:hidden|style\s*=\s*(["'])\s*display\s*:\s*none\s*;?\s*\1)\s*>$/i.test(open) ||
		!/^<\/div>$/i.test(close) ||
		/[<>]/.test(start) ||
		/^(?:`{3,}|~{3,})/.exec(start)?.[0] !== end
	)
		return false;
	return !!readSnippets(body)?.entries?.length;
}

// MkDocs manuals also embed SVG snippets in groups of HTML figures. Only
// replace standalone text inside figure wrappers, never attributes, comments,
// scripts, literal examples or an entire HTML block parsed as Markdown.
export function expandFigures(token, expand) {
	if (!token?.text.includes('8<-')) return;
	if (hiddenSetup(token.text)) return { type: 'space', raw: token.raw };
	const { children } = parseDocument(token.text, { withStartIndices: true, withEndIndices: true });
	const nodes = filter((node) => node.type === 'text' && node.data.includes('8<-'), children);
	let offset = 0;
	const output = [];
	for (const node of nodes) {
		let parent = node.parent;
		while (parent.name === 'div' || parent.name === 'figure') parent = parent.parent;
		if (parent === node.parent || parent.type !== 'root') continue;
		const marker = token.text.slice(node.startIndex, node.endIndex + 1).trim();
		const snippet = readSnippets(marker);
		const spec = snippet?.entries?.[0];
		if (!spec || snippet.raw !== marker || spec.selector || !/\.svg$/i.test(spec.file)) continue;
		const result = expand(spec, marker);
		output.push(
			token.text.slice(offset, node.startIndex),
			result.type === 'html' ? result.text : escapeHtml(result.text)
		);
		offset = node.endIndex + 1;
	}
	if (offset) token.text = output.join('') + token.text.slice(offset);
	return token;
}
