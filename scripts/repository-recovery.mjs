import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isPublicPath, literalEntries, publicEntry, summaryNames } from './content-paths.mjs';
import {
	defaultDirectory,
	detectImport,
	discoverInputs,
	docsDirectories,
	relativeDir
} from './detect-import.mjs';
import { isDraftSource } from '../src/lib/visibility.js';

export const repositoryFlags = {
	repository: { type: 'string' },
	'repository-path': { type: 'string' }
};

export function shellPath(value) {
	if (/[\p{Cc}\p{Bidi_Control}]/u.test(value)) return;
	return /^[a-zA-Z0-9._/-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
}

export function repositoryPathFlag(name) {
	const quoted = shellPath(name);
	if (quoted) return '--repository-path' + (name.startsWith('-') ? '=' : ' ') + quoted;
}

export function reportMatch({ root, detected }) {
	if (!detected?.matchedSource) return;
	const source = relativeDir(root, detected.source);
	console.log(
		`Using repository files from ${source} (matched ${detected.matchedSource}).`.replace(
			/[\p{Cc}\p{Bidi_Control}]/gu,
			' '
		)
	);
}

function directory(root, name) {
	if (name === '.') return root;
	if (publicEntry(root, name)?.isDirectory()) return path.join(root, name);
}

export function repositoryOptions(value, subdir) {
	if (value === undefined) {
		if (subdir !== undefined) throw new Error('--repository-path requires --repository.');
		return;
	}
	if (!value.trim() || !lstatSync(path.resolve(value), { throwIfNoEntry: false })?.isDirectory())
		throw new Error('--repository must point to a local checkout directory without symlinks.');
	const root = realpathSync(value);
	if (subdir !== undefined && !directory(root, subdir))
		throw new Error(
			'--repository-path must name a directory inside the checkout without symlinks.'
		);
	return { root, subdir };
}

function bookDirectories(root) {
	return ['src', 'guide/src'].filter(
		(dir) =>
			(publicEntry(root, path.posix.join(path.posix.dirname(dir), 'book.toml'))?.isFile() ||
				summaryNames.some((name) => publicEntry(root, dir + '/' + name)?.isFile())) &&
			directory(root, dir)
	);
}

export function repositoryDocs({ root, subdir }) {
	if (subdir === undefined) return defaultDirectory(root, true);
	const docs = directory(root, subdir);
	if (docs) return docs;
	throw new Error('Cannot identify the documentation directory. Specify --repository-path.');
}

// Only compare published pages under known documentation directories. A common
// filename alone is insufficient and a copied folder may contain local edits.
function matchingSource(content, candidate, pages, automatic, compare) {
	const { entry } = literalEntries(candidate);
	let matchedSource, firstBytes;
	let matches = 0;
	for (const source of pages) {
		// Shared project instructions and licenses often appear verbatim in
		// both source and documentation trees.
		if (
			/^(?:agents|claude|license|code_of_conduct|contributing|security)\.(?:md|markdown)$/i.test(
				path.basename(source)
			)
		)
			continue;
		if (!isPublicPath(source)) continue;
		const file = entry(source);
		if (!file?.isFile() || !file.size || file.size > 1024 * 1024) continue;
		if (publicEntry(content, source)?.size !== file.size) continue;
		const bytes = readFileSync(path.join(content, source));
		if (!bytes.toString().trim() || !bytes.equals(readFileSync(path.join(candidate, source))))
			continue;
		matchedSource ??= source;
		matches++;
		if (compare) continue;
		if (!automatic) return { matchedSource };
		// An unrelated project may share a boilerplate index or several
		// copies of the same page. Require two different published documents
		// before using a checkout the user didn't explicitly select.
		if (!firstBytes) firstBytes = bytes;
		else if (!firstBytes.equals(bytes)) return { matchedSource };
	}
	if (compare && matches) return { matchedSource, matches };
}

// A copied guide may be a subtree of a larger documentation site. Only try
// these extra locations when comparing actual pages, never as defaults.
const guideDirectories = ['docs/guide', 'packages/guide'];

// Use the renderer's publication rules without loading config or plugins
// from either project. Drafts never count as evidence.
async function publishedSources(rootDir, contentDir, staticMdx) {
	const { createContentManifest } = await import('./generate-content.mjs');
	const { sourceOf } = await import('./compile-docs.mjs');
	const manifest = await createContentManifest({
		rootDir,
		contentDir,
		config: { staticMdx },
		includeDrafts: false
	});
	return manifest.pages.map(sourceOf);
}

function nestedCheckout(root, source) {
	for (let dir = source; dir !== root; dir = path.dirname(dir)) {
		if (lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false })) return true;
	}
	return false;
}

