import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { configureDeployment, deployTargets } from './deploy.mjs';
import { writeContentManifest, slugify } from './generate-content.mjs';
import { pluginEntries } from './plugins.mjs';
import { applyTheme, configSource, copyApp, loadProject, normalizeBase } from './project.mjs';
import { reportMatch, repositoryFlags } from './repository-recovery.mjs';

const projectRoot = path.resolve(import.meta.dirname, '..');
const defaultPackageManager = 'pnpm@10.28.0';
export const defaultContentDir = 'static/content';

async function ensureEmptyTarget(targetDir) {
	const resolvedTarget = path.resolve(targetDir);

	try {
		if (!(await fs.lstat(resolvedTarget)).isDirectory())
			throw new Error(`Target must be a regular directory: ${resolvedTarget}`);
		const entries = await fs.readdir(resolvedTarget);
		if (entries.length > 0) {
			throw new Error(`Target directory is not empty: ${resolvedTarget}`);
		}
	} catch (error) {
		if (error.code !== 'ENOENT') throw error;
	}

	return resolvedTarget;
}

async function copyProjectTemplate(targetDir) {
	await copyApp(targetDir);
	for (const entry of [
		'package.json',
		'pnpm-lock.yaml',
		'.prettierignore',
		'.prettierrc',
		'eslint.config.js',
		'LICENSE',
		'CHANGELOG.md',
		'scripts/check-docs.mjs',
		'scripts/check-generated.mjs'
	]) {
		await fs.copyFile(path.join(projectRoot, entry), path.join(targetDir, entry));
	}
}

async function updatePackageJson(targetDir, { packageName, description, project }) {
	const packageFile = path.join(targetDir, 'package.json');
	const packageJson = JSON.parse(await fs.readFile(packageFile, 'utf8'));

	packageJson.name = packageName;
	packageJson.description = description;
	packageJson.private = true;
	packageJson.packageManager ||= defaultPackageManager;
	delete packageJson.license;
	delete packageJson.homepage;
	delete packageJson.repository;
	delete packageJson.bugs;
	delete packageJson.keywords;
	delete packageJson.files;
	delete packageJson.bin;
	delete packageJson.publishConfig;
	delete packageJson.scripts?.['create-site'];
	delete packageJson.scripts?.['package:check'];
	delete packageJson.scripts?.['publishing:check'];
	delete packageJson.scripts?.['pack:check'];
	delete packageJson.scripts?.['release:check'];
	delete packageJson.scripts?.['release:dry-run'];
	delete packageJson.scripts?.prepack;
	delete packageJson.scripts?.prepublishOnly;
	delete packageJson.scripts?.test;
	delete packageJson.scripts?.['test:smoke'];

	const packages = pluginEntries(project?.config.plugins).filter((entry) => !entry.local);
	for (const { use } of packages) {
		const file = findPackageJSON(use, path.join(project.root, 'package.json'));
		const { name, version } = JSON.parse(await fs.readFile(file, 'utf8'));
		if (name !== use || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version))
			throw new Error('Export requires a published plugin package: ' + use);
		if (Object.hasOwn(packageJson.dependencies, use))
			throw new Error('Plugin conflicts with a renderer dependency: ' + use);
		packageJson.devDependencies[use] = version;
	}
	await fs.writeFile(packageFile, `${JSON.stringify(packageJson, null, '\t')}\n`);
	if (packages.length) {
		// Pin the installed plugin versions in the exported site's own lockfile.
		const runner = process.env.npm_execpath;
		const nodeRunner = runner && /pnpm\.(c?js)$/.test(runner);
		const args = [
			'install',
			'--lockfile-only',
			'--ignore-scripts',
			'--ignore-workspace',
			'--no-frozen-lockfile'
		];
		await promisify(execFile)(
			nodeRunner ? process.execPath : 'pnpm',
			nodeRunner ? [runner, ...args] : args,
			{ cwd: targetDir }
		).catch((error) => {
			throw new Error(
				'Cannot lock exported plugins: ' + (error.stderr || error.stdout || error.message)
			);
		});
	}
}

