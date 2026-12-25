import { lstatSync } from 'node:fs';
import path from 'node:path';
import { isPublicPath } from './compile-docs.mjs';
import { isLandingFile } from './generate-content.mjs';
import { declaredRedirect, localArchive } from './historical-references.mjs';

const fold = (text) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
const stem = (file) => file.replace(/\.mdx?$/i, '');

export function legacyMember(hash, labels) {
	const parts = /^([a-z][a-z0-9]*)_([A-Z][A-Za-z0-9]*)-([a-zA-Z_$][\w$]*)$/.exec(hash);
	if (!parts) return;
	const [, module, type, member] = parts;
	if (module !== type.toLowerCase()) return;
	const names = [member, type + '.' + member, type + '.prototype.' + member];
	if (labels.every((label) => names.includes(label.replace(/\(\)$/, ''))))
		return { module, type, member };
}

// One alias affects every link to its key. Never choose the first of several
// overloads, or use one link's label to decide where a different link goes.
function candidates() {
	const matches = new Map();
	return {
		add(key, source, id, evidence, accepts) {
			if (!key) return;
			if (!matches.has(key)) matches.set(key, []);
			matches.get(key).push({ source, id, evidence, accepts });
		},
		find(key, labels, inScope) {
			const choices = new Map();
			for (const match of matches.get(key) ?? []) {
				if (inScope && !inScope(match.source)) continue;
				if (!match.accepts || labels.every(match.accepts))
					choices.set(match.source + '#' + match.id, match);
			}
			// null is a conflict. Only undefined permits a wider search.
			if (choices.size > 1) return null;
			return choices.values().next().value;
		}
	};
}

