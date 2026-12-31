import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isPublicPath, publicEntry, summaryNames } from './content-paths.mjs';
import { defaultDirectory, detectImport, docsDirectories, relativeDir } from './detect-import.mjs';

export const repositoryFlags = {
	repository: { type: 'string' },
	'repository-path': { type: 'string' }
};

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
function matchingSource(content, candidate, pages, automatic) {
	let first;
	for (const source of pages) {
		// Shared project instructions and licenses often appear verbatim in
		// both source and documentation trees.
		if (
			/^(?:agents|claude|license|code_of_conduct|contributing|security)\.(?:md|markdown)$/i.test(
				path.basename(source)
			)
		)
			continue;
		const file = publicEntry(candidate, source);
		if (!file?.isFile() || !file.size || file.size > 1024 * 1024) continue;
		if (publicEntry(content, source)?.size !== file.size) continue;
		const bytes = readFileSync(path.join(content, source));
		if (!bytes.toString().trim() || !bytes.equals(readFileSync(path.join(candidate, source))))
			continue;
		if (!automatic) return source;
		// An unrelated project may share a boilerplate index or several
		// copies of the same page. Require two different published documents
		// before using a checkout the user didn't explicitly select.
		if (!first) first = { source, bytes };
		else if (!first.bytes.equals(bytes)) return first.source;
	}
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
	const candidates =
		subdir === undefined
			? new Set([
					...docsDirectories,
					...guideDirectories,
					...(automatic ? bookDirectories(root) : [path.basename(content), 'src', 'guide/src'])
				])
			: [subdir];
	let pages;
	const matches = [];
	for (const name of candidates) {
		const source = directory(root, name);
		if (!source || (automatic && (source === content || source.startsWith(content + path.sep))))
			continue;
		if (automatic && nestedCheckout(root, source)) continue;
		// A draft-only copy has no matching evidence. Let the actual command
		// decide whether to include drafts and report empty-content errors.
		pages ??= await publishedSources(workingDir, content, staticMdx).catch((error) => {
			if (error.message.startsWith('No Markdown content pages')) return [];
			throw error;
		});
		if (!pages.length) break;
		const matchedSource = matchingSource(content, source, pages, automatic);
		if (matchedSource) matches.push({ root, source, matchedSource });
	}
	if (automatic && matches.length !== 1) return;
	if (matches.length > 1)
		throw new Error(
			'Multiple checkout directories match. Choose --repository-path from ' +
				matches.map(({ source }) => relativeDir(root, source)).join(', ') +
				'.'
		);
	if (!matches.length)
		throw new Error(
			'No matching published Markdown page in the checkout. Check --repository-path and use the same release.'
		);
	return matches[0];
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

export function repositoryHint({ diagnostics, missing, images }) {
	const reasons = new Set();
	if (diagnostics.some(({ kind }) => kind === 'shared-markdown')) reasons.add('shared Markdown');
	if (diagnostics.some(({ kind }) => kind === 'api-reference'))
		reasons.add('Python API references');
	if (diagnostics.some(({ kind }) => kind === 'repository')) reasons.add('source links');
	if (
		diagnostics.some(
			({ kind, target, message }) =>
				kind === 'include' && (target || message.includes('include outside the Markdown directory'))
		)
	)
		reasons.add('code examples');
	if (images.some(({ absolute }) => absolute)) reasons.add('site images');
	if (
		missing.some(({ file }) =>
			/^(?:examples?|demo)(?:\/|$)|^changelog\.(?:md|markdown)$/i.test(file)
		)
	)
		reasons.add('companion links');
	if (missing.some(({ absolute, file }) => absolute && /\/[^/]+\.(?:mdx?|markdown)$/i.test(file)))
		reasons.add('links to sibling documentation');
	if (reasons.size)
		return (
			'If you copied this folder, you may be able to recover ' +
			[...reasons].join(', ') +
			'. Run import on the original documentation directory or add --repository <local-checkout> to this import.'
		);
}