async function writeProjectDotfiles(targetDir) {
	await fs.writeFile(
		path.join(targetDir, '.gitignore'),
		`.DS_Store
node_modules
/build
/build-review
/.svelte-kit
/package
.env
.env.*
!.env.example
vite.config.js.timestamp-*
vite.config.ts.timestamp-*

/.idea
/.vscode
`
	);

	await fs.writeFile(path.join(targetDir, '.npmrc'), 'engine-strict=true\n');
}

async function writeGeneratedReadme(targetDir, { siteName, deployTarget, exported }) {
	const deployNotes = {
		'github-pages':
			'This site is configured for GitHub Pages. The workflow in `.github/workflows/deploy.yml` uses the Pages deployment path and publishes the `build` directory.',
		netlify:
			'This site includes `netlify.toml` with `pnpm build` and `build` as the publish directory.',
		vercel:
			'This site includes `vercel.json` with `pnpm build` and `build` as the output directory.',
		static:
			'This site builds plain static files into `build`. Upload that directory to any static host.'
	};

	const contents = `# ${siteName}

## Start

Use Node.js 22.17 or newer and pnpm 10.

\`\`\`bash
pnpm install
pnpm dev
\`\`\`

## Add Content

Drop Markdown files into \`static/content\`.

\`\`\`txt
static/content/
  01.Getting Started.md
  02.Guides/
    index.md
    01.Installation.md
\`\`\`

Use numeric prefixes for ordering. They are removed from URLs.

Use a root \`README.md\` or \`index.md\` as the documentation homepage. Link to other pages with relative Markdown paths. Builds check local links and copy referenced assets. Source Markdown and draft-only assets stay out of the built site.

Use frontmatter when a page needs custom metadata:

\`\`\`md
---
title: Installation
description: Install and configure the project.
slug: install
---

# Installation
\`\`\`

## Configure

- Site settings: \`markstatic.config.js\`
- Theme overrides: \`src/custom-theme.css\`
${exported ? '- Exported CSS and Svelte overrides live in `src/lib/theme/`.\n' : ''}- Regenerate content data: \`pnpm generate\`
- Check docs before publishing: \`pnpm docs:check\`

You can add \`versions\` and \`locales\` to \`markstatic.config.js\`. The first entries keep the original URLs. For example, \`versions: ['current', 'v1']\` and \`locales: ['en', 'de']\` read German pages for v1 from \`static/content/v1/de/\`. Match renamed pages with \`translationKey\` in frontmatter.

Only enable trusted Node modules in \`plugins\`. They can transform Markdown and validate pages during generation, checks and builds. Restart the preview after editing plugin code or configuration.

## Commands

\`\`\`bash
pnpm dev
pnpm docs:check
pnpm build
pnpm preview
\`\`\`

## Deployment

${deployNotes[deployTarget]}
`;

	await fs.writeFile(path.join(targetDir, 'README.md'), contents);
}

