import fs from 'node:fs/promises';
import path from 'node:path';
import { URL } from 'node:url';
import { findAll, innerText } from 'domutils';
import { parseDocument } from 'htmlparser2';
import { escapeHtml } from '../markdown/blocks.js';

const directory = 'mark-static-markdown';
const block =
	/^(?:article|section|div|p|h[1-6]|pre|blockquote|ul|ol|table|details|summary|dl|dd|dt|hr|figure|figcaption)$/;

function text(value) {
	return String(value)
		.replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, ' ')
		.replace(/([\\`*[\]<>|~]|(?<!\w)_|_(?!\w))/g, '\\$1')
		.replace(
			/^(\s*)([-+#]|\d+[.)])(?= )/,
			(_, space, marker) => space + marker.slice(0, -1) + '\\' + marker.at(-1)
		);
}

function code(node) {
	const pre = node.name === 'pre';
	const value = innerText(node);
	let size = pre ? 3 : 1;
	for (const match of value.matchAll(/`+/g)) size = Math.max(size, match[0].length + 1);
	const fence = '`'.repeat(size);
	if (!pre) {
		const pad = /^`|`$/.test(value) ? ' ' : '';
		return fence + pad + value.replace(/\r?\n/g, ' ') + pad + fence;
	}
	const child = node.children.find((part) => part.name === 'code');
	const language = /(?:^|\s)language-([\w.+-]+)(?=\s|$)/.exec(child?.attribs.class)?.[1] ?? '';
	return fence + language + '\n' + value.replace(/\n$/, '') + '\n' + fence;
}

// The compiler already resolved relative links, fragments and asset paths.
// Keep these links pointed at the live HTML, including its canonical anchors.
// Never turn credentials, signed queries or unsafe schemes into download URLs.
function destination(href, origin, route) {
	if (!href || /[\\\p{Cc}\p{Bidi_Control}]/u.test(href) || href.startsWith('//')) return;
	const local = href.startsWith('/') || href.startsWith('#');
	const url = URL.parse(href, (origin || 'https://local.invalid') + route);
	if (!url || url.username || url.password || /[=&]/.test(url.hash)) return;
	if (!local && (url.search || !/^https?:\/\//i.test(href))) return;
	return ((local ? origin : url.origin) + url.pathname + url.hash)
		.replaceAll('(', '%28')
		.replaceAll(')', '%29');
}

// Convert only the sanitized article fragment. Site navigation, source paths,
// YAML, HTML comments and unexpanded source never enter this pass.
function articleMarkdown(html, title, origin, route) {
	const document = parseDocument(html);
	let hasTitle = false;
	function body(node) {
		const lines = [];
		let inline = '';
		function flush() {
			if (inline.trim()) lines.push(inline.trim());
			inline = '';
		}
		for (const child of node.children) {
			const part = render(child);
			if (!part) continue;
			if (block.test(child.name)) {
				flush();
				lines.push(part);
			} else inline += part;
		}
		flush();
		return lines.join('\n\n');
	}
	function render(node) {
		if (node.type === 'text') return text(node.data);
		const { name, attribs, children } = node;
		if (
			node.type !== 'tag' ||
			name === 'button' ||
			attribs.hidden !== undefined ||
			attribs['aria-hidden']?.toLowerCase() === 'true' ||
			attribs.role === 'doc-backlink' ||
			attribs.class === 'ms-heading-anchor'
		)
			return '';
		if (name === 'br') return '  \n';
		if (name === 'hr') return '---';
		if (name === 'code' || name === 'pre') return code(node);
		if (attribs.role === 'doc-noteref') return '[^' + innerText(node) + ']';
		if (name === 'img' || name === 'a') {
			const image = name === 'img';
			const href = image ? attribs.src : attribs.href;
			const to = destination(href, origin, route);
			const label = image ? text(attribs.alt || 'Image') : body(node);
			if (!to) return href && innerText(node) === href ? '' : label;
			return label ? (image ? '!' : '') + '[' + label + '](' + to + ')' : '';
		}
		if (name === 'ul' || name === 'ol') {
			return children
				.filter((item) => item.name === 'li')
				.map((item, index) => {
					const note = node.parent.attribs?.role === 'doc-endnotes';
					const marker = note
						? '[^' + (index + 1) + ']: '
						: name === 'ul'
							? '- '
							: index + 1 + '. ';
					return marker + body(item).replaceAll('\n', '\n' + ' '.repeat(note ? 4 : marker.length));
				})
				.join('\n');
		}
		if (name === 'table') {
			const rows = findAll((item) => item.name === 'tr', children).map((row) =>
				row.children
					.filter((item) => /^(?:td|th)$/.test(item.name))
					.map((item) => body(item).replace(/\n+/g, ' '))
			);
			if (!rows.length) return '';
			rows.splice(
				1,
				0,
				rows[0].map(() => '---')
			);
			return rows.map((row) => '| ' + row.join(' | ') + ' |').join('\n');
		}
		const value = body(node);
		if (!value) return '';
		if (/^h[1-6]$/.test(name)) {
			if (name === 'h1') hasTitle = true;
			return '#'.repeat(Number(name[1])) + ' ' + value.replace(/\s+/g, ' ');
		}
		if (name === 'blockquote') return '> ' + value.replaceAll('\n', '\n> ');
		if (name === 'strong' || name === 'b') return '**' + value + '**';
		if (name === 'em' || name === 'i') return '*' + value + '*';
		if (name === 'del' || name === 's') return '~~' + value + '~~';
		return value;
	}
	const result = body(document);
	return ((hasTitle ? '' : '# ' + text(title).trim() + '\n\n') + result).trim() + '\n';
}

// Generate in the private, freshly built tree before the atomic output swap.
// A user-supplied file or directory always owns its entire name.
export async function writePublicExports(root, { manifest, html }, site, base, origin = '') {
	const used = new Set((await fs.readdir(root)).map((file) => file.toLowerCase()));
	const available = (name) => {
		if (!used.has(name)) return true;
		console.warn('Keeping existing ' + name + '. Skipping automatic generation.');
		return false;
	};
	const write = (file, contents) => fs.writeFile(path.join(root, file), contents, { flag: 'wx' });
	const pages = manifest.pages.filter((page) => !page.draft);
	const link = (route) => destination(base + route, origin, '/');
	if (available('sitemap.xml')) {
		if (origin) {
			// A homepage that mirrors the first article uses its canonical URL.
			const routes = new Set(manifest.editions[0].useFirstPage ? [] : ['/']);
			for (const { route } of pages) routes.add(route);
			const items = [...routes].map(
				(route) => '  <url><loc>' + escapeHtml(link(route)) + '</loc></url>'
			);
			await write(
				'sitemap.xml',
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
					...items,
					'</urlset>',
					''
				].join('\n')
			);
		} else
			console.log(
				'Set --site-url https://docs.example.org/ to generate sitemap.xml with absolute URLs.'
			);
	}
	const markdown = available(directory);
	if (markdown) await fs.mkdir(path.join(root, directory));
	const index = ['# ' + text(site?.name || 'Documentation').trim(), ''];
	if (site?.description) index.push('> ' + text(site.description).trim(), '');
	index.push('## Documentation', '');
	for (const { route, title } of pages) {
		let target = route;
		if (markdown) {
			const file = directory + (route === '/' ? '/index' : route) + '.md';
			await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
			await write(file, articleMarkdown(html.get(route), title, origin, base + route));
			target = '/' + file;
		}
		index.push('- [' + text(title).trim() + '](' + link(target) + ')');
	}
	if (available('llms.txt')) await write('llms.txt', index.join('\n') + '\n');
}
