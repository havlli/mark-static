// These are block extensions, so examples in fenced or indented code remain literal.
// Parse child Markdown with the parent lexer to share references and highlighting.
const container =
	/^(:{3,})[ \t]*(code-group|tabs|note|tip|info|important|warning|caution|danger|details)(?:[ \t]+(.+)|\[(.+)\])?$/i;
const tabsTag = /^<(Tabs|code-group)(?:\s[^>]*)?>$/;
const themeImport = /^import\s+(Tabs|TabItem)\s+from\s+(['"])@theme\/\1\2;?$/;
const slashBlock =
	/^(\/{3,})\s+(tab|note|tip|info|important|warning|caution|danger|details)(?:\s*\|\s*(.+))?$/;
const shortcode = /^\{\{(?:<\s*(.*?)\s*>|%\s*(.*?)\s*%)\}\}/;

function hugoBlock(line) {
	const match = shortcode.exec(line);
	if (!match) return;
	const args = match[1] ?? match[2];
	const kind =
		/^(\/?(?:note|tip|info|important|warning|caution|danger|details|tabs|tab|steps|step))(?=\s|$)/.exec(
			args
		)?.[1];
	if (!kind) return;
	const syntax = line.slice(0, 3);
	const rest = line.slice(match[0].length).trimStart();
	const end = !kind.startsWith('/') && /\{\{(?:<\s*\/(\w+)\s*>|%\s*\/(\w+)\s*%)\}\}$/.exec(rest);
	if (end && end[0].startsWith(syntax) && (end[1] || end[2]) === kind)
		return { kind, args, syntax, inline: rest.slice(0, end.index) };
	return { kind, args, syntax, rest };
}

function attribute(tag, name) {
	return new RegExp('\\s' + name + '\\s*=\\s*(["\'])(.*?)\\1').exec(tag)?.[2];
}

function tabMarker(line, tag, opening, index) {
	if (tag === 'tabs' || tag === 'steps') {
		const item = hugoBlock(line);
		if (!item || item.rest || item.inline !== undefined || item.kind !== tag.slice(0, -1)) return;
		const value = attribute(item.args, 'tabID');
		const label =
			attribute(opening, 'tabName' + index) ||
			attribute(item.args, 'title') ||
			/^tab\s+["'](.+)["']$/.exec(item.args)?.[1] ||
			value;
		if (label || tag === 'steps') return { label, value };
	} else if (tag === 'code-group') {
		if (!/^<code-block\s[^>]*>$/.test(line)) return;
		const label = attribute(line, 'title');
		if (label) return { label, selected: /\sactive(?=\s|>)/.test(line) };
	} else if (tag === 'Tabs') {
		if (!/^<TabItem(?:\s[^>]*)?>$/.test(line)) return;
		const value = attribute(line, 'value');
		const label = attribute(line, 'label') || value;
		if (label) return { label, value, selected: /\sdefault(?=\s|>)/.test(line) };
	} else {
		const match = /^(?:={2,}|@tab)\s+(.+)$/.exec(line);
		if (match) return { label: match[1] };
	}
}

// Docusaurus examples also put an entire panel (or group) on one line.
// Only consume a complete chain of literal TabItems so stray prose survives.
function compactPanels(line, offset) {
	const items = [];
	const item = /(<TabItem(?:\s[^>]*)?>)(.*?)<\/TabItem>\s*/y;
	while (item.lastIndex < line.length) {
		const match = item.exec(line);
		const tab = match && tabMarker(match[1], 'Tabs');
		if (!tab || /<\/?Tab(?:s|Item)\b/.test(match[2])) return;
		const start = offset + match.index + match[1].length;
		items.push({ ...tab, start, end: start + match[2].length });
	}
	if (items.length) return items;
}

function panelBody(src, { start, end, indent }) {
	const content = src.slice(start, end);
	if (!indent) return content;
	return content
		.split('\n')
		.map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line))
		.join('\n');
}

// Only delimiters at the current depth can close a block or start its next tab.
// A fence may itself contain a complete example, including the closing delimiter.
function readBlock(src, closer, kind, tag) {
	const stack = [closer];
	const endTab =
		tag === 'tabs' || tag === 'steps'
			? closer.slice(0, -1)
			: tag === 'Tabs'
				? '</TabItem>'
				: '</code-block>';
	const grouped = kind === 'tabs' || kind === 'steps';
	const tabs = [];
	let fence;
	let start;
	let opening;
	for (const { 0: raw, index } of src.matchAll(/^.+$/gm)) {
		if (!index) {
			opening = raw;
			start = raw.length + 1;
			continue;
		}
		if (/^(?: {4}|\t)/.test(raw)) continue;
		const line = raw.trim();
		const marker = /^(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence) {
			if (marker?.startsWith(fence) && line === marker) fence = undefined;
			continue;
		}
		if (marker) {
			fence = marker;
			continue;
		}
		const hugo = hugoBlock(line);
		const delimiter =
			hugo && !hugo.rest && hugo.kind.startsWith('/') ? hugo.syntax + hugo.kind : line;
		if (delimiter === stack.at(-1)) {
			stack.pop();
			if (stack.length) continue;
			if (tabs.length && !tag) tabs.at(-1).end = index;
			if (grouped && (!tabs.length || !tabs.at(-1).end)) return;
			return { raw: src.slice(0, index + raw.length), body: src.slice(start, index), tabs };
		}
		const nested = container.exec(line) || slashBlock.exec(line);
		if (nested) stack.push(nested[1]);
		else if (
			hugo &&
			hugo.inline === undefined &&
			!hugo.kind.startsWith('/') &&
			!['tab', 'step'].includes(hugo.kind)
		)
			stack.push(hugo.syntax + '/' + hugo.kind);
		else {
			const nestedTag = tabsTag.exec(line);
			if (nestedTag) stack.push('</' + nestedTag[1] + '>');
		}
		if (stack.length !== 1 || !grouped) continue;
		const last = tabs.at(-1);
		const inPanel = last && !last.end;
		if (tag && delimiter === endTab && inPanel) {
			last.end = index;
			continue;
		}
		if (tag === 'Tabs' && !inPanel && line.startsWith('<TabItem')) {
			const panels = compactPanels(line, index + raw.indexOf('<'));
			if (panels) {
				for (const panel of panels) tabs.push(panel);
				continue;
			}
		}
		const tab = tabMarker(line, tag, opening, tabs.length + 1);
		if (tab) {
			if (last && !tag) last.end = index;
			if (tag && inPanel) return;
			if (tag === 'Tabs') tab.indent = raw.slice(0, raw.indexOf('<'));
			tabs.push({ ...tab, start: index + raw.length + 1 });
		} else if (!inPanel && line) return;
	}
}

export function blocks(lexer, text) {
	const top = lexer.state.top;
	lexer.state.top = true;
	const tokens = lexer.blockTokens(text);
	lexer.state.top = top;
	return tokens;
}

// PyMdown uses adjacent, individually closed tab blocks without a parent.
function slashTabs(lexer, src) {
	let offset = 0;
	const tokens = [];
	while (true) {
		const rest = src.slice(offset);
		const match = slashBlock.exec(rest.split('\n', 1)[0].trim());
		if (match?.[2] !== 'tab' || !match[3]) break;
		const block = readBlock(rest, match[1], 'tab');
		if (!block) break;
		tokens.push({ type: 'panel', label: match[3], tokens: blocks(lexer, block.body) });
		offset += block.raw.length;
		const gap = /^(?:[ \t]*\n)+(?= {0,3}\/{3,} +tab\b)/.exec(rest.slice(block.raw.length));
		if (!gap) break;
		offset += gap[0].length;
	}
	if (tokens.length) return { type: 'docsBlock', raw: src.slice(0, offset), kind: 'tabs', tokens };
}

function codeTab(code, index) {
	const info = code.lang || '';
	const label = /\[([^\]]+)\]\s*$/.exec(info)?.[1];
	code.lang = info.split(/[\s[{]/, 1)[0];
	return { type: 'panel', label: label || code.lang || String(index + 1), tokens: [code] };
}

export function escapeHtml(text) {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

function notice(kind, title, body, id, open, marker = '') {
	const label = title || kind[0].toUpperCase() + kind.slice(1);
	const anchor = id ? ` id="${escapeHtml(id)}"` : '';
	if (kind === 'details')
		return `<details${anchor}${open ? ' open' : ''}${marker}><summary>${label}</summary>${body}</details>\n`;
	return `<div data-ms-notice="${kind}"${anchor}${marker}><strong>${label}</strong>\n${body}</div>\n`;
}

export function renderQuote(token, blockMarker) {
	const [first, ...rest] = token.tokens;
	if (first?.type !== 'paragraph') return false;
	const marker = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|INFO|DANGER)\][ \t]*(?:\n|$)/i;
	const match = marker.exec(first?.text ?? '');
	const text = first?.tokens?.[0];
	if (!match || text?.type !== 'text' || !marker.test(text.text)) return false;
	const remaining = text.text.replace(marker, '');
	const tokens = first.tokens.slice(1);
	if (remaining) tokens.unshift({ ...text, text: remaining });
	if (tokens.length) rest.unshift({ ...first, tokens });
	return notice(match[1].toLowerCase(), '', this.parser.parse(rest), '', false, blockMarker);
}

// MkDocs and PyMdown nest Markdown under a four-space indent. Re-lex the
// body so fences, including file snippets, stay attached to their examples.
export function indentedBody(src, start) {
	const lines = [];
	let end = start;
	for (const [raw] of src.slice(start).matchAll(/[^\n]*\n|[^\n]+$/g)) {
		if (!/^(?: {4}|\t|\s*$)/.test(raw)) break;
		lines.push(raw.replace(/^(?: {4}|\t)/, ''));
		end += raw.length;
	}
	const body = lines.join('');
	if (body.trim()) return { body, end };
}

function indentedNotice(lexer, src) {
	const match = /^ {0,3}(!!!|\?\?\?\+?)[ \t]+([a-z][\w-]*)(?:[ \t]+"([^"\n]*)")?[ \t]*\n/i.exec(
		src
	);
	const block = match && indentedBody(src, match[0].length);
	if (!block) return;
	const [, marker, kind, label] = match;
	const title = label ?? kind[0].toUpperCase() + kind.slice(1);
	return {
		type: 'docsBlock',
		raw: src.slice(0, block.end),
		kind: marker === '!!!' ? 'notice' : 'details',
		noticeKind: kind.toLowerCase(),
		open: marker === '???+',
		title: lexer.inline(title),
		tokens: blocks(lexer, block.body)
	};
}

