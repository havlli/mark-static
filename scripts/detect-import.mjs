import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { isPublicPath } from './compile-docs.mjs';
import { projectDocument } from './includes.mjs';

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

function directory(root, name) {
	let current = root;
	for (const segment of name.split('/')) {
		current = path.join(current, segment);
		if (!stat(current)?.isDirectory()) return false;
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

export const docsDirectories = [
	'docs',
	'documentation',
	'website/docs',
	'src/content/docs',
	'packages/docs',
	'static/content'
];

export function defaultDirectory(root) {
	const docs = path.join(root, 'docs');
	if (stat(docs)) return docs;
	const found = docsDirectories.slice(1).filter((name) => directory(root, name));
	if (found.length > 1)
		throw new Error(
			'Multiple documentation directories found. Pass one explicitly: ' + found.join(', ')
		);
	return found.length ? path.join(root, found[0]) : docs;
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
			'docusaurus.config.mjs'
		],
		['Starlight', '@astrojs/starlight'],
		['Rspress', 'rspress', 'rspress.config.ts', 'rspress.config.js'],
		['Docsify', 'docsify', '_sidebar.md'],
		['MkDocs', null, 'mkdocs.yml', 'mkdocs.yaml']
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
	const local = ['public', 'static'].filter((dir) => directory(content, dir));
	const config = { site };
	if (local.length === 1) config.imageRoot = local[0];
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
		local,
		homepage,
		homepageConflict: homepages.size > 1,
		major,
		packages
	};
}
