import { parseDocument } from 'htmlparser2';
import { escapeHtml } from '../src/lib/markdown/blocks.js';

const svgTags = new Set(
	'svg g defs path rect circle ellipse line polyline polygon linearGradient radialGradient stop title desc text tspan use'.split(
		' '
	)
);
const svgAttrs = new Set(
	'id viewBox x y x1 y1 x2 y2 cx cy r rx ry width height d points transform opacity fill-opacity stroke-width stroke-linecap stroke-linejoin offset font-size text-anchor'.split(
		' '
	)
);

// Rebuild static SVGs from geometry and local paint references,
// with no foreign content, animation, CSS, events or remote resources.
export function staticSvg(bytes) {
	const document = parseDocument(new globalThis.TextDecoder().decode(bytes), { xmlMode: true });
	const svg = document.children.find((node) => node.name === 'svg');
	if (!svg) return;
	function serialize(node, depth = 0) {
		if (depth > 64) return '';
		if (node.type === 'text') return escapeHtml(node.data);
		if (!svgTags.has(node.name)) return '';
		let attrs = node === svg ? ' xmlns="http://www.w3.org/2000/svg"' : '';
		for (const [name, value] of Object.entries(node.attribs)) {
			if (name === 'href' || name === 'xlink:href') {
				if (/^#[\w.-]+$/.test(value)) attrs += ' href="' + value + '"';
			} else if (['fill', 'stroke', 'stop-color'].includes(name)) {
				if (/^(?:[\w#-]+|rgba?\([\d.,% ]+\)|url\(#[\w.-]+\))$/.test(value))
					attrs += ' ' + name + '="' + value + '"';
			} else if (svgAttrs.has(name)) attrs += ' ' + name + '="' + escapeHtml(value) + '"';
		}
		return (
			'<' +
			node.name +
			attrs +
			'>' +
			node.children.map((child) => serialize(child, depth + 1)).join('') +
			'</' +
			node.name +
			'>'
		);
	}
	return new globalThis.TextEncoder().encode(serialize(svg));
}