async function copySite(targetDir, project, config) {
	await applyTheme(targetDir, project);
	const { collectContentFiles } = await import('./compile-docs.mjs');
	const external = new Map();
	const files = await collectContentFiles(
		targetDir,
		project.content,
		project.config,
		project.root,
		external,
		{
			autoRepair: project.autoRepair,
			onRepairs({ imageRoot, includeRoots, ...portable }) {
				for (const dir of Object.values(includeRoots ?? {})) {
					const root = path.resolve(project.content, dir);
					if (targetDir.startsWith(root + path.sep))
						throw new Error('Choose an output directory outside the discovered snippet directory.');
				}
				// Freeze the working links and titles. Images move into the export.
				if (imageRoot && targetDir.startsWith(path.resolve(project.content, imageRoot) + path.sep))
					throw new Error('Choose an output directory outside the image directory.');
				Object.assign(config, portable);
			}
		}
	);
	// A previously imported page may now be private. Don't carry its old
	// text or generated Markdown into the exported project configuration.
	for (const key of ['generatedDocs', 'fallbackTitles', 'fallbackImageAlts']) {
		if (config[key])
			config[key] = Object.fromEntries(
				Object.entries(config[key]).filter(([source]) => files.has(source))
			);
	}
	if (config.readerImages)
		config.readerImages = config.readerImages.filter(([, path]) => files.has(path));
	if (config.linkRepairs)
		config.linkRepairs = config.linkRepairs.filter(({ source }) => files.has(source));
	// Rebase companion source directories outside static/. Never copy an entire
	// directory or publish the original code as a downloadable script.
	const roots = new Map();
	const python = new Map();
	const documents = [];
	const repositoryDir = '../../includes/repository';
	for (const {
		absolute,
		prefix,
		apiPackage,
		repositoryFile,
		repositoryImage,
		siblingImage,
		siteImage,
		relative
	} of external.values()) {
		let dir;
		if (siblingImage) {
			dir = '../../includes/' + siblingImage;
			if (siblingImage === 'assets') config.siblingAssets = dir;
			else (config.siblingMedia ??= { dir, files: [] }).files.push(relative);
		} else if (siteImage) {
			dir = '.mark-static-images';
			config.imageRoot = dir;
		} else if (repositoryFile || repositoryImage) {
			dir = repositoryDir;
			if (repositoryFile) documents.push(repositoryFile);
		} else if (apiPackage) {
			dir = '../../api-sources/' + apiPackage;
			python.set(apiPackage, dir);
		} else {
			if (!roots.has(prefix)) roots.set(prefix, '../../includes/' + roots.size);
			dir = roots.get(prefix);
		}
		const destination = path.join(targetDir, defaultContentDir, dir, relative);
		await fs.mkdir(path.dirname(destination), { recursive: true });
		if (apiPackage && !absolute) await fs.writeFile(destination, '');
		else await fs.copyFile(absolute, destination);
	}
	if (roots.size) config.includeRoots = Object.fromEntries(roots);
	else delete config.includeRoots;
	if (documents.length) config.repositoryIncludes = { dir: repositoryDir, files: documents.sort() };
	else delete config.repositoryIncludes;
	config.siblingMedia?.files.sort();
	if (python.size) config.pythonPackages = Object.fromEntries(python);
	else delete config.pythonPackages;
	if (pluginEntries(project.config.plugins).some((item) => item.local)) {
		const dir = path.join(project.root, 'plugins');
		await fs.cp(dir, path.join(targetDir, 'plugins'), {
			recursive: true,
			filter: async (file) => {
				const stat = await fs.lstat(file);
				const name = path.basename(file);
				if (name.startsWith('.') || name === 'node_modules') return false;
				return stat.isDirectory() || (stat.isFile() && /\.(?:[cm]?js|json)$/.test(name));
			}
		});
		for (const { use, local } of pluginEntries(project.config.plugins)) {
			if (local) await fs.access(path.join(targetDir, use));
		}
	}
	for (const [file, source] of files) {
		const destination = path.join(targetDir, defaultContentDir, file);
		await fs.mkdir(path.dirname(destination), { recursive: true });
		await fs.copyFile(source, destination);
	}
}

export async function createStandalone(
	targetDir,
	{ config, packageName, deployTarget, contentPreset, project }
) {
	await ensureEmptyTarget(targetDir);
	await copyProjectTemplate(targetDir);
	if (project) {
		await copySite(targetDir, project, config);
	} else {
		await fs.cp(
			path.join(projectRoot, 'presets/content', contentPreset),
			path.join(targetDir, defaultContentDir),
			{ recursive: true }
		);
	}
	await fs.writeFile(path.join(targetDir, 'markstatic.config.js'), configSource(config));
	const { name: siteName, description = siteName + ' documentation.' } = config.site;
	await updatePackageJson(targetDir, { packageName, description, project });
	await writeProjectDotfiles(targetDir);
	await writeGeneratedReadme(targetDir, { siteName, deployTarget, exported: !!project });
	await configureDeployment(targetDir, deployTarget);
	await writeContentManifest({
		rootDir: targetDir,
		config,
		pluginRoot: project?.root,
		contentDir: defaultContentDir,
		includeDrafts: false
	});
}