export async function matchRepository(content, checkout, workingDir, staticMdx = false) {
	const automatic = !checkout;
	const { root, subdir } = checkout ?? { root: workingDir };
	const local = relativeDir(root, content);
	if (automatic) {
		// The invocation directory is the only implicit checkout. Never
		// search siblings or replace a folder's own repository metadata.
		if (
			local === '.' ||
			docsDirectories.includes(local) ||
			guideDirectories.includes(local) ||
			(!local.startsWith('../') && (!isPublicPath(local) || local.includes('/'))) ||
			!lstatSync(path.join(root, '.git'), { throwIfNoEntry: false })?.isDirectory()
		)
			return;
		const { projectRoot, config } = detectImport(content);
		if (projectRoot ? projectRoot !== root : config.site.repositoryUrl) return;
	} else if ((local === '.' || isPublicPath(local)) && (subdir === undefined || local === subdir))
		return { root, source: content };
	const compare = !automatic && subdir === undefined;
	const candidates =
		subdir === undefined
			? new Set([
					...docsDirectories,
					...guideDirectories,
					...(automatic ? bookDirectories(root) : [path.basename(content), 'src', 'guide/src'])
				])
			: [subdir];
	// Reuse the bounded manual inventory only for the author's chosen checkout.
	// Never infer a new search root from Markdown, a report or a repair file.
	let incomplete = false;
	if (compare) {
		for (const item of discoverInputs(root)) {
			incomplete ||= item.truncated;
			candidates.add(item.path);
		}
	}
	let pages;
	const matches = [];
	for (const name of candidates) {
		const source = directory(root, name);
		if (!source || (automatic && (source === content || source.startsWith(content + path.sep))))
			continue;
		if (nestedCheckout(root, source) || isDraftSource(name + '/')) continue;
		// A draft-only copy has no matching evidence. Let the actual command
		// decide whether to include drafts and report empty-content errors.
		pages ??= await publishedSources(workingDir, content, staticMdx).catch((error) => {
			if (error.message.startsWith('No Markdown content pages')) return [];
			throw error;
		});
		if (!pages.length) break;
		const match = matchingSource(content, source, pages, automatic, compare);
		if (match) matches.push({ source, ...match });
	}
	if (automatic && matches.length !== 1) return;
	if (matches.length > 1 || (matches.length && incomplete)) {
		// Frameworks can share entire reference trees. Rank the evidence but
		// do not resolve competing matches by size, name or traversal order.
		matches.sort((a, b) => b.matches - a.matches || a.source.localeCompare(b.source, 'en'));
		const choices = matches.slice(0, 20).map(({ source, matches: count }) => {
			const flag = repositoryPathFlag(relativeDir(root, source));
			if (!flag) return '[path contains control characters]';
			return `${flag} (${count} of ${pages.length} published pages match)`;
		});
		const reason =
			matches.length > 1
				? 'Multiple checkout directories match.'
				: 'Checkout discovery was incomplete. Confirm the original directory.';
		throw new Error(
			reason +
				' Keep the selected Markdown folder and specify --repository-path. Preview the choice with import --dry-run.\n  ' +
				choices.join('\n  ') +
				(matches.length > choices.length ? '\n  …' : '')
		);
	}
	if (!matches.length)
		throw new Error(
			'No matching published Markdown page in the checkout. Check --repository-path and use the same release.'
		);
	const { source, matchedSource } = matches[0];
	return { root, source, matchedSource };
}

// Derive possible mounts from the checkout layout, never from a path in a
// directive. The import pass drops unused mounts before saving the config.
function companionRoots(source, { config, projectRoot, frameworks }) {
	if (!projectRoot || projectRoot === source) return;
	// VuePress manuals can share a snippets alias and a sibling assets
	// folder. Never evaluate handleImportPath or mount the checkout root.
	if (frameworks.includes('VuePress') && path.dirname(source) === projectRoot) {
		const snippets = directory(projectRoot, 'snippets');
		if (
			snippets &&
			snippets !== source &&
			!nestedCheckout(projectRoot, snippets) &&
			!lstatSync(path.join(source, '@snippets'), { throwIfNoEntry: false })
		)
			(config.includeRoots ??= {})['@snippets'] = relativeDir(source, snippets);
		const assets = directory(projectRoot, 'assets');
		if (assets && assets !== source && !nestedCheckout(projectRoot, assets))
			config.siblingAssets = relativeDir(source, assets);
	}
	for (const name of ['examples', 'listings', 'docs_src']) {
		const dir = directory(projectRoot, name);
		if (!dir) continue;
		let prefix = relativeDir(source, dir);
		if (!prefix.startsWith('../')) continue;
		if (name === 'docs_src') {
			// MkDocs snippets use the directory containing mkdocs.yml as
			// their base, including in nested language-specific projects.
			const parent = path.dirname(source);
			if (path.basename(source) !== 'docs' || !frameworks.includes('MkDocs')) continue;
			prefix = relativeDir(parent, dir);
			if (lstatSync(path.join(source, prefix), { throwIfNoEntry: false })) continue;
		}
		(config.includeRoots ??= {})[prefix] = relativeDir(source, dir);
	}
}

