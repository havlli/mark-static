import { included, markdown } from './try-input.js';
import { footnoteAdvice } from '../lib/markdown/footnotes.js';
import { labels } from '../lib/preview.js';

// Only export reader-relative filenames and simple section IDs. Never copy
// arbitrary HTML, page titles, link labels, directive arguments or URLs.
function reviewPath(path) {
	return path?.length <= 512 &&
		/^[\p{L}\p{M}\p{N}_.~ /-]+$/u.test(path) &&
		!path.includes('//') &&
		!/(?:^|\/)\.[^./]/.test(path)
		? path
		: '';
}

export function localName(url) {
	try {
		const [path, hash = ''] = url.split('?')[0].split(/#(.*)/s);
		const local = reviewPath(decodeURIComponent(path));
		if (!local && path) return '';
		const section = /^(?:@[\w.-]+\/)?[\p{L}\p{M}\p{N}_.#-]+$/u.test(hash);
		return local + (section && hash.length <= 128 ? '#' + hash : '');
	} catch {
		return '';
	}
}

const guidance = {
	'Page missing': 'Check the file path or include the missing manual.',
	'Page left out': 'Check the selection and visibility settings before including this page.',
	'Heading missing': 'Check the section ID. The reader opens the page instead.',
	'Outside the folder': 'Choose a common parent folder and review the extra files.',
	'Unsupported link': 'Replace this address with a local page or an HTTPS link.',
	'Image missing': 'Include a local copy and check the path and filename case.',
	'External or inline image': 'Use a local image for offline reading.',
	'Unreadable image': 'Check the image format or export a new copy.',
	'Markdown directive': 'Check the syntax or convert this directive to regular Markdown.',
	'Include directive': 'Insert the intended excerpt. The reader never expands includes.',
	'JSX or custom component': 'Check for lost labels, interactive controls and merged text.',
	'MDX import or export': 'Convert component code to static content.',
	'Template expression': 'Replace variables and template calls with their final values.',
	'Embedded content': 'Replace scripts and embedded media with static content or links.',
	'Format skipped': 'Convert this file to Markdown before adding it to the reader.',
	'MDX file skipped':
		'Review a static conversion with the CLI using --static-mdx. Components need manual review.'
};
for (const [kind, advice] of Object.entries(footnoteAdvice)) guidance[labels[kind]] = advice;

function findings() {
	const byKind = new Map();
	function add(kind, source, target = '') {
		if (!byKind.has(kind)) byKind.set(kind, { kind, count: 0, items: new Map() });
		const group = byKind.get(kind);
		group.count++;
		const key = source + '\n' + target;
		if (!group.items.has(key)) group.items.set(key, { source, target, count: 0 });
		group.items.get(key).count++;
	}
	function list() {
		return [...byKind.values()]
			.sort((a, b) => b.count - a.count)
			.map(({ kind, count, items }) => ({
				kind,
				count,
				advice: guidance[kind],
				items: [...items.values()]
			}));
	}
	return { add, list };
}

// Inspect the parsed article without interpreting any template or component.
// Examples inside literal HTML or Markdown code are not migration problems.
function inspect(root, html, flag) {
	let codeBlocks = 0;
	function visit(node) {
		const { name, children, attribs } = node;
		if (name === 'pre') {
			codeBlocks++;
			const lang = children[0]?.attribs?.class;
			if (/^language-\{[\w-]+\}/.test(lang))
				flag(/\{(?:literal)?include\}/.test(lang) ? 'Include directive' : 'Markdown directive');
			return;
		}
		if (node.type === 'text') {
			for (const text of node.data.split('\n')) {
				if (
					/^\s*(?:\{\{\s*[#%<]?\s*(?:include|rustdoc_include|playground)\b|\{%[- ]*include\b|;?-+8<-+|:{3,}\{(?:literal)?include\}|\{\*\s)/i.test(
						text
					)
				)
					flag('Include directive');
				else if (/^\s*(?::{3,}\s*[\w{]|(?:!!!|\?\?\?\+?)\s+\w|===\s+["'])/.test(text))
					flag('Markdown directive');
				else if (/\{(?:\{|%|[#@](?:if|each|html|await)\b)|\$\{|<%/.test(text))
					flag('Template expression');
				else if (
					/^\s*(?:import\s+(?:.*\bfrom\s*)?['"]|export\s+(?:default|const|let|function|\{))/.test(
						text
					)
				)
					flag('MDX import or export');
				else if (/<[A-Z][\w.:-]*\s+[^<>]*\{/.test(text)) flag('JSX or custom component');
			}
			return;
		}
		if (name === 'template') return flag('Template expression');
		if (/^(?:script|style|iframe|object|embed|svg|video|audio|canvas|form)$/.test(name))
			return flag('Embedded content');
		if (node.type !== 'tag' || /^(?:code|kbd|samp|textarea)$/.test(name)) return;
		if (
			name.includes('-') ||
			(node.startIndex != null &&
				/[A-Z]/.test(html[node.startIndex + 1]) &&
				!/^(?:a|br|div|span|img|p|h[1-6]|table|tr|th|td|ul|ol|li|hr|strong|em|b|i)$/.test(name))
		)
			flag('JSX or custom component');
		if (/(?:\{|%7B)(?:\{|%7B|%25)/i.test(attribs.href ?? attribs.src ?? ''))
			flag('Template expression');
		for (const child of children) visit(child);
	}
	for (const child of root.children) visit(child);
	return codeBlocks;
}

export function readerReview() {
	const problems = findings();
	const unsupported = findings();
	const images = [];
	const pages = [];
	const names = new Map();

	function article(page, root, html, footnoteIssues = []) {
		const path = reviewPath(page.path);
		const source = path || 'Page ' + (pages.length + 1);
		const codeBlocks = inspect(root, html, (kind) => unsupported.add(kind, source));
		for (const { kind } of footnoteIssues) unsupported.add(labels[kind], source);
		const entry = {
			source,
			bookmark: path ? '#' + page.id : '',
			headings: page.headings.size,
			codeBlocks,
			externalLinks: 0
		};
		names.set(page.path, entry);
		pages.push(entry);
		return entry;
	}

	function issue(page, kind, url) {
		const target = kind === 'Page left out' ? '' : localName(url);
		problems.add(kind, names.get(page.path).source, target);
	}

	function image(path, sources) {
		images.push({
			path: reviewPath(path) || 'Image ' + (images.length + 1),
			sources: [...sources].map((page) => names.get(page.path).source)
		});
	}

	function finish(previous, repairs, omitted, folder, excluded) {
		const bookmarks = [];
		for (const [path, id] of previous) {
			if (!/^page-[1-9]\d{0,2}$/.test(id)) continue;
			const item = names.get(path);
			const name = markdown.test(path) && included(path) && reviewPath(path);
			bookmarks.push({
				old: '#' + id,
				path: item?.source ?? (name || 'Name withheld'),
				current: item?.bookmark ?? null
			});
		}
		const skipped = omitted.filter(({ path }) => path.startsWith(folder));
		for (const { path, reason } of skipped) {
			if (reason === 'Unsupported format')
				unsupported.add(
					/\.mdx$/i.test(path) ? 'MDX file skipped' : 'Format skipped',
					reviewPath(path.slice(folder.length)) || 'Name withheld'
				);
		}
		return {
			pages,
			images,
			bookmarks,
			skipped: skipped.length,
			excluded,
			problems: problems.list(),
			unsupported: unsupported.list(),
			...repairs
		};
	}
	return { article, issue, image, finish };
}