function indentedTabs(lexer, src) {
	const tokens = [];
	let offset = 0;
	while (true) {
		const tab = /^ {0,3}===[ \t]+"([^"\n]+)"[ \t]*\n/.exec(src.slice(offset));
		const block = tab && indentedBody(src, offset + tab[0].length);
		if (!block) break;
		tokens.push({ type: 'panel', label: tab[1], tokens: blocks(lexer, block.body) });
		offset = block.end;
	}
	if (tokens.length) return { type: 'docsBlock', raw: src.slice(0, offset), kind: 'tabs', tokens };
}

export const docsBlock = {
	name: 'docsBlock',
	level: 'block',
	start(src) {
		const index = src.search(
			/\n {0,3}(?=!!!|===[ \t]+"|\?\?\?|:::|\/{3,}\s|\{\{[<%]\s*(?:note|tip|info|important|warning|caution|danger|details|tabs|steps)\b|\{#|<(?:Tabs|code-group)[ >]|import (?:Tabs|TabItem) )/
		);
		if (index !== -1) return index + 1;
	},
	tokenizer(src) {
		if (/^ {0,3}===[ \t]+"/.test(src)) return indentedTabs(this.lexer, src);
		if (/^ {0,3}(?:!!!|\?\?\?)/.test(src)) return indentedNotice(this.lexer, src);
		if (!/^ {0,3}(?=:::|\/\/\/|\{\{[<%]|<[A-Z]|<code-group[ >]|import\s|\{#)/.test(src)) return;
		const anchor = /^ {0,3}\{#([\p{L}\p{M}\p{N}_.:-]+)\}[ \t]*(?:\n|$)/u.exec(src);
		if (anchor)
			return { type: 'html', raw: anchor[0], text: `<a id="${anchor[1]}"></a>\n`, block: true };
		// A layout component directly around a group would start an HTML
		// block that consumes its first code fence. Keep the wrapper separate.
		const wrapper =
			/^ {0,3}<([A-Z][\w.-]*)(?:[ \t][^>\n]*)?>[ \t]*\n(?= {0,3}<(?:Tabs|code-group)[ >])/.exec(
				src
			);
		if (wrapper && !/^(?:script|pre|style|textarea)$/i.test(wrapper[1]))
			return { type: 'html', raw: wrapper[0], text: wrapper[0], block: true };
		const line = src.split('\n', 1)[0];
		const compact = /^(<Tabs(?:\s[^>]*)?>)\s*(.*)<\/Tabs>$/.exec(line.trim());
		const opening = compact?.[1] ?? line.trim();
		if (themeImport.test(opening)) return { type: 'space', raw: line };
		const match = container.exec(opening);
		const slash = slashBlock.exec(opening);
		if (slash?.[2] === 'tab') return slashTabs(this.lexer, src);
		const hugo = hugoBlock(opening);
		if (hugo && (hugo.kind.startsWith('/') || ['tab', 'step'].includes(hugo.kind))) return;
		const component = tabsTag.exec(opening)?.[1];
		if (!match && !component && !hugo && !slash) return;
		const kind = component ? 'tabs' : (hugo?.kind ?? slash?.[2] ?? match[2].toLowerCase());
		const tag = component || (hugo && (kind === 'tabs' || kind === 'steps') ? kind : undefined);
		const closer = component
			? '</' + component + '>'
			: hugo
				? hugo.syntax + '/' + kind
				: (match || slash)[1];
		if (hugo?.inline !== undefined && tag) return;
		const block = compact
			? { raw: line, tabs: compactPanels(compact[2], line.indexOf('<TabItem')) }
			: hugo?.inline !== undefined
				? { raw: line, body: hugo.inline }
				: readBlock(src, closer, kind, tag);
		if (!block) return;
		const { raw, body, tabs } = block;
		const token = { type: 'docsBlock', raw, kind };
		if (kind === 'tabs' || kind === 'steps') {
			if (!tabs) return;
			const group = attribute(opening, 'groupId') || /^key:(\S+)$/.exec(match?.[3])?.[1];
			const defaultValue = attribute(opening, 'defaultValue');
			const tokens = tabs.map((tab) => ({
				type: 'panel',
				label: tab.label,
				value: tab.value,
				selected: defaultValue ? tab.value === defaultValue : tab.selected,
				tokens: blocks(this.lexer, panelBody(src, tab))
			}));
			return { ...token, tokens, group };
		}
		const tokens = blocks(this.lexer, hugo?.rest ? hugo.rest + '\n' + body : body);
		if (kind === 'code-group') {
			const code = tokens.filter((item) => item.type !== 'space');
			if (!code.length || code.some((item) => item.type !== 'code')) {
				return { ...token, kind: 'plain', tokens };
			}
			return { ...token, tokens: code.map(codeTab) };
		}
		const label = (
			match?.[3] ||
			match?.[4] ||
			slash?.[3] ||
			attribute(hugo?.args || '', 'title') ||
			''
		).trim();
		const suffix = /(?:^|\s+)\{#([\p{L}\p{M}\p{N}_.:-]+)\}$/u.exec(label);
		const title = this.lexer.inline(label.slice(0, suffix?.index));
		return { ...token, title, id: suffix?.[1], tokens };
	},
	renderer({ kind, group, title, tokens, id, open, noticeKind }, marker = '') {
		if (kind === 'plain') return this.parser.parse(tokens);
		if (kind === 'steps')
			return (
				'<ol>' +
				tokens.map((item) => '<li>' + this.parser.parse(item.tokens) + '</li>').join('\n') +
				'</ol>\n'
			);
		if (kind !== 'tabs' && kind !== 'code-group')
			return notice(
				kind === 'notice' ? noticeKind : kind,
				this.parser.parseInline(title),
				this.parser.parse(tokens),
				id,
				open,
				marker
			);

		const panels = tokens.map(({ label, value, selected, tokens }) => {
			const active = selected ? ' data-ms-default="true"' : '';
			return `<div data-ms-panel="${escapeHtml(value || label)}"${active}${marker}><strong>${escapeHtml(label)}</strong>\n${this.parser.parse(tokens)}</div>`;
		});
		return `<div data-ms-tabs="${escapeHtml(group || '')}"${marker}>${panels.join('\n')}</div>\n`;
	}
};
