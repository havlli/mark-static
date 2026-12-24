import { Marked, Renderer } from 'marked';
import { markedHighlight } from 'marked-highlight';
import hljs from 'highlight.js';
import { parseDocument } from 'htmlparser2';
import { findAll } from 'domutils';
import { render } from 'dom-serializer';
import sanitizeHtml from 'sanitize-html';
import GithubSlugger from 'github-slugger';
import { headingTitle, parseMarkdown } from './metadata.js';

export function isExternalUrl(url) {
	return /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url);
}

function rewriteResources(html, resolveResource) {
	const document = parseDocument(html);
	const resources = findAll(
		(element) => element.attribs && (element.attribs.src || element.attribs.href),
		document.children
	);

	for (const { attribs } of resources) {
		const key = attribs.src ? 'src' : 'href';
		const url = attribs[key];
		if (key === 'src') attribs.loading = 'lazy';
		attribs[key] = resolveResource(url, key, attribs);
	}

	return render(document);
}

const sanitizeRenderedMarkdown = (html) =>
	sanitizeHtml(html, {
		allowedTags: sanitizeHtml.defaults.allowedTags.concat([
			'img',
			'h1',
			'h2',
			'h3',
			'h4',
			'h5',
			'h6',
			'pre',
			'code',
			'span',
			'table',
			'thead',
			'tbody',
			'tr',
			'th',
			'td',
			'kbd',
			'details',
			'summary'
		]),
		allowedAttributes: {
			...sanitizeHtml.defaults.allowedAttributes,
			a: ['href', 'name', 'target', 'rel', 'title'],
			code: ['class'],
			h1: ['id'],
			h2: ['id'],
			h3: ['id'],
			h4: ['id'],
			h5: ['id'],
			h6: ['id'],
			img: ['src', 'alt', 'title', 'width', 'height', 'loading'],
			pre: ['class'],
			span: ['class'],
			td: ['align'],
			th: ['align']
		},
		allowedSchemes: ['http', 'https', 'mailto', 'tel'],
		allowProtocolRelative: false,
		transformTags: {
			a(tagName, attribs) {
				if (attribs.href && /^https?:\/\//.test(attribs.href)) {
					return {
						tagName,
						attribs: {
							...attribs,
							target: '_blank',
							rel: 'noopener noreferrer'
						}
					};
				}

				return { tagName, attribs };
			}
		}
	});

const createRenderer = () => {
	const renderer = new Renderer();
	const slugger = new GithubSlugger();

	renderer.heading = function ({ tokens, depth }) {
		const title = headingTitle(tokens);
		const id = slugger.slug(title);
		return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
	};

	return renderer;
};

const marked = new Marked(
	markedHighlight({
		langPrefix: 'hljs language-',
		highlight(code, lang) {
			const language = hljs.getLanguage(lang) ? lang : 'plaintext';
			return hljs.highlight(code, { language }).value;
		}
	})
);

export async function renderMarkdownBody(body, resolveResource) {
	const html = await marked.parse(body, { renderer: createRenderer() });
	return rewriteResources(sanitizeRenderedMarkdown(html), resolveResource);
}

export async function renderMarkdownContent(markdown, page, basePath = '') {
	return renderMarkdownBody(parseMarkdown(markdown).content, (url, key) => {
		if (isExternalUrl(url)) return url;
		if (url.startsWith('/')) return basePath + url;
		if (key === 'src' && !url.startsWith('#')) return `${basePath}${page.assetsBase}/${url}`;
		return url;
	});
}