export function detectRepository(content, repository) {
	const source = repository?.source ?? content;
	const detected = detectImport(source, repository?.root);
	const { config, projectRoot, packages } = detected;
	if (repository && projectRoot !== repository.root)
		throw new Error(
			'The documentation belongs to a nested checkout. Use that checkout as --repository.'
		);
	companionRoots(source, detected);
	// Only an explicitly selected or matched checkout can supply ../media/.
	// Derive the location from the verified manual, never from a copied URL.
	if (repository && isPublicPath(relativeDir(projectRoot, source))) {
		const media = directory(path.dirname(source), 'media');
		if (media && media !== source && !nestedCheckout(projectRoot, media))
			config.siblingMedia = { dir: relativeDir(content, media) };
	}
	if (content !== source) {
		const copy = detectImport(content, content);
		for (const [name, version] of copy.packages)
			if (packages.has(name) && packages.get(name) !== version)
				throw new Error('Use a checkout from the same release of ' + name + ' as the Markdown.');
		const documents = config.repositoryIncludes;
		if (documents) documents.dir = relativeDir(content, path.resolve(source, documents.dir));
		if (config.siblingAssets)
			config.siblingAssets = relativeDir(content, path.resolve(source, config.siblingAssets));
		for (const [key, dir] of Object.entries(config.includeRoots ?? {})) {
			// A local snippet directory takes precedence over a companion.
			if (isPublicPath(key) && lstatSync(path.join(content, key), { throwIfNoEntry: false }))
				delete config.includeRoots[key];
			else config.includeRoots[key] = relativeDir(content, path.resolve(source, dir));
		}
		for (const [name, dir] of Object.entries(config.pythonPackages ?? {})) {
			if (
				lstatSync(path.join(content, name), { throwIfNoEntry: false }) ||
				lstatSync(path.join(content, name + '.py'), { throwIfNoEntry: false })
			)
				delete config.pythonPackages[name];
			else config.pythonPackages[name] = relativeDir(content, path.resolve(source, dir));
		}
	}
	return { ...detected, source, matchedSource: repository?.matchedSource };
}

export function recoveryReport(root, content, detected, compiled) {
	const { source, projectRoot, matchedSource, config } = detected;
	if (!projectRoot) return;
	const { assets, companionFiles, repositoryImages, pages } = compiled;
	const url = config.site.repositoryUrl;
	let links = 0;
	if (url) {
		for (const { resources } of pages.values()) {
			for (const { key, url: original, attribs } of resources) {
				if (key === 'href' && !/^https?:/i.test(original) && attribs.href?.startsWith(url + '/'))
					links++;
			}
		}
	}
	return {
		directory: relativeDir(root, projectRoot),
		path: relativeDir(projectRoot, source),
		matchedSource,
		images: new Set(
			[...assets.values(), ...repositoryImages.values()].filter(
				(file) => !file.startsWith(content + path.sep)
			)
		).size,
		examples: companionFiles.size,
		links
	};
}

// Count unresolved occurrences, excluding links that already have a project
// prefix proposal. No checkout is searched to make this estimate.
export function repositoryHint({ diagnostics, missing, images, prefixes, contentIssues }) {
	const reasons = new Set();
	let errors = 0;
	function add(reason, { severity }) {
		reasons.add(reason);
		if (severity === 'error') errors++;
	}
	for (const issue of diagnostics) {
		const { kind, target, message } = issue;
		if (kind === 'shared-markdown') add('shared Markdown', issue);
		if (kind === 'api-reference') add('Python API references', issue);
		if (kind === 'repository') add('source links', issue);
		if (
			kind === 'include' &&
			(target || message.includes('include outside the Markdown directory'))
		)
			add('code examples', issue);
	}
	if (contentIssues.some(({ kind }) => kind === 'unavailable-include'))
		reasons.add('code examples');
	for (const image of images) {
		if (image.absolute) add('site images', image);
		else if (
			/^\.\.\/(?:media|assets)\/.+\.(?:avif|gif|jpe?g|png|webp)$/i.test(image.file) &&
			image.canRepair
		)
			add('sibling images', image);
	}
	const proposed = new Map(prefixes.map(({ from, to }) => [from, to]));
	const folders = new Map();
	for (const link of missing) {
		const { canRepair, absolute, file, prefixMatches, severity } = link;
		if (!canRepair || prefixMatches?.some(({ from, to }) => proposed.get(from) === to)) continue;
		if (/^(?:examples?|demo)(?:\/|$)|^changelog\.(?:md|markdown)$/i.test(file))
			add('companion links', link);
		else if (
			file.startsWith('../') ||
			(absolute && file.includes('/') && /(?:\.(?:mdx?|markdown|html?)|\/[^/.]+)$/i.test(file))
		)
			add('links to sibling documentation', link);
		else continue;
		if (!absolute || severity !== 'error') continue;
		const folder = file.slice(0, file.lastIndexOf('/') + 1);
		if (/^[\w/-]+\/$/.test(folder)) folders.set(folder, (folders.get(folder) ?? 0) + 1);
	}
	if (!reasons.size) return;
	const [folder, occurrences] = [...folders].sort((a, b) => b[1] - a[1])[0] ?? [];
	return {
		hint:
			'If you copied this folder, a matching checkout may recover ' +
			[...reasons].join(', ') +
			'. Keep the selected folder and add --repository to the same import.',
		errors,
		...(occurrences > 1 && { folder: '/' + folder, occurrences })
	};
}
