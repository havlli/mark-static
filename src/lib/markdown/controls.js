import { parseDocument } from 'htmlparser2';
import { appendChild, findAll, innerText, replaceElement } from 'domutils';
import { headingText } from './footnotes.js';

const wrapper = parseDocument('<div></div>').children[0];
const copy = parseDocument(
	'<button type="button" class="ms-copy-code" hidden><i class="fa-regular fa-copy" aria-hidden="true"></i></button>'
).children[0];
const permalink = parseDocument(
	'<a class="ms-heading-anchor"><i class="fa-solid fa-link" aria-hidden="true"></i></a>'
).children[0];

function wrap(node, className, control) {
	const container = wrapper.cloneNode();
	container.attribs.class = className;
	replaceElement(node, container);
	appendChild(container, node);
	appendChild(container, control);
}

// Sibling controls leave the heading's accessible name and the code's scroll
// area intact. Never nest controls inside an authored link or literal example.
export function addArticleControls(document, messages) {
	const blocks = findAll(
		(node) => node.name === 'pre' || (node.attribs.id && /^h[1-6]$/.test(node.name)),
		document.children
	);
	for (const node of blocks) {
		let parent = node.parent;
		while (parent && !['a', 'pre', 'code', 'summary'].includes(parent.name)) parent = parent.parent;
		if (parent) continue;
		const text = (node.name === 'pre' ? innerText(node) : headingText(node)).trim();
		if (node.name === 'pre') {
			if (!text) continue;
			const button = copy.cloneNode(true);
			button.attribs['aria-label'] = button.attribs.title = messages.copyCode;
			wrap(node, 'ms-code-block', button);
		} else {
			const link = permalink.cloneNode(true);
			const { id } = node.attribs;
			// The prerender crawler uses decodeURI. Leave reserved fragment
			// characters such as the colon in an API ID intact, as the outline does.
			link.attribs.href = '#' + encodeURI(id);
			link.attribs['aria-label'] = messages.permalink.replace(
				'{title}',
				() => text.replace(/\s+/g, ' ') || id
			);
			wrap(node, 'ms-heading', link);
		}
	}
}
