import { isUtf8 } from 'node:buffer';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import GithubSlugger from 'github-slugger';
import { lexer } from 'marked';
import { headingTitle, parseMarkdown } from '../src/lib/markdown/metadata.js';
import { visibilityReason } from '../src/lib/visibility.js';
import {
	documentExtension as markdown,
	documentExtensions,
	isPublicPath,
	literalEntries
} from './content-paths.mjs';
import { relativeDir } from './detect-import.mjs';

// A GitHub source link uses GitHub's heading slugs. Site-specific aliases,
// JSX and generated headings are not evidence for a fragment on GitHub.
function sections(content) {
	const slugs = new GithubSlugger();
	const ids = new Set();
	for (const token of lexer(content)) {
		if (token.type === 'heading') ids.add(slugs.slug(headingTitle(token.tokens)));
	}
	return ids;
}

const landing = /^(?:readme|index)\.(?:mdx?|markdown)$/i;

// One lookup cache per import or preview refresh. Only inspect the literal
// directories in a reference. Never walk the checkout to find a basename.
export function siblingDocuments({ projectRoot, source, repositoryRoot }, watchFile) {
	if (!projectRoot || !source) return;
	const directory = relativeDir(projectRoot, source);
	if (!isPublicPath(directory)) return;
	const { entry, listing } = literalEntries(projectRoot);
	const documents = new Map();
	const conflicts = new Set();

	// A framework guide can mount examples from examples/<framework>/<name>.
	// Both the article and the resolved link must belong to the same guide,
	// whether the user selected that guide or the whole documentation tree.
	function frameworkExample(article, file, base = directory) {
		if (repositoryRoot !== projectRoot || !isPublicPath(file)) return;
		const local = path.posix.join(base, file);
		const match = /^((?:[^/]+\/)*frameworks?\/([\w-]+))\/examples\/([\w-]+)$/.exec(local);
		if (!match) return;
		const [, guide, framework, name] = match;
		if (!path.posix.join(base, article).startsWith(guide + '/')) return;
		const target = 'examples/' + framework + '/' + name;
		try {
			// A detached copy may omit a local page, draft or directory. Never
			// substitute a framework example for it or for a shared example.
			if (!entry(guide)?.isDirectory()) return;
			for (const other of [
				local,
				...documentExtensions.map((ext) => local + ext),
				'examples/' + name
			]) {
				if (entry(other) !== undefined) return;
				watchFile?.(path.join(projectRoot, other));
			}
			const folder = entry(target);
			if (folder === undefined || folder?.isDirectory())
				watchFile?.(path.join(projectRoot, target));
			if (folder?.isDirectory() && listing(path.join(projectRoot, target)).size) return target;
		} catch {
			// An unreadable checkout is not evidence for a repair.
		}
	}

	function candidates(name, folder) {
		if (markdown.test(name)) return folder ? [] : [name];
		const html = /\.html$/i.test(name);
		if (!html && path.posix.extname(name)) return [];
		if (html) {
			const existing = entry(name);
			if (existing === null) return null;
			if (existing) return [];
		}
		const stem = name.replace(/\.html$/i, '');
		const files = folder || !stem.includes('/') ? [] : documentExtensions.map((ext) => stem + ext);
		const index = !folder && stem.endsWith('/index');
		const parent = index ? path.posix.dirname(stem) : stem;
		const dir = entry(parent);
		if (dir === null || (dir && !dir.isDirectory())) return null;
		if (dir) {
			for (const file of listing(path.join(projectRoot, parent))) {
				if (landing.test(file)) files.push(parent + '/' + file);
			}
		}
		return new Set(files);
	}

	function inspect(name, folder, hash) {
		const files = candidates(name, folder);
		if (!files) return null;
		let target;
		for (const candidate of files) {
			const stat = entry(candidate);
			const file = path.join(projectRoot, candidate);
			if (stat === undefined || stat?.isFile()) watchFile?.(file);
			if (stat === undefined) continue;
			if (!stat?.isFile() || target || stat.size > 1024 * 1024) return null;
			target = candidate;
		}
		if (!target) return;
		if (repositoryRoot !== projectRoot) return null;
		// Cache validation and slugs, never all the bodies of a large
		// reference manual. Only lex a page that needs a section check.
		let doc = documents.get(target);
		if (!doc || (hash && !doc.ids)) {
			const bytes = readFileSync(path.join(projectRoot, target));
			if (!isUtf8(bytes) || bytes.includes(0)) return null;
			const raw = bytes.toString();
			const { data, content } = parseMarkdown(raw);
			if (visibilityReason(data, target)) return null;
			// A hero synthesized from frontmatter has no heading in the file.
			doc = { ids: hash ? sections(raw.endsWith(content) ? content : '') : undefined };
			documents.set(target, doc);
		}
		if (hash && !doc.ids.has(hash)) return null;
		return target;
	}

	function lookup({ file, absolute, raw }, hash) {
		const name = absolute ? file : path.posix.join(directory, file);
		if (!isPublicPath(name) || name === directory || name.startsWith(directory + '/')) return;
		if (/[?#%\p{Cc}\p{Bidi_Control}]/u.test(name)) return;
		// Root project files are handled separately from other documentation trees.
		if (!name.includes('/') && path.posix.extname(name)) return;
		let result;
		try {
			result = inspect(name, raw.endsWith('/'), hash);
		} catch {
			// A malformed page or unreadable checkout must not break the import.
			result = null;
		}
		if (absolute && result !== undefined) {
			for (let i = file.indexOf('/'); i !== -1; i = file.indexOf('/', i + 1))
				conflicts.add('/' + file.slice(0, i + 1));
			if (!path.posix.extname(file)) conflicts.add('/' + file + '/');
		}
		return result;
	}
	// A shared article may refer to a page or demo that was only written for
	// its original framework. Keep that search inside the referenced guide.
	function inherited(ref, { file, pathname, raw }, hash, heading) {
		if (repositoryRoot !== projectRoot) return;
		const guide = /^(.*?\/frameworks?\/[\w-]+\/)/.exec(ref)?.[1];
		const name = path.posix.join(path.posix.dirname(ref), pathname);
		if (!guide || !name.startsWith(guide) || !isPublicPath(name)) return;
		try {
			// A copy can omit a page that still exists in the checkout.
			if (!heading) {
				const local = path.posix.join(directory, file);
				if (!isPublicPath(local) || inspect(local, raw.endsWith('/'), '') !== undefined) return;
			}
			const target = inspect(name, raw.endsWith('/'), hash);
			if (target) return target;
			if (target === undefined && !heading) {
				const example = frameworkExample(ref, name, '.');
				if (example) return example + '/';
			}
		} catch {
			// A missing or unreadable source leaves the link for review.
		}
	}
	return { directory, lookup, conflicts, frameworkExample, inherited };
}
