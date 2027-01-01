import { lstatSync, opendirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { docsDirectories, language, nestedManual } from '../src/lib/manual-folders.js';
import { instructionFile } from '../src/lib/visibility.js';
import {
	documentExtension,
	isPublicPath,
	markdownExtension,
	projectDocument,
	summaryNames
} from './content-paths.mjs';

export { docsDirectories };

export const migrationPresets = {
	docusaurus: {
		name: 'Docusaurus',
		source: 'docs/ or website/docs/',
		advice:
			'Review document IDs and chapter order in sidebars.json. JavaScript sidebars and JSX components do not run.'
	},
	mkdocs: {
		name: 'MkDocs',
		source: 'docs/ or the docs_dir in mkdocs.yml',
		advice:
			'Check nav and old URLs from mkdocs.yml or mkdocs.yaml. Review snippets and generated API pages because Python plugins do not run.'
	},
	starlight: {
		name: 'Starlight',
		source: 'src/content/docs/',
		advice:
			'Check locale folders, images from src/assets and sidebar order. Astro components and astro.config settings do not run.'
	},
	gitbook: {
		name: 'GitBook',
		source: 'the exported folder containing SUMMARY.md',
		advice:
			'Check relative chapter links in SUMMARY.md. Unlisted pages can still publish. Move images from hidden .gitbook/assets into a public folder and update their links.'
	}
};

export const relativeDir = (root, dir) => path.relative(root, dir).split(path.sep).join('/') || '.';

// Only inspect known metadata and directories. Never load another tool's config,
// run git, follow a .git file into another checkout or traverse a symlink.
function stat(file) {
	try {
		return lstatSync(file, { throwIfNoEntry: false });
	} catch {
		return undefined;
	}
}

function directory(root, name, stayInCheckout = false) {
	let current = root;
	for (const segment of name.split('/')) {
		current = path.join(current, segment);
		if (!stat(current)?.isDirectory() || (stayInCheckout && stat(path.join(current, '.git'))))
			return false;
	}
	return true;
}

function read(file) {
	const entry = stat(file);
	if (entry?.isFile() && entry.size <= 1024 * 1024) {
		try {
			return readFileSync(file, 'utf8');
		} catch {
			// Optional metadata may be unreadable.
		}
	}
	return '';
}

function metadata(root, file) {
	try {
		return JSON.parse(read(path.join(root, file))) ?? {};
	} catch {
		return {};
	}
}

const packageInfo = (root) => metadata(root, 'package.json');

export function angularAssets(root) {
	const { projects } = metadata(root, 'angular.json');
	return Object.values(projects ?? {}).some((project) => {
		const assets = project?.architect?.build?.options?.assets;
		return project?.sourceRoot === 'src' && Array.isArray(assets) && assets.includes('src/assets');
	});
}

export function commonJSConfig(root) {
	while (root !== path.dirname(root)) {
		if (stat(path.join(root, 'package.json'))) return packageInfo(root).type !== 'module';
		root = path.dirname(root);
	}
	return false;
}

// Discovery only inventories names. Even one huge folder must not force a
// full listing, and all candidates share the same traversal budget.
function budget() {
	return { entries: 16000, directories: 1024 };
}

function scan(dir, remaining, visit) {
	if (--remaining.directories < 0 || remaining.entries <= 0) return false;
	let handle;
	try {
		handle = opendirSync(dir);
		let entry;
		while ((entry = handle.readSync())) {
			if (--remaining.entries < 0) return false;
			if (isPublicPath(entry.name)) visit(entry);
		}
		return true;
	} catch (error) {
		if (!error.code) throw error;
		return false;
	} finally {
		handle?.closeSync();
	}
}

const savedBuild = (dir) => stat(path.join(dir, '.mark-static-build'))?.isFile();

export function countInput(root, remaining = budget(), onDirectory, depth = 0) {
	if (savedBuild(root))
		return { pages: 0, mdx: 0, truncated: false, ...(remaining.samples && { samples: [] }) };
	let pages = 0;
	let mdx = 0;
	const samples = [];
	function sample(file) {
		if (!remaining.samples || samples.length >= 3) return;
		samples.push(file);
	}
	let truncated = false;
	const complete =
		depth < 12 &&
		scan(root, remaining, (entry) => {
			if (entry.isFile()) {
				if (instructionFile.test(entry.name)) return;
				if (markdownExtension.test(entry.name)) pages++;
				if (/\.mdx$/i.test(entry.name)) mdx++;
				if (documentExtension.test(entry.name)) sample(entry.name);
			} else if (entry.isDirectory()) {
				const child = path.join(root, entry.name);
				if (stat(path.join(child, '.git'))) {
					truncated = true;
					return;
				}
				const count = countInput(child, remaining, onDirectory, depth + 1);
				pages += count.pages;
				mdx += count.mdx;
				if (remaining.samples) for (const file of count.samples) sample(entry.name + '/' + file);
				truncated ||= count.truncated;
			}
		});
	const result = {
		pages,
		mdx,
		truncated: truncated || !complete,
		...(remaining.samples && { samples })
	};
	if (pages || mdx) onDirectory?.(root, result);
	return result;
}

function hasSummary(dir) {
	return summaryNames.some((name) => stat(path.join(dir, name))?.isFile());
}

export function discoverInputs(root, options) {
	return inventory(root, options).choices;
}

function inventory(root, { samples = false, preset } = {}) {
	const remaining = { ...budget(), samples };
	const local = (name) => directory(root, name, true);
	const starlight = preset === 'starlight';
	const roots = new Set((starlight ? ['src/content/docs'] : docsDirectories).filter(local));
	// A source tree needs mdBook evidence, including in translated books.
	function book(prefix) {
		const src = prefix + 'src';
		if (
			local(src) &&
			(stat(path.join(root, prefix, 'book.toml'))?.isFile() || hasSummary(path.join(root, src)))
		)
			roots.add(src);
	}
	if (!starlight) book('');
	const readmes = [];
	let rootDocuments = 0;
	const complete = scan(root, remaining, (entry) => {
		if (!starlight && entry.isDirectory() && language(entry.name)) book(entry.name + '/');
		if (entry.isFile() && documentExtension.test(entry.name) && !instructionFile.test(entry.name)) {
			rootDocuments++;
			if (/^readme\.(?:md|markdown)$/i.test(entry.name)) readmes.push(entry.name);
		}
	});
	// Look one level into known collections only. A workspace's top-level
	// README is not enough to make that workspace a documentation folder.
	for (const group of ['packages', 'apps', 'manuals', 'books', 'posts', 'locales', 'i18n']) {
		const workspace = group === 'packages' || group === 'apps';
		if (starlight && !workspace) continue;
		if (!local(group)) continue;
		scan(path.join(root, group), remaining, (entry) => {
			if (!entry.isDirectory()) return;
			const child = group + '/' + entry.name;
			if (roots.has(child)) return;
			if (workspace) {
				const docs = child + (starlight ? '/src/content/docs' : '/docs');
				if (local(docs)) roots.add(docs);
			} else if (group === 'manuals' || group === 'books' || language(entry.name)) {
				if (local(child)) roots.add(child);
			}
		});
	}
	const choices = new Map();
	for (const base of roots) {
		const nested = [];
		const count = countInput(path.join(root, base), remaining, (dir, result) => {
			const name = relativeDir(root, dir);
			if (name === base) return;
			const part = name.slice(base.length + 1);
			if (nestedManual(base, part, () => hasSummary(dir))) nested.push({ path: name, ...result });
		});
		if (!count.pages && !count.mdx && !count.truncated) continue;
		// Prefer a focused manual over a wrapper with exactly the same files.
		// Keep the wider scope as a choice when it has other pages of its own.
		for (const item of [{ path: base, ...count }, ...nested]) {
			if (
				!item.truncated &&
				nested.some(
					(other) =>
						other.path.startsWith(item.path + '/') &&
						other.pages === item.pages &&
						other.mdx === item.mdx
				)
			)
				continue;
			choices.set(item.path, item);
		}
	}
	return {
		choices: [...choices.values()].sort((a, b) => a.path.localeCompare(b.path, 'en')),
		readmes,
		soleReadme: complete && rootDocuments === 1 && readmes[0]
	};
}

export function formatInput({ path: name, pages, mdx, truncated }) {
	const counts = [pages + ' Markdown file' + (pages === 1 ? '' : 's')];
	if (mdx) counts.push(mdx + ' MDX');
	if (truncated) counts.push('partial count');
	return (name + ' (' + counts.join(', ') + ')').replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ');
}

// Compare static settings only with folders found by the bounded inventory.
// A path in another tool's config must never add a new filesystem root.
async function declaredFolder(root, files, key, fallback) {
	const matches = files.filter((file) => stat(path.join(root, file))?.isFile());
	if (!matches.length) return;
	if (matches.length > 1) return null;
	const input = read(path.join(root, matches[0]));
	if (!input) return null;
	const { parseDocument, isMap } = await import('yaml');
	const doc = parseDocument(input, { resolveKnownTags: false, logLevel: 'silent' });
	if (doc.errors.length || !isMap(doc.contents) || doc.has('INHERIT') || doc.get(key, true)?.tag)
		return null;
	const value = doc.has(key) ? doc.get(key) : fallback;
	if (typeof value !== 'string' || !value.trim() || value.split('/').includes('..')) return null;
	const dir = path.posix.normalize(value).replace(/\/$/, '');
	return dir === '.' || isPublicPath(dir) ? dir : null;
}

export async function presetInputs(root, preset) {
	const { choices } = inventory(root, { preset });
	if (preset === 'starlight') return choices;
	let folder;
	if (preset === 'mkdocs')
		folder = await declaredFolder(root, ['mkdocs.yml', 'mkdocs.yaml'], 'docs_dir', 'docs');
	if (preset === 'gitbook') {
		folder = await declaredFolder(root, ['.gitbook.yaml', '.gitbook.yml'], 'root', '.');
		if (folder === undefined || folder === '.') {
			const books = choices.filter((item) => hasSummary(path.join(root, item.path)));
			// A summary controls order but does not exclude unlisted articles.
			if (folder === '.' || hasSummary(root)) books.unshift({ path: '.', explicit: true });
			return books;
		}
	}
	if (folder === '.') return [{ path: '.', explicit: true }];
	if (folder === null) return [];
	if (folder)
		return choices.filter((item) => item.path === folder || item.path.startsWith(folder + '/'));

	// Prefer a site with framework metadata over unrelated docs in a workspace.
	const sites = new Map();
	const docs = [];
	const marked = [];
	for (const item of choices) {
		const match = /^(?:(website|(?:packages|apps)\/[^/]+)\/)?docs(?:\/|$)/.exec(item.path);
		if (!match) continue;
		docs.push(item);
		const site = path.join(root, match[1] ?? '');
		if (!sites.has(site)) {
			const frameworks = new Set();
			frameworksAt(site, packageInfo(site), frameworks);
			sites.set(site, frameworks.has(migrationPresets[preset].name));
		}
		if (sites.get(site)) marked.push(item);
	}
	return marked.length ? marked : docs;
}

export function defaultDirectory(root, repository = false) {
	const { choices, readmes, soleReadme } = inventory(root);
	if (choices.length === 1 && !choices[0].truncated) return path.join(root, choices[0].path);
	const hint = repository ? 'Specify --repository-path' : 'Pass a Markdown directory explicitly';
	if (choices.length) {
		const reason =
			choices.length > 1
				? 'Multiple documentation directories found.'
				: 'Documentation discovery stopped before checking the whole tree.';
		const list = choices.slice(0, 20).map(formatInput).join(', ');
		throw new Error(reason + ' ' + hint + ': ' + list + (choices.length > 20 ? ', …' : ''));
	}
	// Keep an empty docs/ usable while the first page is being written.
	if (!repository && directory(root, 'docs', true) && !savedBuild(path.join(root, 'docs')))
		return path.join(root, 'docs');
	// A root README grants access only to that single file. Never widen
	// discovery to the entire checkout, even when it contains other notes.
	if (!repository && soleReadme) return path.join(root, soleReadme);
	// Directory iteration order varies by filesystem. Show explicit choices
	// without picking a default when more than one README is present.
	const examples = repository
		? []
		: readmes
				.sort()
				.slice(0, 2)
				.map((name) => 'mark-static dev ' + name);
	throw new Error(
		'Cannot identify the documentation directory. ' +
			hint +
			(examples.length ? '. To preview one file, run ' + examples.join(' or ') + '.' : '.')
	);
}

function github(value, shorthand = false) {
	if (typeof value !== 'string') return;
	const address = value
		.trim()
		.replace(/\/$/, '')
		.replace(/\.git$/i, '');
	const host =
		/^(?:(?:git\+)?https:\/\/github\.com\/|(?:git\+)?ssh:\/\/git@github\.com\/|git@github\.com:|git:\/\/github\.com\/)/i;
	if (!shorthand && !host.test(address)) return;
	const repo = address.replace(host, '').replace(/^github:/i, '');
	if (/^[\w-]+\/[\w.-]+$/.test(repo) && isPublicPath(repo)) return 'https://github.com/' + repo;
}

function origin(root) {
	const config = read(path.join(root, '.git/config'));
	let remote = false;
	for (const line of config.split(/\r?\n/)) {
		if (/^\s*\[/.test(line)) remote = /^\s*\[remote\s+"origin"\]\s*$/i.test(line);
		const url = remote && /^\s*url\s*=\s*(.+?)\s*$/i.exec(line);
		if (url) return github(url[1]);
	}
}

// A deployment belongs to this project, even in a nested checkout. Ignore
// worktree pointers, symlinks and credentials in remote URLs.
export function githubRepository(root) {
	const remote = stat(path.join(root, '.git'))?.isDirectory() && origin(root);
	const { repository } = packageInfo(root);
	const url = remote || github(repository?.url ?? repository, true);
	return url?.slice('https://github.com/'.length);
}

function frameworksAt(root, pkg, frameworks) {
	const deps = { ...pkg.dependencies, ...pkg.devDependencies };
	if (Object.hasOwn(deps, 'docusaurus')) frameworks.add('Docusaurus');
	const markers = [
		['VitePress', 'vitepress', '.vitepress'],
		['TypeDoc', 'typedoc', 'typedoc.json', 'typedoc.jsonc'],
		['TypeDoc', 'typedoc-plugin-markdown'],
		['TypeDoc', 'typedoc-vitepress-theme'],
		['VuePress', 'vuepress', '.vuepress'],
		[
			'Docusaurus',
			'@docusaurus/core',
			'docusaurus.config.js',
			'docusaurus.config.ts',
			'docusaurus.config.mjs',
			'sidebars.json'
		],
		['Starlight', '@astrojs/starlight'],
		['GitBook', 'gitbook', '.gitbook.yaml', '.gitbook.yml'],
		['Rspress', 'rspress', 'rspress.config.ts', 'rspress.config.js'],
		['Docsify', 'docsify', '_sidebar.md', '_sidebar.markdown'],
		['MkDocs', null, 'mkdocs.yml', 'mkdocs.yaml'],
		['Zensical', null, 'zensical.toml']
	];
	for (const [label, dependency, ...files] of markers) {
		if (
			(dependency && Object.hasOwn(deps, dependency)) ||
			files.some((file) => {
				const entry = stat(path.join(root, file));
				return entry?.isDirectory() || entry?.isFile();
			})
		)
			frameworks.add(label);
	}
}

// Discover packages from the project layout, never from paths supplied in
// Markdown. A workspace must have its own metadata. Do not descend into
// arbitrary subtrees or guess between competing installations.
function pythonPackages(root, content) {
	const packages = new Map();
	const packageName = (name) => /^[a-zA-Z_]\w*$/.test(name) && name !== '__proto__';
	function directories(base) {
		try {
			return readdirSync(base, { withFileTypes: true })
				.filter((entry) => entry.isDirectory() && isPublicPath(entry.name))
				.map((entry) => path.join(base, entry.name))
				.filter((dir) => dir !== content && !stat(path.join(dir, '.git')));
		} catch {
			return [];
		}
	}
	// A namespace under src/ can omit its own initializer. Require a concrete
	// package beneath it, and keep the namespace as the import root.
	const project = (dir) => stat(path.join(dir, 'pyproject.toml'))?.isFile();
	function hasPackage(dir, depth, budget) {
		const init = stat(path.join(dir, '__init__.py'));
		if (init) return init.isFile();
		if (!depth || project(dir) || --budget.remaining < 0) return false;
		return directories(dir).some(
			(child) => packageName(path.basename(child)) && hasPackage(child, depth - 1, budget)
		);
	}
	function scan(base, { workspaces, source }) {
		for (const dir of directories(base)) {
			const name = path.basename(dir);
			if (workspaces && dir !== path.join(root, 'src') && project(dir)) scanProject(dir);
			if (!packageName(name)) continue;
			const budget = { remaining: 128 };
			if (!hasPackage(dir, source ? 3 : 0, budget)) continue;
			if (stat(path.join(content, name)) || stat(path.join(content, name + '.py'))) continue;
			const relative = relativeDir(content, dir);
			const ambiguous = packages.has(name) && packages.get(name) !== relative;
			packages.set(name, ambiguous || stat(dir + '.py') ? null : relative);
		}
	}
	function scanProject(dir) {
		const workspaces = dir === root;
		scan(dir, { workspaces });
		if (directory(dir, 'src') && !stat(path.join(dir, 'src', '.git')))
			scan(path.join(dir, 'src'), { workspaces, source: true });
	}
	scanProject(root);
	if (directory(root, 'packages') && !stat(path.join(root, 'packages', '.git'))) {
		for (const dir of directories(path.join(root, 'packages'))) if (project(dir)) scanProject(dir);
	}
	return Object.fromEntries([...packages].filter(([, dir]) => dir));
}

export function detectImport(content, boundary) {
	const frameworks = new Set();
	if (stat(path.join(content, 'conf.py'))?.isFile()) frameworks.add('Sphinx');
	const homepages = new Set();
	const majors = new Set();
	const packages = new Map();
	const parent = path.dirname(content);
	if (content !== boundary && !stat(path.join(content, '.git')) && directory(parent, 'website')) {
		const website = path.join(parent, 'website');
		frameworksAt(website, packageInfo(website), frameworks);
	}
	let repository, name, checkout;
	// Bound lookups for nested packages. A checkout boundary always wins.
	for (
		let root = content, depth = 0;
		(boundary !== undefined || depth <= 6) && root !== path.dirname(root);
		depth++, root = path.dirname(root)
	) {
		const pkg = packageInfo(root);
		frameworksAt(root, pkg, frameworks);
		const version =
			typeof pkg.version === 'string' && /^(\d+)\.\d+\.\d+(?:-[\w.-]+)?$/.exec(pkg.version);
		// A site-relative path can be mounted on a homepage at the domain
		// root. A package page in a registry or repository is not a site root.
		if (typeof pkg.homepage === 'string' && /^https:\/\/[\w.-]+\/?$/i.test(pkg.homepage)) {
			const homepage = URL.parse(pkg.homepage);
			if (homepage?.hostname.includes('.')) {
				homepages.add(homepage.origin);
				if (version) majors.add(version[1]);
			}
		}
		if (typeof pkg.name === 'string' && /^(?:@[\w.-]+\/)?[\w.-]+$/.test(pkg.name)) {
			name ??= pkg.name;
			if (version && !packages.has(pkg.name)) packages.set(pkg.name, pkg.version);
		}
		const url = github(pkg.repository?.url ?? pkg.repository, true);
		if (url && !repository) {
			const prefix = pkg.repository?.directory;
			if (prefix === undefined || isPublicPath(prefix)) repository = { root, url, prefix };
		}
		const git = stat(path.join(root, '.git'));
		if (git) {
			if (git.isDirectory() || git.isFile()) checkout = root;
			const remote = git.isDirectory() && origin(root);
			if (remote) repository = { root, url: remote };
			break;
		}
		if (root === boundary) break;
	}
	const site = {};
	if (repository) {
		const { root, url, prefix } = repository;
		const dir = path.posix.join(prefix ?? '', relativeDir(root, content));
		if (dir === '.' || isPublicPath(dir)) {
			site.repositoryUrl = url;
			site.repositoryPath = dir;
			name ??= url.split('/').pop();
		}
	}
	if (name) site.name = name;
	const config = { site };
	// A package archive with repository.directory may be only a subtree.
	const repositoryRoot = repository?.prefix ? undefined : repository?.root;
	const projectRoot = checkout ?? boundary ?? repositoryRoot;
	// Recognize conventional example directories beside a known docs tree.
	// Markdown paths must never discover new filesystem roots.
	const includes = {};
	if (content !== projectRoot && !stat(path.join(content, '.git'))) {
		const documentation = ['docs', 'documentation', 'content'].includes(path.basename(content));
		const siteRoot = ['mkdocs.yml', 'mkdocs.yaml', 'zensical.toml'].some((name) =>
			stat(path.join(parent, name))?.isFile()
		);
		const documents =
			documentation && (siteRoot || stat(path.join(parent, 'pyproject.toml'))?.isFile())
				? parent
				: projectRoot;
		if (documents && (documentation || boundary)) {
			const files = readdirSync(documents, { withFileTypes: true })
				.filter((entry) => entry.isFile() && projectDocument(entry.name))
				.map((entry) => entry.name)
				.sort();
			if (files.length) config.repositoryIncludes = { dir: relativeDir(content, documents), files };
		}
		if (
			path.basename(content) === 'docs' &&
			!stat(path.join(content, 'docs_src')) &&
			(projectRoot === parent ||
				['mkdocs.yml', 'mkdocs.yaml'].some((name) => stat(path.join(parent, name))?.isFile())) &&
			directory(parent, 'docs_src')
		)
			includes.docs_src = '../docs_src';
		if (['docs', 'documentation'].includes(path.basename(content)) && documents === parent) {
			const python = pythonPackages(parent, content);
			if (Object.keys(python).length) config.pythonPackages = python;
		}
		if (path.basename(content) === 'src' && hasSummary(content)) frameworks.add('mdBook');
		if (path.basename(content) === 'src' && stat(path.join(parent, 'book.toml'))?.isFile()) {
			frameworks.add('mdBook');
			for (const name of ['listings', 'examples']) {
				if (directory(parent, name)) includes['../' + name] = '../' + name;
			}
			const project = path.dirname(parent);
			if (project === projectRoot && directory(project, 'examples'))
				includes['../../examples'] = '../../examples';
		}
	}
	if (Object.keys(includes).length) config.includeRoots = includes;
	const homepage = homepages.size === 1 ? [...homepages][0] : undefined;
	const major = homepage && majors.size === 1 ? [...majors][0] : undefined;
	return {
		config,
		frameworks: [...frameworks],
		repositoryRoot,
		projectRoot,
		homepage,
		homepageConflict: homepages.size > 1,
		major,
		packages
	};
}
