import { isUtf8 } from 'node:buffer';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { absent, isPublicPath } from './content-paths.mjs';
import { relativeDir } from './detect-import.mjs';
import { selectSnippet } from './pymdown-snippets.mjs';

// Enumerate only conventional example locations in the documentation's
// ancestry. In particular, never mount the checkout's application src/.
const languages = new Set([
	'python',
	'rust',
	'javascript',
	'typescript',
	'java',
	'kotlin',
	'go',
	'cpp',
	'csharp',
	'ruby',
	'php',
	'scala',
	'swift',
	'shell',
	'bash',
	'sql',
	'r',
	'js',
	'ts'
]);
const shared = ['snippets', 'examples', 'listings', 'docs_src'];
const docsPath = /(?:^|\/)(?:docs?|documentation|content)(?:\/|$)/;

function candidates(root, source, prefix, localOnly) {
	const dirs = new Set();
	for (let dir = source, level = 0; level <= 6; level++, dir = path.dirname(dir)) {
		const name = relativeDir(root, dir);
		if (dir !== root && !isPublicPath(name)) break;
		const containers = [...shared];
		if (localOnly || (dir !== root && docsPath.test(name))) containers.push('src');
		if (shared.includes(prefix)) dirs.add(path.join(dir, prefix));
		if (languages.has(prefix))
			for (const container of containers) dirs.add(path.join(dir, container, prefix));
		if (dir === root) break;
	}
	return dirs;
}

// Match exact spelling even on case-insensitive disks. Never follow a link,
// cross a second checkout or inspect unrelated subtrees.
function entry(root, file, listings) {
	let dir = root;
	let stat;
	for (const part of file.split('/')) {
		if (
			stat &&
			(!stat.isDirectory() || lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false }))
		)
			return;
		if (!listings.has(dir)) listings.set(dir, new Set(readdirSync(dir)));
		if (!listings.get(dir).has(part)) return;
		dir = path.join(dir, part);
		stat = lstatSync(dir, { throwIfNoEntry: false });
		if (!stat || stat.isSymbolicLink()) return;
	}
	return stat;
}

function matches(root, dir, requests, listings, watch) {
	if (!entry(root, relativeDir(root, dir), listings)?.isDirectory()) return false;
	const remaining = new Map();
	let valid = true;
	for (const [file, { selectors, pages }] of requests) {
		const absolute = path.join(dir, file);
		const name = relativeDir(root, absolute);
		const stat = entry(root, name, listings);
		if (watch && (stat?.isFile() || absent(root, name))) watch(absolute);
		if (!stat?.isFile() || stat.size > 1024 * 1024) valid = false;
		else if (valid) {
			// Match the normal per-article limit even during discovery.
			for (const [source, count] of pages) {
				const left = (remaining.get(source) ?? 4 * 1024 * 1024) - stat.size * count;
				if (left < 0) return false;
				remaining.set(source, left);
			}
			const bytes = readFileSync(absolute);
			if (bytes.includes(0) || !isUtf8(bytes)) return false;
			const text = bytes.toString();
			for (const selector of selectors)
				if (!selectSnippet(text, selector, true)?.trim()) return false;
		}
		if (!valid && !watch) break;
	}
	return valid;
}

// One prefix means one mount across the whole site. Check every live
// request before introducing a persistent includeRoots setting.
export function snippetRoots(content, project, prepared, configured, watch) {
	const roots = {};
	const conflicts = new Map();
	const { projectRoot, source = content } = project;
	const root = projectRoot ?? content;
	const explicit = new Set(Object.keys(configured).map((key) => key.split('/', 1)[0]));
	const groups = new Map();
	const blocked = new Set();
	for (const [article, { includes }] of prepared) {
		for (const { name, selector, eligible } of includes?.snippetRequests ?? []) {
			const prefix = name.split('/', 1)[0];
			if (explicit.has(prefix) || (!languages.has(prefix) && !shared.includes(prefix))) continue;
			if (!eligible) {
				blocked.add(prefix);
				continue;
			}
			const file = name.slice(prefix.length + 1);
			if (!groups.has(prefix)) groups.set(prefix, new Map());
			const files = groups.get(prefix);
			if (!files.has(file)) files.set(file, { selectors: new Set(), pages: new Map() });
			const { selectors, pages } = files.get(file);
			selectors.add(selector);
			pages.set(article, (pages.get(article) ?? 0) + 1);
		}
	}
	const listings = new Map();
	function verified(boundary, dirs, files) {
		const found = [];
		for (const dir of dirs) {
			const relative = relativeDir(boundary, dir);
			if (!isPublicPath(relative) || dir === source || dir === content) continue;
			try {
				const setting = relativeDir(content, dir);
				if (
					isPublicPath(setting.replace(/^(?:\.\.\/)+/, '')) &&
					matches(boundary, dir, files, listings, watch)
				)
					found.push(setting);
			} catch {
				// Unreadable companion directories cannot establish a match.
			}
		}
		return found;
	}
	for (const [prefix, files] of groups) {
		if (blocked.has(prefix) || !absent(content, prefix)) continue;
		// Respect edits to examples in a copied manual. Only consult the
		// matching checkout if the copy provides no complete directory.
		let found =
			source === content
				? []
				: verified(content, candidates(content, content, prefix, true), files);
		if (!found.length) {
			if (absent(source, prefix)) {
				found = verified(root, candidates(root, source, prefix, !projectRoot), files);
			} else if (shared.includes(prefix) || docsPath.test(relativeDir(root, source))) {
				// The original manual has an exact path. Never substitute an
				// unrelated directory if this path is unsafe or incomplete.
				found = verified(root, [path.join(source, prefix)], files);
			}
		}
		if (found.length === 1) roots[prefix] = found[0];
		if (found.length > 1) conflicts.set(prefix, found);
	}
	// A cached page may still be using a mount that disappeared or
	// became ambiguous. Reparse only the articles whose choice changed.
	const changed = new Set();
	for (const [source, { includes }] of prepared) {
		for (const { name, mount } of includes?.snippetRequests ?? []) {
			const prefix = name.split('/', 1)[0];
			if (explicit.has(prefix)) continue;
			const dir = Object.hasOwn(roots, prefix) ? path.resolve(content, roots[prefix]) : undefined;
			if (mount !== dir) changed.add(source);
		}
	}
	return { roots, conflicts, changed };
}