// Generate complete spellings from the declaration. Don't interpret a shared
// prefix as a match, or treat a type annotation as a parameter name.
function indexApi(title, add, moved) {
	const declaration =
		/^(?:async )?(class|interface|type|method|property|event|option|param):\s+([\w$.]+)(?:\s+=\s+.*)?$/i.exec(
			title
		);
	if (declaration) {
		const [, kind, name] = declaration;
		const parts = name.split('.');
		const member = parts.pop();
		const owner = parts.join('.');
		add(fold(name), 'API declaration');
		if (owner) add(fold(owner + kind + member), 'Qualified API declaration');
		return;
	}

	const generic = /^([\w$]+(?:\.[\w$]+)*)<[^<>]+>$/.exec(title);
	if (generic) {
		const name = generic[1];
		add(
			fold(name),
			'Generic type name',
			(label) => label === name || label === name.split('.').at(-1)
		);
		return;
	}
	const call = /^([\w$]+(?:\.[\w$]+)*)(?:<[^<>]+>)?\(([^()]*)\)(?:\s*:\s*.+)?$/.exec(title);
	if (!call) return;
	const [, name, args] = call;
	const member = name.split('.').at(-1);
	const labelName = (label) => label.split('(', 1)[0].toLowerCase();
	const matchesName = (label) =>
		[name.toLowerCase(), member.toLowerCase()].includes(labelName(label));
	const event = /\.on$/.test(name) && /^['"]([\w:-]+)['"](?:,|$)/.exec(args);
	if (event) {
		add(
			fold(event[1]),
			'Event name and listener label',
			(label) => /\.on\(\s*['"]([\w:-]+)['"]/.exec(label)?.[1] === event[1]
		);
		return;
	}
	add(fold(name), 'API method name', matchesName);
	if (member !== name) {
		add(
			fold(member),
			'Method name and call label',
			(label) => labelName(label) === name.toLowerCase() || label === member + '()'
		);
		if (name.includes('.prototype.'))
			add(
				fold(name.replace('.prototype.', '.')),
				'Prototype method',
				(label) =>
					label === member || labelName(label) === name.replace('.prototype.', '.').toLowerCase()
			);
	}
	const signature = fold(name + args);
	add(signature, 'API signature');
	add(signature + 'promise', 'API signature and return type', matchesName);
	if (args && member !== name)
		moved(fold(member + args), 'Moved method signature and label', matchesName);
	for (const arg of args.split(',')) {
		const param = /^\[?([a-z_$][\w$]*)\??(?:\s*:\s*.+|\[|\]*)$/i.exec(arg.trim())?.[1];
		if (!param) continue;
		const key = fold(member + param);
		add('parameter' + key, 'Method and named parameter', (label) => fold(label) === key);
	}
}

function indexHeading({ title }, parents, text, add, moved) {
	const key = fold(title);
	if (!key) return;
	add(key, 'Heading punctuation');
	const verb = /^([a-z]{5,})ing$/i.exec(title);
	if (verb) add(fold(verb[1]), 'Verb and gerund heading');
	const type = /^([A-Z]\w+)Function$/.exec(title);
	if (type)
		add(fold(type[1]), 'Function type and array label', (label) => label === type[1] + '[]');
	// A repeated letter at a camel-case boundary can disappear in a slug.
	if (/^[a-zA-Z]{8,128}$/.test(title)) {
		for (const { index } of title.matchAll(/[a-z](?=[A-Z])/g)) {
			if (key[index] === key[index + 1])
				add(key.slice(0, index) + key.slice(index + 1), 'Repeated letter in API name');
		}
	}
	const annotated = /^(.+?)\s+\[([-\w |]+)\]$/.exec(title);
	if (annotated) {
		add(fold(annotated[1]), 'Heading without bracketed annotation');
		for (const type of annotated[2].split('|'))
			add(fold(annotated[1] + type), 'Heading and declared type');
	}
	for (const { title: parent } of parents) {
		const prefix = fold(parent);
		if (!prefix) continue;
		add(prefix + key, 'Heading with its parent');
		const singular = parent.slice(0, -1);
		if (/^[a-z]+s$/i.test(parent) && title.endsWith(' ' + singular))
			add(
				fold(title.slice(0, -parent.length)),
				'Heading with its section name omitted',
				(label) => fold(label + singular) === key
			);
	}
	if (/^[\w$]+(?:\.[\w$]+)+$/.test(title)) {
		const parts = title.split('.');
		for (let i = Math.max(1, parts.length - 2); i < parts.length; i++)
			add(fold(parts.slice(i).join('.')), 'Qualified member label', (label) => label === title);
		// Nested options may be documented as a list in the parent section.
		// Require a definition in the prose, not a mention in a code sample.
		for (const [, member] of text.matchAll(/(?:^|\s)([a-z_$][\w$]*)\??:\s/gi))
			add(
				key + fold(member),
				'Named option in its parent section',
				(label) => label === title + '.' + member
			);
	}
	if (/^[\w$]+(?:\s+\/\s+[\w$]+)+$/.test(title)) {
		for (const member of title.split(/\s+\/\s+/))
			add(fold(member), 'Named member in a shared heading', (label) => label === member);
	}
	indexApi(title, add, moved);
}

// A variant can be documented under the base method, including in a nested
// usage section. Require both the full camel-case label and matching prose.
function indexVariants(text, hierarchy, source, index) {
	for (const [, name] of text.matchAll(/\bUse ([a-z]\w+) to\b/g)) {
		for (const { title, id } of hierarchy) {
			if (name.startsWith(title) && /^[A-Z]/.test(name.slice(title.length)))
				index.add(
					fold(name),
					source,
					id,
					'Method variant documented in the section',
					(label) => label === name
				);
		}
	}
}

function indexPages(pages, groups) {
	const local = new Map();
	const signatures = candidates();
	const anchors = candidates();
	const wanted = new Set(Array.from(groups.values(), ({ hash }) => hash));
	for (const [source, { headingGroups, sections, anchors: ids }] of pages) {
		const prose = new Map(sections.map(({ id, text }) => [id, text]));
		const index = candidates();
		local.set(source, index);
		for (const id of ids) if (wanted.has(id)) anchors.add(id, source, id, 'Moved anchor');
		for (const headings of headingGroups) {
			const parents = [];
			for (const heading of headings) {
				while (parents.at(-1)?.depth >= heading.depth) parents.pop();
				const register = (map) => (key, reason, accepts) =>
					map.add(key, source, heading.id, reason, accepts);
				const text = prose.get(heading.id) ?? '';
				indexHeading(heading, parents, text, register(index), register(signatures));
				parents.push(heading);
				indexVariants(text, parents, source, index);
			}
		}
	}
	return { local, signatures, anchors };
}

function localTarget(page, index, hash, labels) {
	const key = fold(hash);
	if (!key || [...page.anchors].some((id) => id.toLowerCase() === hash.toLowerCase())) return null;
	const match = index.find(key, labels);
	if (match !== undefined) return match;
	const legacy = legacyMember(hash, labels);
	if (legacy) return index.find(fold(legacy.type + legacy.member), labels);

	// Old class links can contain a package and a namespace before the
	// class. Require the exact class label and the namespace on this page.
	const name = labels[0];
	if (
		/^[A-Z][\w$]+$/.test(name) &&
		labels.every((label) => label === name) &&
		key.endsWith(fold(name))
	) {
		const prefix = key.slice(0, -fold(name).length);
		const roots = page.headingGroups[0].filter(({ depth }) => depth === 1);
		const namespace = roots.length === 1 && fold(roots[0].title);
		if (namespace && prefix.includes(namespace)) {
			const [before, after] = prefix.split(namespace);
			if (after && after !== before) return;
			const type = index.find('class' + fold(name), labels);
			if (type) return { ...type, evidence: 'Class label and page namespace' };
		}
	}
}

// Older one-page manuals often used #Client-open for what is now the
// "open" section of client.md. Require a whole filename component, a
// literal member name in the heading and a matching visible label.
function scopedMember(pages, hash, labels) {
	const parts = /^([a-z]\w+)[.-]([a-z]\w+)$/i.exec(hash);
	if (!parts) return;
	const [, owner, member] = parts;
	const names = [member.toLowerCase(), (owner + '.' + member).toLowerCase()];
	if (!labels.every((label) => names.includes(label.toLowerCase().replace(/\(\)$/, '')))) return;
	const matches = candidates();
	for (const [source, { headingGroups }] of pages) {
		const file = path.posix.basename(stem(source)).toLowerCase();
		if (!file.split(/[-.]/).includes(owner.toLowerCase())) continue;
		for (const { title, id } of headingGroups[0]) {
			const name = title.replace(/\s+\[[-\w ]+\]$/, '');
			if (name.toLowerCase() === member.toLowerCase())
				matches.add(hash, source, id, 'API namespace, member and label');
		}
	}
	return matches.find(hash, labels);
}

// A generated sibling or a chapter split into its own directory is more
// specific than an unrelated page that happens to use the same short ID.
function movedTarget(pages, index, target, hash, labels) {
	const base = stem(target);
	const legacy = legacyMember(hash, labels);
	if (legacy) {
		const page = index.local.get(base + '/' + legacy.module + '.md');
		if (page) return page.find(fold(legacy.type + legacy.member), labels);
	}
	const match = index.anchors.find(
		hash,
		labels,
		(source) => stem(source) === base + '-generated' || source.startsWith(base + '/')
	);
	if (match === null) return null;
	if (match) return { ...match, evidence: 'Exact anchor in a related page' };
	const signature = index.signatures.find(fold(hash), labels);
	if (signature !== undefined) return signature;
	const member = scopedMember(pages, hash, labels);
	if (member !== undefined) return member;
	const moved = index.anchors.find(hash, labels);
	if (!moved) return;
	const name = path.posix.basename(stem(moved.source));
	if (hash.startsWith(name + '-') || labels.every((label) => fold(label) === fold(name)))
		return moved;
	if (path.posix.dirname(target) !== path.posix.dirname(moved.source)) return;
	if (labels.every((label) => /[a-z][A-Z]/.test(label) && fold(label) === fold(hash))) return moved;
	if (/^\w+(?:-\w+)+$/.test(hash)) {
		const page = pages.get(moved.source);
		if (page.headingGroups[0].some(({ id, depth }) => id === hash && depth === 1)) return moved;
	}
}

// Never infer a different path for an existing file (including a skipped MDX
// file or a draft), or follow a symlink while checking a missing path.
export function absent(content, file) {
	if (!isPublicPath(file)) return false;
	let current = content;
	for (const part of file.split('/')) {
		current = path.join(current, part);
		const entry = lstatSync(current, { throwIfNoEntry: false });
		if (!entry) return true;
		if (!entry.isDirectory()) return false;
	}
	return false;
}

function missingTarget(pages, target, hash, labels) {
	const name = path.posix.basename(target);
	if (isLandingFile(name)) return;
	const matches = [...pages.keys()].filter((source) => path.posix.basename(source) === name);
	if (!hash && !matches.length) {
		// A standalone type page may now be a top-level section of the API.
		const type = labels[0];
		if (
			!/^[A-Z][\w$]+$/.test(type) ||
			stem(name) !== type.toLowerCase() ||
			!labels.every((label) => label === type)
		)
			return;
		const sections = candidates();
		for (const [source, page] of pages) {
			if (path.posix.dirname(source) !== path.posix.dirname(target)) continue;
			for (const { title, id, depth } of page.headingGroups[0]) {
				if (depth <= 2 && title === type)
					sections.add(type, source, id, 'Type name, filename and section title');
			}
		}
		return sections.find(type, labels);
	}
	if (matches.length !== 1) return;
	const [source] = matches;
	if (pages.get(source).anchors.has(hash))
		return { source, id: hash, evidence: 'Matching Markdown filename and exact anchor' };
}

export function repairHeadings(content, { pages, fragments, missing }) {
	const groups = new Map();
	for (const { target, asset, source, hash, label } of [...fragments, ...missing]) {
		if (!target && (!/\.mdx?$/i.test(asset) || !absent(content, asset))) continue;
		const file = target ?? asset;
		if (file.includes('#')) continue;
		const from = file + (hash ? '#' + hash : '');
		if (!groups.has(from)) groups.set(from, { file, hash, labels: [], sources: [] });
		const group = groups.get(from);
		group.labels.push(label);
		group.sources.push(source);
	}
	if (!groups.size) return [];
	const index = indexPages(pages, groups);
	const repairs = [];
	for (const [from, { file, hash, labels, sources }] of groups) {
		const page = pages.get(file);
		let match;
		if (!page) match = missingTarget(pages, file, hash, labels);
		else {
			match = declaredRedirect(page, hash);
			if (match === undefined) match = localTarget(page, index.local.get(file), hash, labels);
			if (match === undefined) match = localArchive(pages, sources, file, hash);
			if (match === undefined) match = movedTarget(pages, index, file, hash, labels);
		}
		if (
			!match ||
			match.source.includes('#') ||
			(match.source !== file && sources.includes(match.source))
		)
			continue;
		const to = (match.source === file ? '' : match.source) + '#' + match.id;
		repairs.push({
			from,
			to,
			occurrences: sources.length,
			evidence: match.evidence,
			source: sources[0]
		});
	}
	return repairs;
}
