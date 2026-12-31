import { blocks, escapeHtml } from './blocks.js';
import { mystLabel, mystTarget } from './myst.js';

const opening = /^( {0,3})(\x60{3,}|~{3,}|:{3,})[ \t]*\{([a-zA-Z][\w:.-]*)\}([^\n]*)(?:\n|$)/;
const notice =
	/^(?:admonition|attention|caution|danger|error|hint|important|info|note|seealso|tip|warning)$/;
const versions = new Map([
	['versionadded', 'Added in version'],
	['versionchanged', 'Changed in version'],
	['deprecated', 'Deprecated since version'],
	['versionremoved', 'Removed in version']
]);

// A malformed or unfinished directive is inert. Never let a delimiter in
// a nested code example close a colon fence and activate the following text.
function readFence(src, match) {
	const [, indent, delimiter] = match;
	let code;
	for (const { 0: line, index } of src.matchAll(/^ {0,3}(\x60{3,}|~{3,}|:{3,})[^\n]*$/gm)) {
		if (!index) continue;
		const marker = line.trim();
		if (delimiter[0] === ':' && (code || marker[0] !== ':')) {
			if (!code) code = /^(?:\x60+|~+)/.exec(marker)[0];
			else if (marker.startsWith(code) && /^(\x60+|~+)$/.test(marker)) code = undefined;
			continue;
		}
		if (marker.startsWith(delimiter) && /^(?:\x60+|~+|:+)$/.test(marker)) {
			let body = src.slice(match[0].length, index).replace(/\n$/, '');
			if (indent) body = body.replace(new RegExp('^ {1,' + indent.length + '}', 'gm'), '');
			return { raw: src.slice(0, index + line.length), body };
		}
	}
}

