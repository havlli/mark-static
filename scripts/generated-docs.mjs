import fs from 'node:fs/promises';
import path from 'node:path';
import { URL } from 'node:url';
import { Marked } from 'marked';
import { hasApiContent } from '../src/lib/markdown/render-content.js';
import { visibilityReason } from '../src/lib/visibility.js';
import { documentExtension } from './content-paths.mjs';
import {
	collectionName,
	generatedMarkers,
	headingTitle,
	parseMarkdown,
	plainText
} from '../src/lib/markdown/metadata.js';
import { publicEntry } from './compile-docs.mjs';
import { isLandingFile } from './generate-content.mjs';

const directory = path.posix.dirname;
const stem = (file) => path.posix.basename(file).replace(documentExtension, '');
const link = (source, target) =>
	path.posix.relative(directory(source), target).split('/').map(encodeURIComponent).join('/');

// A generated copy may predate edits to the template. Extract only the
// interior of a marker bounded by the same two unique lines in both copies.
function extract(body, published, marker, symbol) {
	const pos = body.indexOf(marker);
	if (pos < 0 || pos !== body.lastIndexOf(marker)) return;
	const before = body.slice(0, pos);
	const after = body.slice(pos + marker.length);
	let value;
	if (symbol && !before.trim() && !after.trim()) {
		// A page consisting solely of a directive has no surrounding lines.
		// Require the same qualified name in a generated heading.
		if (
			!new Marked().lexer(published).some(
				(token) =>
					token.type === 'heading' &&
					headingTitle(token.tokens)
						.split(/[^\w.]+/)
						.includes(symbol)
			)
		)
			return;
		value = published.trim();
	} else if (!after.trim() && before.trim() && published.startsWith(before)) {
		// At EOF there is no second boundary. Require the entire prefix.
		value = published.slice(before.length).trimEnd();
	} else {
		const start = before.split('\n').findLast((line) => line.trim());
		const end = after.split('\n').find((line) => line.trim());
		if (!start || !end || start === end) return;
		const lines = published.split('\n');
		const original = body.split('\n');
		for (const line of [start, end]) {
			if (
				original.indexOf(line) !== original.lastIndexOf(line) ||
				lines.indexOf(line) < 0 ||
				lines.indexOf(line) !== lines.lastIndexOf(line)
			)
				return;
		}
		value = lines
			.slice(lines.indexOf(start) + 1, lines.indexOf(end))
			.join('\n')
			.replace(/^\n+|\n+$/g, '');
	}
	if (!value.trim() || generatedMarkers(value).length) return;
	if (marker === '@VERSION@' && !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(value)) return;
	return value;
}

async function mirrorBlocks(root, source, body, markers, notes, symbols) {
	const blocks = {};
	if (!publicEntry(root, source)?.isFile()) {
		notes.add(source + ': no matching generated Markdown file.');
		return blocks;
	}
	const copy = parseMarkdown(await fs.readFile(path.join(root, source), 'utf8'), source);
	const reason = visibilityReason(copy.data, source);
	if (reason) {
		notes.add(source + ': skipped a generated page (' + reason + ').');
		return blocks;
	}
	const published = copy.content.replaceAll('\r\n', '\n');
	for (const marker of [...markers, ...symbols.keys()]) {
		const value = extract(body, published, marker, symbols.get(marker));
		if (value && symbols.has(marker) && !hasApiContent(value))
			notes.add(source + ': expected rendered API content for ' + symbols.get(marker) + '.');
		else if (value) blocks[marker] = value;
		else
			notes.add(
				source +
					': could not uniquely match ' +
					(symbols.get(marker) ?? marker) +
					' in the generated Markdown.'
			);
	}
	return blocks;
}

