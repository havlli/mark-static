import { escapeHtml } from '../src/lib/markdown/blocks.js';

// mkdocstrings directives occupy a Markdown block. A single word can also
// start a custom container, so require evidence before consuming one.
const directive = /^ {0,3}:::[ \t]+([a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*)[ \t]*(?=\n|$)/;
const container = /^(?:tabs|note|tip|info|important|warning|caution|danger|details)$/i;

export function readApiReference(src) {
	const match = directive.exec(src);
	if (!match || container.test(match[1])) return;
	const target = match[1];
	const rest = src.slice(match[0].length);
	const settings =
		/^\n(?:[ \t]*\n)*(?: {4}|\t)(?:handler|options|members|rendering|selection):/.test(rest);
	if (!target.includes('.') && !settings && rest.trim()) return;
	let raw = match[0];
	if (settings) {
		let end = raw.length;
		for (const [line] of rest.matchAll(/\n[^\n]*/g)) {
			if (!/^\n(?: {4}|\t|\s*$)/.test(line)) break;
			end += line.length;
		}
		raw = src.slice(0, end).trimEnd();
	}
	return { raw, target };
}

export function renderApiReference(ref, onReference) {
	const { raw, target } = ref;
	onReference?.(ref);
	return {
		type: 'html',
		raw,
		block: true,
		text:
			'<p><strong>API reference unavailable</strong> <code>' + escapeHtml(target) + '</code></p>\n'
	};
}