// Parse only flat directive options. No YAML objects, constructors or config.
function optionsFor(text) {
	const lines = text.split('\n');
	const options = new Map();
	const yaml = lines[0].trim() === '---';
	let i = yaml ? 1 : 0;
	for (; i < lines.length; i++) {
		const match = yaml
			? /^([\w-]+):(?:[ \t]+(.*))?$/.exec(lines[i])
			: /^:([\w-]+):(?:[ \t]+(.*))?$/.exec(lines[i]);
		if (!match) break;
		const [, key, value = ''] = match;
		if (options.has(key)) return;
		options.set(key, value.trim().replace(/^(["'])(.*)\1$/, '$2'));
	}
	if (yaml && lines[i++]?.trim() !== '---') return;
	if (i && !lines[i]?.trim()) i++;
	return { options, body: lines.slice(i).join('\n') };
}

// Consecutive tab directives share one accessible tab list, including
// tab-item panels inside a longer tab-set fence.
function tabs(lexer, src, name) {
	let end = 0;
	const tokens = [];
	while (true) {
		const gap = /^(?:[ \t]*\n)*/.exec(src.slice(end))[0].length;
		const rest = src.slice(end + gap);
		const match = opening.exec(rest);
		if (!match || match[3] !== name || !match[4].trim()) break;
		const fence = readFence(rest, match);
		const parsed = fence && optionsFor(fence.body);
		if (!parsed || [...parsed.options.keys()].some((key) => key !== 'selected' && key !== 'sync'))
			break;
		tokens.push({
			type: 'panel',
			label: match[4].trim(),
			value: parsed.options.get('sync'),
			selected: parsed.options.has('selected'),
			tokens: blocks(lexer, parsed.body + '\n')
		});
		end += gap + fence.raw.length;
	}
	if (tokens.length) return { type: 'docsBlock', kind: 'tabs', tokens, raw: src.slice(0, end) };
}

function staticBlock(lexer, name, argument, body, options, include, raw) {
	const only = (...keys) => [...options.keys()].every((key) => keys.includes(key));
	if (name === 'tab-set' && !argument && only('class'))
		return { type: 'docsBlock', kind: 'plain', tokens: blocks(lexer, body + '\n'), raw };
	if (versions.has(name) && argument && only('class')) {
		const warning = name === 'deprecated' || name === 'versionremoved';
		return {
			type: 'docsBlock',
			raw,
			kind: 'notice',
			noticeKind: warning ? 'warning' : 'info',
			title: lexer.inline(versions.get(name) + ' ' + argument),
			tokens: blocks(lexer, body + '\n')
		};
	}
	if (
		name === 'toctree' &&
		!argument &&
		only('caption', 'hidden', 'maxdepth', 'includehidden', 'titlesonly', 'class')
	) {
		const entries = [];
		for (const line of body.split('\n')) {
			if (!line.trim()) continue;
			const { target, caption, text } = mystTarget(line);
			if (!target || /[<>*\\\p{Cc}]/u.test(target)) return;
			if (/^https?:\/\//i.test(target)) entries.push({ external: true, target, text });
			else entries.push({ type: 'mystRole', role: 'doc', target, caption, text, raw: line });
		}
		if (!entries.length) return;
		return {
			type: 'mystTree',
			raw,
			tree: { caption: options.get('caption'), hidden: options.has('hidden'), entries }
		};
	}
	if (name === 'contents' && !body.trim() && only('local', 'depth', 'class', 'backlinks')) {
		const depth = options.get('depth');
		if (depth && !/^[1-9]\d*$/.test(depth)) return;
		return {
			type: 'mystContents',
			raw,
			title: argument,
			depth: Number(depth || 6),
			local: options.has('local')
		};
	}
	if (notice.test(name) && only('class')) {
		const type = name === 'admonition' ? options.get('class') || 'note' : name;
		const kind =
			{ hint: 'tip', attention: 'warning', error: 'danger', seealso: 'info' }[type] || type;
		const label =
			argument || (name === 'seealso' ? 'See also' : name[0].toUpperCase() + name.slice(1));
		return {
			type: 'docsBlock',
			raw,
			kind: 'notice',
			noticeKind: /^(note|tip|important|info|warning|caution|danger)$/.test(kind) ? kind : 'note',
			title: lexer.inline(label),
			tokens: blocks(lexer, body + '\n')
		};
	}
	if (name === 'rubric' && argument && !body.trim() && only('class'))
		return {
			type: 'paragraph',
			raw,
			text: argument,
			tokens: [{ type: 'strong', raw: argument, tokens: lexer.inline(argument) }]
		};
	if (
		(name === 'code-block' || name === 'code' || name === 'sourcecode') &&
		/^[\w.+-]*$/.test(argument) &&
		only('class', 'emphasize-lines', 'linenos')
	) {
		const lines = options.get('emphasize-lines');
		if (lines && !/^\d+(?:-\d+)?(?:, *\d+(?:-\d+)?)*$/.test(lines)) return;
		return {
			type: 'code',
			raw,
			lang: (argument || 'text') + (lines ? ' hl[' + lines.replaceAll('-', ':') + ']' : ''),
			text: body
		};
	}
	if (
		name === 'image' &&
		argument &&
		!body.trim() &&
		only('class', 'alt', 'width', 'height', 'target', 'align')
	) {
		const target = options.get('target');
		if (
			![argument, target].every(
				(url) => !url || !/[\s\\<>"\p{Cc}]|^(?:\/\/|(?!https?:)[a-z][\w+.-]*:)/iu.test(url)
			)
		)
			return;
		const dimensions = ['width', 'height']
			.map((key) => {
				const value = options.get(key);
				return value && /^\d+(?:px)?$/.test(value)
					? ' ' + key + '="' + parseInt(value, 10) + '"'
					: '';
			})
			.join('');
		const img =
			'<img src="' +
			escapeHtml(argument) +
			'" alt="' +
			escapeHtml(options.get('alt') || '') +
			'"' +
			dimensions +
			'>';
		const text = target ? '<a href="' + escapeHtml(target) + '">' + img + '</a>' : img;
		return { type: 'html', raw, block: true, text: text + '\n' };
	}
	if ((name === 'include' || name === 'literalinclude') && include && argument && !body.trim()) {
		const literal = name === 'literalinclude';
		const mode = ['literal', 'code', 'language'].filter((key) => options.has(key));
		if (
			mode.length > 1 ||
			!only(
				'start-line',
				'end-line',
				'start-after',
				'end-before',
				...(literal ? ['language', 'lines'] : ['literal', 'code'])
			)
		)
			return;
		const language = options.get('language') ?? options.get('code');
		if (language && !/^[\w.+-]+$/.test(language)) return;
		return include(
			{
				myst: options,
				file: argument,
				code: literal || !!mode.length,
				language: options.has('literal') ? 'text' : language
			},
			lexer,
			raw
		);
	}
}

export function mystDirective(include) {
	let depth = 0;
	return {
		name: 'mystDirective',
		level: 'block',
		tokenizer(src) {
			const match = opening.exec(src);
			if (!match) return;
			const name = match[3];
			const fence = readFence(src, match);
			const raw = fence?.raw ?? src;
			const parsed = fence && optionsFor(fence.body);
			const unsupported = () => ({ type: 'code', raw, text: raw, lang: 'text', mystIssue: name });
			if (!parsed || depth >= 16) return unsupported();
			const { options, body } = parsed;
			const label = options.get('name');
			options.delete('name');
			const anchor = label && mystLabel.tokenizer('(' + label + ')=');
			if (label && !anchor) return unsupported();
			depth++;
			const token =
				name === 'tab' || name === 'tab-item'
					? tabs(this.lexer, src, name)
					: staticBlock(this.lexer, name, match[4].trim(), body, options, include, raw);
			depth--;
			if (!token) return unsupported();
			return anchor ? { type: 'docsBlock', raw, kind: 'plain', tokens: [anchor, token] } : token;
		}
	};
}