// Resolve existing ancestors before creating anything. A symlink in an output
// path must not put a staging directory inside a tree we are about to copy.
async function resolveTarget(target) {
	try {
		return await fs.realpath(target);
	} catch (error) {
		if (error.code !== 'ENOENT' || path.dirname(target) === target) throw error;
		return path.join(await resolveTarget(path.dirname(target)), path.basename(target));
	}
}

export async function eject(args) {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			from: { type: 'string' },
			...repositoryFlags,
			'out-dir': { type: 'string' },
			deploy: { type: 'string', default: 'static' },
			config: { type: 'string' },
			'no-config': { type: 'boolean' },
			base: { type: 'string' },
			name: { type: 'string' },
			theme: { type: 'string' },
			background: { type: 'string' }
		}
	});
	const output = values['out-dir'] ?? positionals[0];
	if (!output || positionals.length > 1 || (values['out-dir'] && positionals.length && values.from))
		throw new Error(
			'Use eject <target> [--from directory] or eject [directory] --out-dir <target>.'
		);
	if (!Object.hasOwn(deployTargets, values.deploy))
		throw new Error('Choose a deployment target: ' + Object.keys(deployTargets).join(', '));
	const project = await loadProject(
		values,
		values.from ?? (values['out-dir'] ? positionals[0] : undefined)
	);
	if (project.singleFile)
		throw new Error(
			'Standalone export needs a folder. Use build or publish for a single Markdown file.'
		);
	reportMatch(project);
	await ensureEmptyTarget(output);
	const target = await resolveTarget(path.resolve(output));
	const inputs = [project.content, project.themeDir];
	const { resolveIncludeRoots } = await import('./includes.mjs');
	inputs.push(...resolveIncludeRoots(project.content, project.config.includeRoots).values());
	const { resolvePythonPackages } = await import('./python-api.mjs');
	inputs.push(...resolvePythonPackages(project.content, project.config.pythonPackages).values());
	const { repositoryDirectory, resolveImageRoot, resolveSiblingMedia } =
		await import('./compile-docs.mjs');
	if (project.config.imageRoot !== undefined) {
		inputs.push(resolveImageRoot(project.content, project.config.imageRoot));
	}
	if (project.config.siblingAssets !== undefined)
		inputs.push(resolveImageRoot(project.content, project.config.siblingAssets));
	const media = resolveSiblingMedia(
		project.content,
		project.config.siblingMedia,
		!!project.autoRepair
	);
	if (media) inputs.push(media.root);
	if (pluginEntries(project.config.plugins).some((item) => item.local))
		inputs.push(path.join(project.root, 'plugins'));
	if (project.standalone) inputs.push(path.join(project.root, 'static'));
	for (const input of inputs.filter(Boolean)) {
		const source = await resolveTarget(input);
		if (target === source || target.startsWith(source + path.sep))
			throw new Error(
				'Choose an output directory outside the source content, static assets, theme and plugins.'
			);
	}

	const config = {
		...project.config,
		site: { ...project.config.site },
		content: { dir: defaultContentDir }
	};
	// Referenced images now live in static/content. Preserve the remote path
	// for source links even though the Markdown directory has changed name.
	delete config.imageRoot;
	delete config.siblingAssets;
	delete config.siblingMedia;
	if (config.site.repositoryUrl)
		config.site.repositoryPath ??= repositoryDirectory(project.content);
	config.site.basePath = normalizeBase(values.base ?? config.site.basePath);
	const parent = path.dirname(target);
	await fs.mkdir(parent, { recursive: true });
	const temp = await fs.mkdtemp(path.join(parent, '.mark-static-export-'));
	try {
		await createStandalone(temp, {
			project,
			config,
			packageName: slugify(path.basename(target)),
			deployTarget: values.deploy
		});
		await ensureEmptyTarget(target);
		await fs.rename(temp, target);
	} finally {
		await fs.rm(temp, { recursive: true, force: true });
	}
	console.log(
		`Exported ${config.site.name} to ${target}.\nRun pnpm install and pnpm dev in that directory.`
	);
}
