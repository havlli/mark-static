import { parseDocument } from 'htmlparser2';
import { appendChild, findAll, innerText, replaceElement } from 'domutils';

const wrapper = parseDocument('<div></div>').children[0];
const copy = parseDocument(
	'<button type="button" class="ms-copy-code" hidden><i class="fa-regular fa-copy" aria-hidden="true"></i></button>'
).children[0];

function wrap(node, className, control) {
	const container = wrapper.cloneNode();
	container.attribs.class = className;
	replaceElement(node, container);
	appendChild(container, node);
	appendChild(container, control);
}

// Keep controls outside the source element and its horizontal scroll area.
// Only trusted templates introduce buttons. Never enable them in raw Markdown.
export function addArticleControls(document, messages) {
	const blocks = findAll((node) => node.name === 'pre', document.children);
	for (const node of blocks) {
		let parent = node.parent;
		while (parent && !['a', 'pre', 'code', 'summary'].includes(parent.name)) parent = parent.parent;
		if (parent || !innerText(node).trim()) continue;
		const button = copy.cloneNode(true);
		button.attribs['aria-label'] = button.attribs.title = messages.copyCode;
		wrap(node, 'ms-code-block', button);
	}
}
