import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspect, parseArgs } from 'node:util';
import { countInput, defaultDirectory, formatInput, relativeDir } from './detect-import.mjs';
import { isPublicPath, markdownExtension } from './content-paths.mjs';
import {
	detectRepository,
	matchRepository,
	repositoryDocs,
	repositoryOptions
} from './repository-recovery.mjs';

const components = { header: 'Header', sidebar: 'Sidebar', search: 'SearchModal' };

// Snapshot the same JSON-compatible settings as the managed renderer.
export function configSource(config, commonJS = false) {
	const settings = JSON.parse(JSON.stringify(config));
	const source = inspect(settings, {
		depth: null,
		compact: false,
		maxArrayLength: null,
		maxStringLength: null,
		breakLength: Infinity
	}).replace(/^ +/gm, (spaces) => '\t'.repeat(spaces.length / 2));
	return (commonJS ? 'module.exports = ' : 'export default ') + source + ';\n';
}

export async function override(args) {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: { list: { type: 'boolean' } }
	});
	if (values.list) {
		for (const [name, component] of Object.entries(components))
			console.log(`${name}  theme/components/${component}.svelte`);
		return;
	}
	const [name] = positionals;
	if (positionals.length !== 1 || !Object.hasOwn(components, name))
		throw new Error('Choose an override: header, sidebar or search.');
	const file = path.join('theme', 'components', components[name] + '.svelte');
	await fs.mkdir(path.dirname(file), { recursive: true });
	const source = `<script>
	// Keep children() for the packaged ${name}, or replace it with your own markup.
	let { children } = $props();
</script>

{@render children()}
`;
	await fs.writeFile(file, source, { flag: 'wx' }).catch((error) => {
		if (error.code === 'EEXIST') throw new Error(`Override already exists: ${file}`);
		throw error;
	});
	console.log(`Created ${file}`);
}

function validate(name, value, choices) {
	if (!choices.includes(value))
		throw new Error(`Invalid ${name} "${value}". Choose ${choices.join(', ')}.`);
}