// Replace a component-only index with actual published siblings. Shared
// "Category: Topic" titles supply section names even without a sidebar.
function pageIndex(source, pages, collection, labels) {
	const groups = new Map();
	for (const [file, page] of pages) {
		if (file === source || (collection ?? directory(source)) !== directory(file) || !page.title)
			continue;
		const title = page.title.replace(/<br\s*\/?>/gi, ' ').replace(/\s+/g, ' ');
		let group = /^([^:]+):\s+\S/.exec(title)?.[1] ?? '';
		if (collection) {
			const type = page.collectionType ?? 'other';
			if (typeof type !== 'string' || !/^[a-z]+$/.test(type)) return;
			// A breadcrumb like "Rules > Possible Problems" can restore the
			// full heading for the "problem" category. Require the exact noun.
			const names = labels.filter((label) =>
				[type, type + 's'].includes(label.split(' ').at(-1).toLowerCase())
			);
			group = names.length === 1 ? names[0] : type[0].toUpperCase() + type.slice(1);
		}
		if (!groups.has(group)) groups.set(group, []);
		groups.get(group).push('- [' + plainText(title) + '](<' + link(source, file) + '>)');
	}
	if (!groups.size || (collection && groups.size === 1 && groups.has('Other'))) return;
	const list = groups.get('') ?? [];
	groups.delete('');
	for (const [group, items] of groups) list.push('', '## ' + plainText(group), '', ...items);
	return list.join('\n').trim();
}

// A REPL needs its original runtime. Keep a static catalogue only when the
// examples supply plain text descriptions under the public examples folder.
async function exampleIndex(content, source) {
	if (!/^examples?$/i.test(path.posix.basename(directory(source)))) return;
	const base = path.posix.join(directory(source), 'src');
	if (!publicEntry(content, base)?.isDirectory()) return;
	const names = await fs.readdir(path.join(content, base));
	const list = [];
	for (const name of names.sort()) {
		if (!/^[a-z][a-z0-9-]*$/.test(name)) continue;
		const file = base + '/' + name + '/description.txt';
		const entry = publicEntry(content, file);
		if (!entry?.isFile() || entry.size > 4096) continue;
		const text = plainText(await fs.readFile(path.join(content, file), 'utf8'));
		if (text) list.push('## ' + name.replaceAll('-', ' '), text);
	}
	if (list.length) return list.join('\n\n');
}

// A generated CLI reference may describe a flag and point back to a
// nonexistent config section. Reproduce the definition at its destination
// with a checked link back to the original instead of creating a self-link.
function cliOption(pages, { source, target, hash, label }) {
	if (
		!/(?:^|[/-])generated(?:[-.])/i.test(source) ||
		!/^\w+\.\w+$/.test(label) ||
		hash !== label.toLowerCase().replace('.', '-')
	)
		return;
	const [owner, member] = label.split('.');
	const page = pages.get(target);
	if (
		stem(target).toLowerCase() !== owner.toLowerCase() ||
		!page.headingGroups[0].some(({ depth, title }) => depth === 1 && title === owner) ||
		page.headingGroups
			.flat()
			.some(({ title }) =>
				[member.toLowerCase(), label.toLowerCase()].includes(title.toLowerCase())
			)
	)
		return;
	const entries = pages.get(source).sections.filter(({ title }) => title === label);
	if (entries.length !== 1) return;
	const { id, text } = entries[0];
	const match = /^CLI: (--[\w.]+(?: [^\n]*?)?) Config: ([\w.]+) (.+)$/.exec(text);
	if (!match || match[1].split(' ')[0] !== '--' + label || match[2] !== label || !id) return;
	return (
		'## ' +
		label +
		'\n\n' +
		plainText(match[3]) +
		'\n\n[CLI reference](<' +
		link(target, source) +
		'#' +
		encodeURIComponent(id) +
		'>) ' +
		plainText(match[1])
	);
}

