// Treat the documented Astro components as data. Only quoted attributes
// are read, and imports and MDX expressions are never evaluated.
function attributes(source) {
	return Object.fromEntries(
		Array.from(source.matchAll(/(\w+)=(["'])(.*?)\2/g), ([, name, , value]) => [name, value])
	);
}

function signature(source) {
	const attrs = attributes(source);
	const fields = [];
	if (attrs.name) fields.push('**`' + attrs.name + '`**');
	if (attrs.attributesTitle) fields.push('**' + attrs.attributesTitle + '**');
	if (attrs.type) fields.push('`' + attrs.type + '`');
	if (/ optional>$/.test(source)) fields.push('optional');
	for (const key of ['returns', 'default', 'since', 'deprecated']) {
		if (attrs[key]) fields.push(key + ' `' + attrs[key] + '`');
	}
	const runtime = source.match(/'Node.js': '([^']+)'/);
	if (runtime) fields.push('Node.js `' + runtime[1] + '`');
	return '\n' + fields.join(' · ') + '\n\n';
}

// Indentation in Signature is component nesting. Remove just that indent
// so examples in parameter descriptions become ordinary fenced Markdown.
function unwrapSignatures(text) {
	return text.replace(/^<Signature(?: .*)?(?<!\/)>\r?\n[\s\S]*?^<\/Signature>/gm, (block) => {
		let indent = 0;
		return block
			.split('\n')
			.map((line) => {
				if (/^ *<Param /.test(line)) indent = line.indexOf('<') + 2;
				if (/^ *<\/Param>/.test(line)) indent = Math.max(0, indent - 4);
				return line.slice(Math.min(indent, line.search(/\S|$/)));
			})
			.join('\n');
	});
}

function components(text, local) {
	return (
		text
			.replace(/^import (?:\w+|\{ CardList \}) from '@components\/[^'\n]+';\r?$/gm, '')
			.replace(/^\{\/\* .*? \*\/\}\r?$/gm, '')
			// Marked needs a blank line before the Markdown inside HTML blocks.
			.replace(/<td markdown="1">/g, '<td>\n')
			.replace(
				/<li markdown="1">([\s\S]*?)<\/li>/g,
				(_, body) => '<li>\n\n' + body.replace(/^ {4}/gm, '').trim() + '\n\n</li>'
			)
			.replace(/^ *<\/?(?:CardList|Fragment|ReadMore)\b[^>]*>\r?$/gm, '')
			.replace(/^ *(?:<Signature.*>|<Param (?:[^>"']|"[^"]*"|'[^']*')+>)/gm, signature)
			.replace(/ *<\/(?:Signature|Param)>\r?$/gm, '\n')
			.replace(
				/^ *<(a|LocalizedLink) href="([^"]+)">\s*<Card\s+([^>]+)\/>\s*<\/\1>/gm,
				(_, tag, href, props) => {
					const { title, body } = attributes(props);
					return '- [' + title + '](' + href + ') — ' + body;
				}
			)
			.replace(/^<MiddlewareInfo\s+([^>]+)\/>/gm, (_, props) => {
				const { version, github, npm } = attributes(props);
				return 'Version `' + version + '` · [GitHub](' + github + ') · [npm](' + npm + ')';
			})
			.replace(/^<LogoDisplay\s+([^>]+)\/>/gm, (_, props) => {
				const { darkSrc, lightSrc, alt } = attributes(props);
				const url = (src) => (local || !src.endsWith('.svg') ? src : 'https://expressjs.com' + src);
				const image = '![' + alt + '](' + url(darkSrc) + ')';
				return lightSrc === darkSrc
					? image
					: image + '\n\n[Alternate ' + alt + '](' + url(lightSrc) + ')';
			})
			.replace(
				/^ *<Alert type="(info|warning|alert)"(?: title="([^"]+)")?>/gm,
				(_, kind, title) =>
					':::' + (kind === 'alert' ? 'danger' : kind) + (title ? ' ' + title : '') + '\n'
			)
			.replace(/ *<\/Alert>/g, '\n:::')
			.replace(/^<PackageManagerCommand command=(["'])(.+)\1 \/>/gm, '```sh\n$2\n```')
	);
}

function links(text, version, local) {
	return text.replace(/\]\(\/(?:en\/)?([\w/-]+)(?=[#)])/g, (_, name) => {
		const route = name.replace(/\/$/, '');
		const versioned = /^(api|starter)(\/|$)|^guide\/(?!migrating-|database-integration)/.test(
			route
		);
		return '](/' + (versioned ? version + '/' : '') + route + (versioned && !local ? '/' : '');
	});
}

export default {
	transformMarkdown(markdown, { file, options, mapUnfenced }) {
		const version = file.match(/^(\dx)\//)?.[1] ?? '5x';
		if (file.includes('/api/')) markdown = mapUnfenced(markdown, unwrapSignatures);
		let hasTitle = false;
		markdown = mapUnfenced(markdown, (text) => {
			hasTitle ||= /^# /m.test(text);
			return links(components(text, options.local), version, options.local);
		});
		// In Astro the layout supplies the page title.
		return markdown.replace(/^---\r?\ntitle: (.+)\r?\n(?:[^\n]*\n)*?---\r?\n/, (header, title) => {
			if (file === 'resources/index.mdx' && !/^order:/m.test(header))
				header = header.replace(/^---/, '---\norder: -1');
			return hasTitle ? header : header + '\n# ' + title.replace(/^(['"])(.+)\1$/, '$2') + '\n\n';
		});
	}
};