export function normalizeBase(value = '') {
	if (typeof value !== 'string') throw new Error('Expected a string for the deployment base path.');
	const base = value.replace(/\/+$/, '');
	if (base && (!base.startsWith('/') || /[?#\\]|\/\/|(?:^|\/)\.{1,2}(?:$|\/)/.test(base)))
		throw new Error('Expected a path such as --base /my-docs.');
	return base;
}

export async function resolveContent(dir) {
	const content = await fs.realpath(dir).catch(() => null);
	if (!content || !(await fs.stat(content)).isDirectory())
		throw new Error(`Markdown directory not found: ${dir}`);
	return content;
}

async function resolveInput(input) {
	const entry = await fs.lstat(input).catch((error) => {
		if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
	});
	if (entry?.isFile() || (markdownExtension.test(input) && !entry?.isDirectory())) {
		if (!entry) throw new Error('Markdown file not found: ' + input);
		if (!entry.isFile() || !markdownExtension.test(input) || !isPublicPath(path.basename(input)))
			throw new Error(
				'Expected a regular, non-hidden .md file, .markdown file or a Markdown directory: ' + input
			);
		return { content: await fs.realpath(input), singleFile: true };
	}
	return { content: await resolveContent(input), singleFile: false };
}

export function describeInput({ root, content, singleFile }) {
	const count = singleFile ? { pages: 1 } : countInput(content);
	return 'Using ' + formatInput({ ...count, path: relativeDir(root, content) }) + '.';
}

export async function resolveRepositoryContent(root, directory, values) {
	const checkout = repositoryOptions(values.repository, values['repository-path']);
	const input = await resolveInput(
		directory !== undefined
			? path.resolve(directory)
			: checkout
				? repositoryDocs(checkout)
				: defaultDirectory(root)
	);
	if (input.singleFile) {
		if (checkout) throw new Error('--repository requires a Markdown directory, not a single file.');
		return input;
	}
	const repository = await matchRepository(input.content, checkout, root, values['static-mdx']);
	return { ...input, repository };
}

export async function loadProject(values, directory) {
	if (values.config && values['no-config']) throw new Error('Choose --config or --no-config.');
	const configFile = path.resolve(values.config ?? 'markstatic.config.js');
	const useConfig = !values['no-config'] && (values.config || existsSync(configFile));
	const root = useConfig ? path.dirname(configFile) : process.cwd();
	const auto = !useConfig && !values['no-config'];
	if (!auto && (values.repository !== undefined || values['repository-path'] !== undefined))
		throw new Error(
			'--repository cannot be combined with a project config or --no-config. Run import --repository <directory> --json to review settings for an existing config.'
		);
	let config = useConfig ? (await import(pathToFileURL(configFile).href)).default : {};
	if (!config || typeof config !== 'object' || Array.isArray(config))
		throw new Error('The project config must export a default object.');
	const configuredContent = path.resolve(root, config.content?.dir ?? 'docs');
	const { content, repository, singleFile } = auto
		? await resolveRepositoryContent(root, directory, values)
		: await resolveInput(path.resolve(directory ?? configuredContent));
	const detected = auto && !singleFile && detectRepository(content, repository);
	if (detected) config = detected.config;
	// A file has one route. Keep trusted presentation and plugin settings,
	// without mounting any directories from a folder-oriented project.
	if (singleFile) {
		const { site, theme, strict, plugins } = config;
		config = { site, theme, strict, plugins };
	}
	const theme = {
		preset: values.theme ?? config.theme?.preset ?? 'default',
		background: values.background ?? config.theme?.background ?? 'none',
		skeleton: config.theme?.skeleton ?? 'wintry'
	};
	validate('theme preset', theme.preset, ['default', 'forest', 'mono']);
	validate('background', theme.background, ['aurora', 'grid', 'none']);
	const themesDir = path.join(
		path.dirname(findPackageJSON('@skeletonlabs/skeleton', import.meta.url)),
		'src/themes'
	);
	validate(
		'Skeleton theme',
		theme.skeleton,
		(await fs.readdir(themesDir))
			.filter((name) => name.endsWith('.css'))
			.map((name) => name.slice(0, -4))
	);
	const name = singleFile ? path.parse(content).name : path.basename(content);
	const site = { ...config.site, name: values.name || config.site?.name || name };
	if (site.language && !/^[a-zA-Z0-9-]+$/.test(site.language))
		throw new Error('Invalid site language.');
	const standalone =
		!singleFile &&
		!!useConfig &&
		existsSync(path.join(root, 'scripts/generate-content.mjs')) &&
		existsSync(path.join(root, 'src/routes'));
	// Without a known checkout, limit companion lookups to the CLI project
	// or to the supplied directory if it is outside that project.
	const insideProject = content === root || content.startsWith(root + path.sep);
	const autoRepair = detected && {
		source: detected.source,
		repositoryRoot: detected.repositoryRoot,
		projectRoot: detected.projectRoot,
		imageBoundary: insideProject ? root : content
	};
	return {
		root,
		content,
		singleFile,
		detected,
		repository,
		autoRepair,
		configuredContent,
		standalone,
		themeDir: values['no-config'] ? null : path.join(root, 'theme'),
		config: {
			...(singleFile && { singleFile }),
			site,
			theme,
			homepage: config.homepage,
			navigation: config.navigation,
			strict: config.strict,
			staticMdx: config.staticMdx,
			generatedDocs: config.generatedDocs,
			sharedMarkdown: config.sharedMarkdown,
			fallbackTitles: config.fallbackTitles,
			fallbackImageAlts: config.fallbackImageAlts,
			fragmentAliases: config.fragmentAliases,
			linkRepairs: config.linkRepairs,
			readerImages: config.readerImages,
			urlPrefixes: config.urlPrefixes,
			redirects: config.redirects,
			externalLinks: config.externalLinks,
			repositoryLinks: config.repositoryLinks,
			imageRoot: config.imageRoot,
			siblingAssets: config.siblingAssets,
			siblingMedia: config.siblingMedia,
			includeRoots: config.includeRoots,
			repositoryIncludes: config.repositoryIncludes,
			pythonPackages: config.pythonPackages,
			versions: config.versions,
			locales: config.locales,
			plugins: config.plugins
		}
	};
}

// Use the same application files in temporary workspaces and standalone projects.
// An explicit list keeps CLI tools and unrelated repository files out of the copy.
export async function copyApp(workspace) {
	const packageRoot = path.resolve(import.meta.dirname, '..');
	const excluded = new Set(
		['src/lib/generated', 'src/website'].map((dir) => path.join(packageRoot, dir))
	);
	for (const entry of [
		'src',
		'static/css',
		'static/favicon.png',
		'static/.nojekyll',
		'scripts/compile-docs.mjs',
		'scripts/automatic-repairs.mjs',
		'scripts/sibling-docs.mjs',
		'scripts/shared-markdown.mjs',
		'scripts/link-suggestions.mjs',
		'scripts/heading-repairs.mjs',
		'scripts/historical-references.mjs',
		'scripts/detect-import.mjs',
		'scripts/content-paths.mjs',
		'scripts/includes.mjs',
		'scripts/myst.mjs',
		'scripts/pymdown-snippets.mjs',
		'scripts/snippet-roots.mjs',
		'scripts/api-references.mjs',
		'scripts/python-api.mjs',
		'scripts/python-exports.mjs',
		'scripts/redirects.mjs',
		'scripts/url-prefixes.mjs',
		'scripts/editions.mjs',
		'scripts/summary.mjs',
		'scripts/navigation-config.mjs',
		'scripts/plugins.mjs',
		'scripts/generate-content.mjs',
		'vite.config.js',
		'vite-plugin-generate-data.js'
	]) {
		await fs.cp(path.join(packageRoot, entry), path.join(workspace, entry), {
			recursive: true,
			filter: (file) => !excluded.has(file)
		});
	}
}

export async function applyTheme(workspace, project) {
	const {
		root,
		standalone,
		content,
		configuredContent,
		themeDir,
		config: { site, theme }
	} = project;
	const src = path.join(workspace, 'src');
	const template = path.join(src, 'app.html');
	const appCss = path.join(src, 'app.css');
	await fs.writeFile(
		template,
		(await fs.readFile(template, 'utf8'))
			.replace('lang="en"', `lang="${site.language || 'en'}"`)
			.replace('data-theme="wintry"', `data-theme="${theme.skeleton}"`)
			.replace('data-ms-theme="default"', `data-ms-theme="${theme.preset}"`)
			.replace('data-ms-background="none"', `data-ms-background="${theme.background}"`)
	);
	await fs.writeFile(
		appCss,
		(await fs.readFile(appCss, 'utf8')).replace('themes/wintry', `themes/${theme.skeleton}`)
	);
	if (standalone && existsSync(path.join(root, 'static'))) {
		await fs.cp(path.join(root, 'static'), path.join(workspace, 'static'), {
			recursive: true,
			filter: async (file) =>
				file !== path.resolve(root, 'static/content') &&
				file !== configuredContent &&
				file !== content &&
				!/\.(md|markdown|mdx)$/i.test(file) &&
				!(await fs.lstat(file)).isSymbolicLink()
		});
	}

	const legacyCss = path.join(root, 'src/custom-theme.css');
	const themeTarget = path.join(src, 'lib/theme');
	const customCss = path.join(src, 'custom-theme.css');
	const watchPaths = [];
	async function update(file) {
		if (file === legacyCss) {
			if (standalone)
				await fs.writeFile(customCss, existsSync(file) ? await fs.readFile(file) : '');
			return;
		}
		const relative = path.relative(themeDir, file);
		if (!relative && !existsSync(themeDir)) {
			await fs.rm(themeTarget, { recursive: true, force: true });
			await fs.mkdir(themeTarget, { recursive: true });
			await fs.writeFile(path.join(themeTarget, 'custom.css'), '');
			return;
		}
		if (
			!relative ||
			relative.startsWith('..') ||
			path.isAbsolute(relative) ||
			relative.split(path.sep).some((item) => item.startsWith('.') || item === 'node_modules')
		)
			return;
		const target = path.join(themeTarget, relative);
		if (!existsSync(file)) {
			if (relative === 'custom.css') return fs.writeFile(target, '');
			await fs.rm(target, { force: true, recursive: true });
			return;
		}
		if ((await fs.lstat(file)).isSymbolicLink()) return;
		await fs.cp(file, target, {
			recursive: true,
			filter: async (item) =>
				!(await fs.lstat(item)).isSymbolicLink() &&
				!path.basename(item).startsWith('.') &&
				path.basename(item) !== 'node_modules'
		});
	}
	if (standalone) {
		await update(legacyCss);
		watchPaths.push(legacyCss);
	}
	if (themeDir) {
		await fs.mkdir(themeTarget, { recursive: true });
		if (existsSync(themeDir))
			for (const file of await fs.readdir(themeDir)) await update(path.join(themeDir, file));
		const css = path.join(themeTarget, 'custom.css');
		if (!existsSync(css)) await fs.writeFile(css, '');
		await fs.writeFile(
			appCss,
			(await fs.readFile(appCss, 'utf8')).replace(
				"@import './custom-theme.css';",
				"@import './custom-theme.css';\n@import './lib/theme/custom.css';"
			)
		);
		watchPaths.push(themeDir);
	}
	return (server) => {
		if (!watchPaths.length) return;
		server.watcher.add(watchPaths);
		let queue = Promise.resolve();
		server.watcher.on('all', (event, file) => {
			if (file !== legacyCss && (!themeDir || !file.startsWith(themeDir + path.sep))) return;
			queue = queue
				.then(() => update(file))
				.catch((error) => server.config.logger.error(error.message));
		});
	};
}