function readingList({ furtherReading }) {
	if (
		!Array.isArray(furtherReading) ||
		!furtherReading.length ||
		!furtherReading.every(
			(url) =>
				typeof url === 'string' && /^https:\/\/[\w.-]+\/[\w./~#-]+$/i.test(url) && URL.canParse(url)
		)
	)
		return;
	return (
		'## Further reading\n\n' +
		[...new Set(furtherReading)].map((url) => '- <' + url + '>').join('\n')
	);
}

export async function planGeneratedDocs(
	content,
	mirror,
	{ pages, fragments, missing },
	notes,
	redirects
) {
	const docs = new Map();
	const repairs = [];
	const requested = new Set(fragments.map(({ target }) => target));
	for (const [source, page] of pages) {
		const collection = page.permalink && collectionName(page.body);
		if (collection && redirects.get('/' + collection) === source) {
			const labels = new Set();
			for (const { file, hash, label } of missing) {
				if (file !== collection || !hash) continue;
				const name = label.split(' > ');
				if (
					name.length === 2 &&
					name[0].toLowerCase() === collection &&
					name[1].toLowerCase().replaceAll(' ', '-') === hash
				)
					labels.add(name[1]);
			}
			const markdown = pageIndex(source, pages, collection, [...labels]);
			if (markdown) {
				docs.set(source, { collection: { name: collection, markdown } });
				repairs.push({
					source,
					marker: collection + '.types',
					evidence: 'Static collection from the permalink and published page types'
				});
				notes.add(
					source +
						': replaced the collection template with a static list of published pages. Review the categories.'
				);
				continue;
			}
		}
		const symbols = new Map();
		if (mirror) {
			for (const { raw, target, nested } of page.apiReferences ?? []) {
				if (!nested) symbols.set(raw, target);
			}
		}
		if (!page.generatedSections && !requested.has(source) && !symbols.size) continue;
		const body = page.body.replaceAll('\r\n', '\n');
		const markers = generatedMarkers(body);
		const blocks =
			mirror && (page.generatedSections || symbols.size)
				? await mirrorBlocks(mirror, source, body, markers, notes, symbols)
				: {};
		const apiReferences = {};
		for (const [raw, target] of symbols) {
			if (!blocks[raw]) continue;
			apiReferences[raw] = blocks[raw];
			delete blocks[raw];
			repairs.push({ source, marker: target, evidence: 'Matching generated API reference' });
		}
		if (Object.keys(apiReferences).length) docs.set(source, { apiReferences });
		for (const marker of Object.keys(blocks))
			repairs.push({
				source,
				marker,
				evidence: 'Matching generated Markdown and template boundaries'
			});
		if (requested.has(source) && isLandingFile(source) && !page.sections.length) {
			for (const marker of markers) {
				if (body.indexOf(marker) !== body.lastIndexOf(marker) || blocks[marker]) continue;
				const examples = /<Examples?Repl\s*\/>/.test(marker);
				const index = examples
					? await exampleIndex(content, source)
					: /<[A-Z]\w*Index\s*\/>/.test(marker) && pageIndex(source, pages);
				if (!index) continue;
				blocks[marker] = index;
				repairs.push({
					source,
					marker,
					evidence: examples
						? 'Static example descriptions from src/*/description.txt'
						: 'Published Markdown pages in this directory'
				});
			}
		}
		if (Object.keys(blocks).length) docs.set(source, { ...docs.get(source), blocks });
	}
	const groups = Map.groupBy(fragments, ({ target, hash }) => target + '#' + hash);
	for (const links of groups.values()) {
		const first = links[0];
		const { target, source, hash, label } = first;
		let text, evidence;
		if (hash === 'further-reading') {
			text = readingList(pages.get(target));
			evidence = 'HTTPS references in further_reading frontmatter';
		} else {
			if (links.some((item) => item.source !== source || item.label !== label)) continue;
			text = cliOption(pages, first);
			evidence = 'Matching CLI flag, option and description in ' + source;
		}
		if (!text || (docs.has(target) && !docs.get(target).append)) continue;
		const doc = docs.get(target) ?? {};
		doc.append = doc.append ? doc.append + '\n\n' + text : text;
		docs.set(target, doc);
		repairs.push({
			source: target,
			marker: '#' + hash,
			evidence
		});
	}
	return { generatedDocs: Object.fromEntries(docs), generatedRepairs: repairs };
}
